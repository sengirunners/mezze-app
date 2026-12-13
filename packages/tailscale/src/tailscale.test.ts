import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";

import {
  ensureTailscaleServe,
  manageTailscaleServe,
  parseTailscaleServeRootHolders,
  parseTailscaleServeRoutesTo,
  parseTailscaleStatus,
  probeTailscaleHttpsEndpoint,
  readTailscaleStatus,
  TailscaleCommandExitError,
} from "./tailscale.ts";

import { makeTailscalePeerChecker, tailscaleStatusSnapshot } from "./peerRoutes.ts";

const confirmTailscalePeers = (hosts: ReadonlyArray<string>) =>
  makeTailscalePeerChecker().pipe(Effect.flatMap((check) => check(hosts)));

const encoder = new TextEncoder();

function assertCarriesNoSecret(error: object, secret: string): void {
  const seen = new WeakSet<object>();

  const walk = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      assert.notInclude(value, secret, `${path} leaked stderr`);
      return;
    }
    if (typeof value !== "object" || value === null || seen.has(value)) {
      return;
    }
    seen.add(value);

    if (Array.isArray(value)) {
      value.forEach((entry, index) => walk(entry, `${path}[${String(index)}]`));
      return;
    }
    // `message` and `cause` are getters on Error subclasses, so they are not
    // own enumerable properties and Object.entries alone would skip them.
    walk((value as { message?: unknown }).message, `${path}.message`);
    walk((value as { cause?: unknown }).cause, `${path}.cause`);
    for (const [key, nested] of Object.entries(value)) {
      walk(nested, `${path}.${key}`);
    }
  };

  walk(error, "error");
}
const tailscaleStatusJson = `{"Self":{"DNSName":"desktop.tail.ts.net.","TailscaleIPs":["100.100.100.100","fd7a:115c:a1e0::1","192.168.1.20"]}}`;

function mockHandle(result: { stdout?: string; stderr?: string; code?: number }) {
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0)),
    exitStatus: Effect.succeed({
      _tag: "Exited",
      code: ChildProcessSpawner.ExitCode(result.code ?? 0),
    }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(result.stdout ?? "")),
    stderr: Stream.make(encoder.encode(result.stderr ?? "")),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

// The executable name depends on the host platform (`tailscale.exe` on
// Windows), so pin it: these tests assert the posix spelling.
function layerSpawner(spawner: ChildProcessSpawner.ChildProcessSpawner["Service"]) {
  return Layer.merge(
    Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Layer.succeed(HostProcess.Platform, "linux"),
  );
}

function layerMockSpawner(
  handler: (
    command: string,
    args: ReadonlyArray<string>,
  ) => { stdout?: string; stderr?: string; code?: number },
) {
  return layerSpawner(
    ChildProcessSpawner.make((command) => {
      const childProcess = command as unknown as {
        readonly command: string;
        readonly args: ReadonlyArray<string>;
      };
      return Effect.succeed(mockHandle(handler(childProcess.command, childProcess.args)));
    }),
  );
}

describe("tailscale", () => {
  it.effect("does not treat another T3 server behind the Serve URL as this server", () =>
    Effect.gen(function* () {
      const answer = (environmentId: string) =>
        HttpClient.make((request) =>
          Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                environmentId,
                label: "T3 server",
                platform: { os: "linux", arch: "x64" },
                serverVersion: "0.1.9",
                capabilities: { repositoryIdentity: true },
              }),
            ),
          ),
        );
      const probe = (served: string) =>
        probeTailscaleHttpsEndpoint({
          baseUrl: "https://desktop.example.ts.net",
          environmentId: "this-environment",
        }).pipe(Effect.provideService(HttpClient.HttpClient, answer(served)));

      assert.isTrue(yield* probe("this-environment"));
      assert.isFalse(yield* probe("another-environment"));
    }),
  );

  it("finds the Serve routes that forward to the bound address, and only those", () => {
    const status = JSON.stringify({
      TCP: {
        "443": { HTTPS: true },
        "7000": { TCPForward: "127.0.0.1:3773" },
        "7001": { TCPForward: "127.0.0.2:3773" },
        "80": { TCPForward: "unix:/run/app.sock" },
      },
      Web: {
        "box.tailnet.ts.net:443": {
          Handlers: {
            "/t3": { Proxy: "http://127.0.0.1:3773" },
            "/dashboard": { Proxy: "http://127.0.0.1:9000" },
          },
        },
        "box.tailnet.ts.net:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:5173" } } },
        "box.tailnet.ts.net:10000": {
          Handlers: {
            // Another service on another loopback address, and one on the other family.
            "/a": { Proxy: "http://127.0.0.2:3773" },
            "/b": { Proxy: "http://[::1]:3773" },
            "/c": { Proxy: "http://192.168.1.5:3773" },
            "/d": { Proxy: "http://0.0.0.0:3773" },
            "/e": { Proxy: "http://[::ffff:127.0.0.1]:3773" },
            "/f": { Proxy: "http://localhost:3773" },
            // Shorthand Tailscale expands when it proxies.
            "/g": { Proxy: "3773" },
            "/h": { Proxy: "localhost:3773" },
            "/i": { Proxy: "http://[::]:3773" },
            // A name can resolve to any address, the bound one included.
            "/j": { Proxy: "http://ip6-localhost:3773" },
            // Go resolves these as names; a WHATWG URL rejects the first and rewrites the second.
            "/k": { Proxy: "http://box.1:3773" },
            "/l": { Proxy: "http://127.1:3773" },
            "/m": { Proxy: "unix:/run/app.sock" },
            // Credentials before the host, and IPv6 written out in full, still dial here.
            "/n": { Proxy: "http://user:pass@127.0.0.1:3773" },
            "/o": { Proxy: "http://[0:0:0:0:0:ffff:7f00:1]:3773" },
            "/p": { Proxy: "http://127.0.0.1:03773" },
          },
        },
      },
      Services: {
        "svc:t3": {
          Web: {
            "t3.tailnet.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3773" } } },
          },
        },
      },
      Foreground: {
        session1: { TCP: { "9000": { TCPForward: "localhost:3773" } } },
      },
    });
    assert.deepEqual(parseTailscaleServeRoutesTo(status, { host: "127.0.0.1", port: 3773 }), [
      { servePort: 7000 },
      { servePort: 443, mount: "/t3", host: "box.tailnet.ts.net" },
      // `localhost` and `[::]` can dial either loopback, so they might be another service's.
      ...(
        [
          ["/d", undefined],
          ["/e", undefined],
          ["/f", "localhost"],
          ["/g", undefined],
          ["/h", "localhost"],
          ["/i", "[::]"],
          ["/j", "ip6-localhost"],
          ["/k", "box.1"],
          ["/l", "127.1"],
          ["/n", undefined],
          ["/o", undefined],
          ["/p", undefined],
        ] as const
      ).map(([mount, ambiguous]) => ({
        servePort: 10000,
        mount,
        host: "box.tailnet.ts.net",
        ...(ambiguous === undefined ? {} : { ambiguous }),
      })),
      { servePort: 443, mount: "/", host: "t3.tailnet.ts.net", owner: "svc:t3" },
      { servePort: 9000, ambiguous: "localhost", owner: "foreground" },
    ]);
    assert.deepEqual(
      parseTailscaleServeRoutesTo(
        JSON.stringify({
          Web: { "box:443": { Handlers: { "/": { Proxy: "http://127.0.0.1" } } } },
        }),
        { host: "127.0.0.1", port: 80 },
      ),
      [{ servePort: 443, mount: "/", host: "box" }],
    );
    assert.deepEqual(parseTailscaleServeRoutesTo("{}", { host: "127.0.0.1", port: 3773 }), []);
    assert.deepEqual(parseTailscaleServeRoutesTo("null", { host: "127.0.0.1", port: 3773 }), []);
    assert.isUndefined(parseTailscaleServeRoutesTo("not json", { host: "127.0.0.1", port: 3773 }));
  });

  it("finds what holds a Serve port's root", () => {
    const target = { host: "127.0.0.1", port: 3773 };
    const status = JSON.stringify({
      TCP: { "8443": { TCPForward: "127.0.0.1:22" } },
      Web: {
        "box.tailnet.ts.net:443": {
          Handlers: { "/": { Proxy: "http://127.0.0.1:3773" }, "/x": { Proxy: "9000" } },
        },
        "old.tailnet.ts.net:443": { Handlers: { "/": { Proxy: "http://[::1]:4000" } } },
        "box.tailnet.ts.net:10000": { Handlers: { "/": { Proxy: "http://127.0.0.1:4001" } } },
        "box.tailnet.ts.net:10001": { Handlers: { "/": { Proxy: "http://10.0.0.5:4002" } } },
        "box.tailnet.ts.net:10002": { Handlers: { "/": { Text: "hi" } } },
      },
      Services: {
        "svc:t3": {
          Web: { "t3.tailnet.ts.net:10000": { Handlers: { "/": { Proxy: "4003" } } } },
        },
      },
    });
    assert.deepEqual(parseTailscaleServeRootHolders(status, 443, target), [
      { ours: true },
      { ours: false, loopback: { host: "::1", port: 4000 } },
    ]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 10000, target), [
      { ours: false, loopback: { host: "127.0.0.1", port: 4001 } },
    ]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 10001, target), [{ ours: false }]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 10002, target), [{ ours: false }]);
    assert.deepEqual(parseTailscaleServeRootHolders(status, 8443, target), [{ ours: false }]);
    assert.deepEqual(parseTailscaleServeRootHolders("null", 443, target), []);
    assert.isUndefined(parseTailscaleServeRootHolders("not json", 443, target));
  });

  it.effect("parses status facts", () =>
    Effect.gen(function* () {
      const status = yield* parseTailscaleStatus(tailscaleStatusJson);
      assert.deepEqual(status, {
        running: null,
        magicDnsName: "desktop.tail.ts.net",
        tailnetIpv4Addresses: ["100.100.100.100"],
        tailnetIpv6Addresses: ["fd7a:115c:a1e0::1"],
        httpsServeEnabled: null,
        peerIpv4Addresses: [],
        peers: [],
      });
    }),
  );

  it.effect("reads the HTTPS serve capability from the status capability map", () =>
    Effect.gen(function* () {
      const enabled = yield* parseTailscaleStatus(
        `{"Self":{"CapMap":{"https":null,"funnel":null}}}`,
      );
      assert.equal(enabled.httpsServeEnabled, true);

      const disabled = yield* parseTailscaleStatus(`{"Self":{"CapMap":{"funnel":null}}}`);
      assert.equal(disabled.httpsServeEnabled, false);
    }),
  );

  it.effect("keeps nonzero exit diagnostics structured", () => {
    const layer = layerMockSpawner(() => ({
      code: 7,
      stderr: "not logged in tskey-auth-secret-token-value",
    }));

    return Effect.gen(function* () {
      const error = yield* readTailscaleStatus.pipe(Effect.flip, Effect.provide(layer));

      assert.instanceOf(error, TailscaleCommandExitError);
      assert.equal(error.executable, "tailscale");
      assert.equal(error.subcommand, "status");
      assert.equal(error.argumentCount, 2);
      assert.equal(error.exitCode, 7);
      assert.equal(error.stdoutLength, 0);
      assert.equal(error.stderrLength, 43);
      assert.notProperty(error, "command");
      assert.notProperty(error, "stderr");
      assert.notInclude(error.message, "tskey-auth-secret-token-value");
      assert.equal(error.message, "tailscale status exited with code 7.");
      assert.equal(error.stderrDiagnostic, "not-logged-in");
      assertCarriesNoSecret(error, "tskey-auth-secret-token-value");
    });
  });

  it.effect("runs the Tailscale app's own CLI on macOS when tailscale is not on PATH", () =>
    Effect.gen(function* () {
      const appCli = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
      for (const [platform, failure, expected] of [
        ["darwin", "NotFound", ["tailscale", appCli]],
        ["darwin", "PermissionDenied", ["tailscale"]],
        ["linux", "NotFound", ["tailscale"]],
      ] as const) {
        const spawned: Array<string> = [];
        const status = yield* readTailscaleStatus.pipe(
          Effect.map((read) => read.magicDnsName),
          Effect.orElseSucceed(() => null),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provide(
            layerSpawner(
              ChildProcessSpawner.make((command) => {
                const executable = (command as unknown as { readonly command: string }).command;
                spawned.push(executable);
                return executable === "tailscale"
                  ? Effect.fail(
                      PlatformError.systemError({
                        _tag: failure,
                        module: "ChildProcess",
                        method: "spawn",
                      }),
                    )
                  : Effect.succeed(mockHandle({ stdout: tailscaleStatusJson }));
              }),
            ),
          ),
        );
        assert.deepEqual(spawned, [...expected], `${platform} ${failure}`);
        assert.equal(status, expected.length === 2 ? "desktop.tail.ts.net" : null);
      }
    }),
  );

  it.effect("confirms the winning peer route on Linux and macOS, reading status once", () =>
    Effect.gen(function* () {
      const host = "100.64.0.105";
      const self = "100.64.0.1";
      const peer = { Self: { TailscaleIPs: [self] }, Peer: { key: { TailscaleIPs: [host] } } };
      for (const platform of ["linux", "darwin"] as const) {
        for (const [backend, routeDevice, interfaceAddress, expected] of [
          ["Running", "tailscale0", self, true],
          ["Running", "wg0", "100.96.0.1", false],
          ["Stopped", "tailscale0", self, false],
          ["NeedsLogin", "tailscale0", self, false],
          ["Running", "tailscale0", "192.168.0.1", false],
        ] as const) {
          let statusReads = 0;
          const device =
            platform === "darwin" && routeDevice === "tailscale0" ? "utun7" : routeDevice;
          const confirmed = yield* confirmTailscalePeers([host, "100.64.0.10", host]).pipe(
            Effect.provideService(HostProcess.Platform, platform),
            Effect.provide(
              layerMockSpawner((command, args) => {
                if (command === "tailscale") {
                  statusReads++;
                  return { stdout: JSON.stringify({ BackendState: backend, ...peer }) };
                }
                if (command === "/sbin/route") {
                  assert.deepEqual(args, ["-n", "get", "-inet", host]);
                  return { stdout: `   route to: ${host}\n  interface: ${device}\n` };
                }
                if (command === "/sbin/ifconfig") {
                  assert.deepEqual(args, [device]);
                  return {
                    stdout: `${device}: flags=8051<UP,POINTOPOINT,RUNNING>\n\tinet ${interfaceAddress} --> ${interfaceAddress} netmask 0xffffffff\n`,
                  };
                }
                assert.equal(command, "ip");
                if (args[1] === "route") {
                  assert.deepEqual(args, ["-j", "route", "get", host]);
                  return { stdout: JSON.stringify([{ dev: device }]) };
                }
                assert.deepEqual(args, ["-j", "address", "show", "dev", device]);
                return { stdout: JSON.stringify([{ addr_info: [{ local: interfaceAddress }] }]) };
              }),
            ),
          );
          assert.deepEqual([...confirmed], expected ? [[host, host]] : []);
          assert.equal(statusReads, 1);
        }
      }
      for (const stdout of ["not json", JSON.stringify({ BackendState: "Running", Peer: {} })]) {
        assert.deepEqual(
          [
            ...(yield* confirmTailscalePeers([host]).pipe(
              Effect.provide(layerMockSpawner(() => ({ stdout }))),
            )),
          ],
          [],
        );
      }
      const status = JSON.stringify({ BackendState: "Running", ...peer });
      assert.deepEqual(
        [
          ...(yield* confirmTailscalePeers([host]).pipe(
            Effect.provide(layerMockSpawner(() => ({ stdout: status }))),
            Effect.provideService(HostProcess.Platform, "win32"),
          )),
        ],
        [],
      );
      let statusReads = 0;
      let usesTailnet = true;
      const counting = layerMockSpawner((command, args) => {
        if (command === "tailscale") {
          statusReads++;
          return { stdout: status };
        }
        if (args[1] === "route")
          return { stdout: JSON.stringify([{ dev: usesTailnet ? "tailscale0" : "wg0" }]) };
        return {
          stdout: JSON.stringify([{ addr_info: [{ local: usesTailnet ? self : "100.96.0.1" }] }]),
        };
      });
      const check = yield* makeTailscalePeerChecker().pipe(Effect.provide(counting));
      assert.deepEqual([...(yield* check([host]))], [[host, host]]);
      usesTailnet = false;
      assert.deepEqual([...(yield* check([host]))], []);
      assert.equal(statusReads, 1);
      // Checkers over one snapshot read status once until it expires, and still check each route.
      const snapshot = yield* tailscaleStatusSnapshot("5 seconds").pipe(Effect.provide(counting));
      const checkOnce = makeTailscalePeerChecker(snapshot).pipe(
        Effect.flatMap((fresh) => fresh([host])),
        Effect.map((confirmed) => [...confirmed]),
        Effect.provide(counting),
      );
      assert.deepEqual(yield* checkOnce, []);
      usesTailnet = true;
      assert.deepEqual(yield* checkOnce, [[host, host]]);
      assert.equal(statusReads, 2);
      yield* TestClock.adjust("5 seconds");
      yield* checkOnce;
      assert.equal(statusReads, 3);
      for (const failure of [{ code: 1 }, { stdout: "unparseable route" }, { stdout: "[]" }]) {
        assert.deepEqual(
          [
            ...(yield* confirmTailscalePeers([host]).pipe(
              Effect.provide(
                layerMockSpawner((command) =>
                  command === "tailscale" ? { stdout: status } : failure,
                ),
              ),
            )),
          ],
          [],
        );
      }
      const timedOut = yield* confirmTailscalePeers([host]).pipe(
        Effect.provide(layerSpawner(ChildProcessSpawner.make(() => Effect.never))),
        Effect.forkChild,
      );
      yield* TestClock.adjust("3500 millis");
      assert.deepEqual([...(yield* Fiber.join(timedOut))], []);
      const routeTimeout = yield* confirmTailscalePeers([host]).pipe(
        Effect.provide(
          layerSpawner(
            ChildProcessSpawner.make((command) =>
              command._tag === "StandardCommand" && command.command === "tailscale"
                ? Effect.succeed(mockHandle({ stdout: status }))
                : Effect.never,
            ),
          ),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("3500 millis");
      assert.deepEqual([...(yield* Fiber.join(routeTimeout))], []);
    }),
  );

  it.effect(
    "maps a peer's MagicDNS name to its Tailscale IPv4, and confirms fd7a peers by route",
    () =>
      Effect.gen(function* () {
        const name = "box.tail.ts.net";
        const peerV4 = "100.64.0.105";
        const peerV6 = "fd7a:115c:a1e0::5534:786a";
        const status = JSON.stringify({
          BackendState: "Running",
          Self: { TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"] },
          Peer: { key: { DNSName: "Box.tail.ts.net.", TailscaleIPs: [peerV4, peerV6] } },
        });
        for (const [routeDevice, hosts, expected] of [
          [
            "utun7",
            [name, `${name}.`],
            [
              [name, peerV4],
              [`${name}.`, peerV4],
            ],
          ],
          ["en0", [name], []],
          ["utun7", ["other.tail.ts.net"], []],
          ["utun7", [`[${peerV6}]`, "[fd7a:115c:a1e0::99]"], [[`[${peerV6}]`, `[${peerV6}]`]]],
          ["en0", [`[${peerV6}]`], []],
        ] as const) {
          const routed: Array<string> = [];
          const confirmed = yield* confirmTailscalePeers(hosts).pipe(
            Effect.provideService(HostProcess.Platform, "darwin"),
            Effect.provide(
              layerMockSpawner((command, args) => {
                if (command === "tailscale") return { stdout: status };
                if (command === "/sbin/route") {
                  routed.push(args.join(" "));
                  return { stdout: `  interface: ${routeDevice}\n` };
                }
                return {
                  stdout:
                    args[0] === "utun7"
                      ? "utun7: flags=8051\n\tinet 100.64.0.1 --> 100.64.0.1\n\tinet6 fd7a:115c:a1e0::1%utun7 prefixlen 48\n"
                      : "en0: flags=8863\n\tinet 192.168.1.20 netmask 0xffffff00\n",
                };
              }),
            ),
          );
          assert.deepEqual(
            [...confirmed],
            expected.map((entry) => [...entry]),
          );
          // A name is checked at the address it maps to; nothing resolves it.
          if (hosts[0] === name) {
            assert.isNotEmpty(routed);
            for (const route of routed) assert.equal(route, `-n get -inet ${peerV4}`);
          }
        }
      }),
  );

  // regression: #35510 - without the https capability `tailscale serve` prints an
  // enablement notice, writes no Serve config, and still exits 0.
  it.effect("fails serve when the tailnet has not enabled HTTPS", () => {
    const layer = layerMockSpawner((_command, args) => {
      if (args[0] === "status") {
        return {
          stdout:
            '{"BackendState":"Running","Self":{"DNSName":"desktop.tail.ts.net.","CapMap":{}}}',
        };
      }
      if (args[1] === "status") return { stdout: "{}\n" };
      return { stdout: "\nYou don't have permission to enable this feature.\n" };
    });

    return Effect.gen(function* () {
      const exit = yield* ensureTailscaleServe({ localPort: 3773 }).pipe(
        Effect.provide(layer),
        Effect.exit,
      );
      assert.isTrue(Exit.isFailure(exit), "no Serve route was configured");
    });
  });

  it.effect(
    "manageTailscaleServe preserves a live third-party route and takes over once that listener dies",
    () =>
      Effect.gen(function* () {
        let otherLive = true;
        let currentRoot: string | null = "http://127.0.0.1:9000";
        const calls: Array<ReadonlyArray<string>> = [];
        const layer = Layer.mergeAll(
          layerMockSpawner((_command, args) => {
            calls.push(args);
            if (args[0] === "status") return { stdout: tailscaleStatusJson };
            if (args[1] === "status") {
              return {
                stdout:
                  currentRoot === null
                    ? "{}"
                    : JSON.stringify({
                        TCP: { "8443": { HTTPS: true } },
                        Web: {
                          "desktop.tail.ts.net:8443": {
                            Handlers: { "/": { Proxy: currentRoot } },
                          },
                        },
                      }),
              };
            }
            if (args[args.length - 1] === "off") {
              currentRoot = null;
            } else {
              currentRoot = "http://127.0.0.1:3773";
            }
            return { stdout: "" };
          }),
          Layer.mock(NetService.NetService, {
            hasListenerOnHost: (port) => Effect.succeed(port === 9000 ? otherLive : port === 3773),
          }),
        );

        const scope = yield* Scope.make("sequential");
        yield* manageTailscaleServe({ localPort: 3773, servePort: 8443 }).pipe(
          Scope.provide(scope),
          Effect.provide(layer),
        );
        assert.equal(currentRoot, "http://127.0.0.1:9000");
        assert.isFalse(calls.some((args) => args.includes("--bg")));

        otherLive = false;
        yield* TestClock.adjust(Duration.seconds(30));
        assert.equal(currentRoot, "http://127.0.0.1:3773");

        yield* Scope.close(scope, Exit.void);
        assert.isNull(currentRoot);
      }),
  );

  // regression: #51110 - a clean restart leaves the Serve port empty, so a failed
  // startup read or configure must not leave it off for good.
  const layerEmptyServePort = (input: {
    readonly failServeStatus?: (call: number) => boolean;
    readonly failServeBg?: (call: number) => boolean;
    readonly serveStatusDelay?: Duration.Input;
  }) => {
    const state = { currentRoot: null as string | null, serveStatusCalls: 0, serveBgCalls: 0 };
    const layer = Layer.mergeAll(
      layerSpawner(
        ChildProcessSpawner.make((command) => {
          const { args } = command as unknown as { readonly args: ReadonlyArray<string> };
          if (args[0] === "status") {
            return Effect.succeed(mockHandle({ stdout: tailscaleStatusJson }));
          }
          if (args[1] === "status") {
            state.serveStatusCalls += 1;
            const handle = input.failServeStatus?.(state.serveStatusCalls)
              ? mockHandle({ code: 1 })
              : mockHandle({
                  stdout:
                    state.currentRoot === null
                      ? "{}"
                      : JSON.stringify({
                          TCP: { "8443": { HTTPS: true } },
                          Web: {
                            "desktop.tail.ts.net:8443": {
                              Handlers: { "/": { Proxy: state.currentRoot } },
                            },
                          },
                        }),
                });
            return state.serveStatusCalls === 1 && input.serveStatusDelay !== undefined
              ? Effect.succeed(handle).pipe(Effect.delay(input.serveStatusDelay))
              : Effect.succeed(handle);
          }
          if (args.includes("--bg")) {
            state.serveBgCalls += 1;
            if (input.failServeBg?.(state.serveBgCalls)) {
              return Effect.succeed(mockHandle({ code: 1, stderr: "connection refused" }));
            }
            state.currentRoot = "http://127.0.0.1:3773";
          }
          if (args[args.length - 1] === "off") state.currentRoot = null;
          return Effect.succeed(mockHandle({ stdout: "" }));
        }),
      ),
      Layer.mock(NetService.NetService, {
        hasListenerOnHost: (port) => Effect.succeed(port === 3773),
      }),
    );
    return { state, layer };
  };

  it.effect("manageTailscaleServe claims an empty Serve port after a failed startup read", () =>
    Effect.gen(function* () {
      const { state, layer } = layerEmptyServePort({ failServeStatus: (call) => call === 1 });
      const scope = yield* Scope.make("sequential");
      yield* manageTailscaleServe({ localPort: 3773, servePort: 8443 }).pipe(
        Scope.provide(scope),
        Effect.provide(layer),
      );
      assert.isNull(state.currentRoot);

      yield* TestClock.adjust(Duration.seconds(30));
      assert.equal(state.currentRoot, "http://127.0.0.1:3773");
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("manageTailscaleServe retries after a transient startup configure failure", () =>
    Effect.gen(function* () {
      const { state, layer } = layerEmptyServePort({ failServeBg: (call) => call === 1 });
      const scope = yield* Scope.make("sequential");
      const published = yield* manageTailscaleServe({ localPort: 3773, servePort: 8443 }).pipe(
        Scope.provide(scope),
        Effect.provide(layer),
      );
      assert.isFalse(published);
      assert.isNull(state.currentRoot);

      yield* TestClock.adjust(Duration.seconds(30));
      assert.equal(state.currentRoot, "http://127.0.0.1:3773");
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("manageTailscaleServe waits out a slow startup Serve status read", () =>
    Effect.gen(function* () {
      const { state, layer } = layerEmptyServePort({ serveStatusDelay: Duration.seconds(5) });
      const scope = yield* Scope.make("sequential");
      const fiber = yield* manageTailscaleServe({ localPort: 3773, servePort: 8443 }).pipe(
        Scope.provide(scope),
        Effect.provide(layer),
        Effect.forkChild,
      );
      yield* TestClock.adjust(Duration.seconds(5));
      assert.isTrue(yield* Fiber.join(fiber));
      assert.equal(state.currentRoot, "http://127.0.0.1:3773");
      yield* Scope.close(scope, Exit.void);
    }),
  );
});
