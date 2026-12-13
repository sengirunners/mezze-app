import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { isTailscaleIpv4Address, readTailscaleStatus, type TailscaleStatus } from "./tailscale.ts";

const LinuxRoutes = Schema.fromJsonString(Schema.Array(Schema.Struct({ dev: Schema.String })));
const LinuxAddresses = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      addr_info: Schema.Array(Schema.Struct({ local: Schema.String })),
    }),
  ),
);
const decodeRoutes = Schema.decodeEffect(LinuxRoutes);
const decodeAddresses = Schema.decodeEffect(LinuxAddresses);

const readRouteCommand = Effect.fn("tailscale.readRouteCommand")(
  function* (executable: string, args: ReadonlyArray<string>) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(executable, args, { forceKillAfter: "500 millis" }),
    );
    const [stdout, , code] = yield* Effect.all(
      [
        child.stdout.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (text, chunk) => text + chunk,
          ),
        ),
        Stream.runDrain(child.stderr),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return Number(code) === 0 ? stdout : "";
  },
  Effect.scoped,
  Effect.timeout("3500 millis"),
);

const normalizeHost = (host: string) =>
  host
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/u, "");

/** `tailscale status`, or null when it cannot be read, reused for `timeToLive`. */
export const tailscaleStatusSnapshot = Effect.fn("tailscale.statusSnapshot")(function* (
  timeToLive: Duration.Input,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  return yield* Effect.cachedWithTTL(
    readTailscaleStatus.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.orElseSucceed(() => null),
      Effect.catchDefect(() => Effect.succeed(null)),
    ),
    timeToLive,
  );
});

/**
 * A peer list cannot prove where a more-specific route sends credentials. Confirms
 * 100.x and fd7a:115c:a1e0::/48 peer addresses by their route, and maps each confirmed
 * host to the address to connect to. A MagicDNS name maps to its peer's IPv4 from
 * Tailscale's own status, never through DNS, which a LAN resolver or cache could answer.
 */
export const makeTailscalePeerChecker = Effect.fn("tailscale.makePeerChecker")(function* (
  status?: Effect.Effect<TailscaleStatus | null>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const readStatus = status ?? (yield* tailscaleStatusSnapshot("Infinity"));

  const routesOverTailscale = Effect.fn("tailscale.routesOverTailscale")(
    function* (address: string, self: ReadonlyArray<string>) {
      const ipv6 = address.includes(":");
      const rawRoute = yield* readRouteCommand(
        platform === "linux" ? "ip" : "/sbin/route",
        platform === "linux"
          ? ["-j", ...(ipv6 ? ["-6"] : []), "route", "get", address]
          : ["-n", "get", ipv6 ? "-inet6" : "-inet", address],
      );
      const device =
        platform === "linux"
          ? (yield* decodeRoutes(rawRoute))[0]?.dev
          : /^\s*interface:\s*(\S+)\s*$/m.exec(rawRoute)?.[1];
      if (device === undefined) return false;
      const rawAddresses = yield* readRouteCommand(
        platform === "linux" ? "ip" : "/sbin/ifconfig",
        platform === "linux" ? ["-j", "address", "show", "dev", device] : [device],
      );
      const addresses =
        platform === "linux"
          ? (yield* decodeAddresses(rawAddresses)).flatMap((entry) =>
              entry.addr_info.map((info) => info.local.toLowerCase()),
            )
          : [...rawAddresses.matchAll(/^\s*inet6?\s+([^\s%]+)/gm)].map((match) =>
              match[1]!.toLowerCase(),
            );
      return self.some((own) => addresses.includes(own));
    },
    Effect.orElseSucceed(() => false),
    Effect.catchDefect(() => Effect.succeed(false)),
  );

  return Effect.fn("tailscale.confirmPeerRoutes")(
    function* (hosts: ReadonlyArray<string>) {
      const none = new Map<string, string>();
      if (hosts.length === 0) return none;
      const status = yield* readStatus;
      if (status === null) return none;
      if (!status.running || (platform !== "linux" && platform !== "darwin")) return none;
      const peerAddresses = new Set(status.peers.flatMap((peer) => peer.addresses));
      const connectTo = Effect.fn("tailscale.confirmPeerRoute")(function* (host: string) {
        const normalized = normalizeHost(host);
        if (isTailscaleIpv4Address(normalized)) {
          return status.peerIpv4Addresses.includes(normalized) &&
            (yield* routesOverTailscale(normalized, status.tailnetIpv4Addresses))
            ? host
            : undefined;
        }
        if (normalized.includes(":")) {
          return peerAddresses.has(normalized) &&
            (yield* routesOverTailscale(normalized, status.tailnetIpv6Addresses))
            ? host
            : undefined;
        }
        const target = status.peers
          .find((peer) => peer.dnsName === normalized)
          ?.addresses.find(isTailscaleIpv4Address);
        return target !== undefined &&
          (yield* routesOverTailscale(target, status.tailnetIpv4Addresses))
          ? target
          : undefined;
      });
      const unique = [...new Set(hosts)];
      const targets = yield* Effect.forEach(unique, connectTo, { concurrency: "unbounded" });
      return new Map(
        unique.flatMap((host, index) => {
          const target = targets[index];
          return target === undefined ? [] : [[host, target] as const];
        }),
      );
    },
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.orElseSucceed(() => new Map<string, string>()),
    Effect.catchDefect(() => Effect.succeed(new Map<string, string>())),
  );
});
