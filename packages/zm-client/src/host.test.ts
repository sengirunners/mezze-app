// oxlint-disable effecttsgo/node-builtin-import -- fake zm executables
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  hostShareArgs,
  joinedPools,
  makeShareGate,
  isPinnedImage,
  ZmHostReport,
  ZmHostShareResult,
  type ZmHostShareInput,
} from "./host.ts";
import { runZmJson } from "./server.ts";

const DIGEST = "a".repeat(64);
const IMAGE = `registry.example/runner@sha256:${DIGEST}`;

// Shaped like `zm host doctor --json` on a Linux box with Docker but no isolating runtime.
const doctor = {
  os: "linux",
  arch: "amd64",
  cores: 16,
  ram_mb: 63000,
  free_disk_gb: 412.5,
  state_dir: "/home/owner/.zm",
  kvm: false,
  kvm_problem: "/dev/kvm is not readable by this user",
  kvm_root_steps: ["usermod -aG kvm owner"],
  layers: [
    { name: "incus", available: false, supported: false, problems: ["incus is not installed"] },
    {
      name: "oci",
      available: false,
      supported: true,
      version: "27.3.1",
      cli: "docker",
      problems: ["no isolating runtime (Kata or runsc)"],
      root_steps: ["apt-get install -y kata-containers"],
    },
    { name: "tart", available: false, supported: true },
  ],
  share: 0.5,
  sizes: [
    { name: "c1m2", cpu: 1, memory_mb: 2048 },
    { name: "c2m4", cpu: 2, memory_mb: 4096 },
  ],
  best_layer: "oci",
  root_command: "sudo sh -c 'apt-get install -y kata-containers'",
};

const decode = <S extends Schema.Decoder<unknown>>(schema: S, value: unknown) =>
  Schema.decodeUnknownSync(schema)(value) as S["Type"];

describe("zm host doctor report", () => {
  it("decodes real doctor output, ignoring fields the card does not read", () => {
    const report = decode(ZmHostReport, doctor);
    assert.strictEqual(report.best_layer, "oci");
    assert.strictEqual(report.layers?.[1]?.problems?.[0], "no isolating runtime (Kata or runsc)");
    assert.deepStrictEqual(
      report.sizes?.map((size) => size.name),
      ["c1m2", "c2m4"],
    );
  });

  it("reads Go's null for an empty list", () => {
    const report = decode(ZmHostReport, { ...doctor, sizes: null, layers: null });
    assert.isNull(report.sizes);
    assert.isNull(report.layers);
  });
});

describe("zm host share result", () => {
  it("decodes bound, failed and still-bound sizes", () => {
    const result = decode(ZmHostShareResult, {
      layer: "oci",
      dry_run: false,
      pulls: [{ what: "pull", command: ["docker", "pull", IMAGE] }],
      sizes: [
        {
          size: { name: "c1m2", cpu: 1, memory_mb: 2048 },
          binding: "box-c1m2",
          config: { image: IMAGE },
          conformance_command: ["zm-run-conformance"],
          passed: true,
          bound: true,
        },
        {
          size: { name: "c2m4", cpu: 2, memory_mb: 4096 },
          binding: "box-c2m4",
          config: null,
          conformance_command: null,
          passed: false,
          bound: false,
          error: "conformance failed",
          still_bound: true,
          output: "long log",
        },
      ],
    });
    assert.deepStrictEqual(
      result.sizes?.map((size) => [size.bound, size.still_bound ?? false]),
      [
        [true, false],
        [false, true],
      ],
    );
  });
});

describe("isPinnedImage", () => {
  it("is zm's rule: ref@sha256:<64 hex>, starts [a-z0-9], no comma, no space", () => {
    assert.isTrue(isPinnedImage(IMAGE));
    assert.isTrue(isPinnedImage(`0img@sha256:${DIGEST}`));
    for (const bad of [
      "registry.example/runner:latest",
      `registry.example/runner@sha256:${"a".repeat(63)}`,
      `registry.example/runner@sha256:${"A".repeat(64)}`,
      `-v/x:/y@sha256:${DIGEST}`,
      `Runner@sha256:${DIGEST}`,
      `a,b@sha256:${DIGEST}`,
      `a b@sha256:${DIGEST}`,
      `@sha256:${DIGEST}`,
      "",
    ]) {
      assert.isFalse(isPinnedImage(bad), bad);
    }
  });
});

describe("hostShareArgs", () => {
  const input = (overrides: Partial<ZmHostShareInput> = {}): ZmHostShareInput => ({
    images: [IMAGE],
    dryRun: true,
    ...overrides,
  });

  it("builds argv, one --image each, previewing with --dry-run", () => {
    assert.deepStrictEqual(hostShareArgs(input({ images: [IMAGE, `b@sha256:${DIGEST}`] })), [
      "host",
      "share",
      "--image",
      IMAGE,
      "--image",
      `b@sha256:${DIGEST}`,
      "--dry-run",
      "--json",
    ]);
    const real = hostShareArgs(input({ dryRun: false, layer: "oci", sizes: ["c1m2", "c2m4"] }));
    assert.deepStrictEqual(real, [
      "host",
      "share",
      "--image",
      IMAGE,
      "--layer",
      "oci",
      "--sizes",
      "c1m2,c2m4",
      "--json",
    ]);
  });

  it("runs with no image, leaving zm's default, and names the pool with --pool", () => {
    assert.deepStrictEqual(hostShareArgs(input({ images: [], dryRun: false, pool: "friends" })), [
      "host",
      "share",
      "--pool",
      "friends",
      "--json",
    ]);
    assert.deepStrictEqual(hostShareArgs(input({ images: [], dryRun: false })), [
      "host",
      "share",
      "--json",
    ]);
  });

  it("takes zm's slug shapes for a pool, dots and underscores included", () => {
    for (const pool of ["my_team", "team.dev", "a", "a1-b_c.d", "a".repeat(63)]) {
      const args = hostShareArgs(input({ images: [], dryRun: false, pool }));
      assert.deepStrictEqual(args, ["host", "share", "--pool", pool, "--json"]);
    }
  });

  it("refuses with words, never argv, for an unpinned image, a bad size or a bad pool", () => {
    for (const pool of ["--evil", "-x", "a/b", "a b", "a..b", "Team", "", "a".repeat(64)]) {
      assert.match(String(hostShareArgs(input({ pool }))), /not a pool name/, pool);
    }
    assert.match(String(hostShareArgs(input({ images: ["x:latest"] }))), /not pinned/);
    assert.match(String(hostShareArgs(input({ sizes: ["--evil"] }))), /not a size name/);
  });
});

const fakeZm = (script: string) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-host-"));
  const bin = NodePath.join(dir, "zm");
  NodeFS.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return bin;
};

describe("zm host share through runZmJson", () => {
  const body = JSON.stringify({ layer: "oci", dry_run: false, pulls: null, sizes: [] });

  it.live("keeps the JSON zm prints when some sizes stayed unbound (exit 1)", () =>
    Effect.gen(function* () {
      const bin = fakeZm(`echo '${body}'\necho 'Error: some sizes stayed unbound' >&2\nexit 1`);
      const result = yield* runZmJson(["host", "share"], ZmHostShareResult, bin, undefined, true);
      assert.strictEqual(result.layer, "oci");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("still fails on a nonzero exit with no JSON, and without the option", () =>
    Effect.gen(function* () {
      const refused = fakeZm(`echo 'layer oci is not ready' >&2\nexit 1`);
      const error = yield* runZmJson(
        ["host", "share"],
        ZmHostShareResult,
        refused,
        undefined,
        true,
      ).pipe(Effect.flip);
      assert.match(error.message, /not ready/);
      const strict = fakeZm(`echo '${body}'\nexit 1`);
      const failed = yield* runZmJson(["host", "share"], ZmHostShareResult, strict).pipe(
        Effect.flip,
      );
      assert.strictEqual(failed.reason, "command_failed");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("makeShareGate", () => {
  it.effect("refuses a second share while one runs, and allows the next after it ends", () =>
    Effect.gen(function* () {
      const exclusive = yield* makeShareGate();
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const first = yield* Effect.forkChild(
        exclusive(
          Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
        ),
      );
      yield* Deferred.await(started);
      const refused = yield* exclusive(Effect.succeed("second")).pipe(Effect.flip);
      assert.strictEqual(refused.reason, "command_failed");
      assert.match(refused.message, /already running/);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      assert.strictEqual(yield* exclusive(Effect.succeed("third")), "third");
    }),
  );

  it.effect("frees the gate when a share fails", () =>
    Effect.gen(function* () {
      const exclusive = yield* makeShareGate();
      yield* exclusive(Effect.fail("boom")).pipe(Effect.flip);
      assert.strictEqual(yield* exclusive(Effect.succeed("ok")), "ok");
    }),
  );
});

describe("joinedPools", () => {
  it("lists each joined pool once, sorted, skipping revoked and purged joins", () => {
    assert.deepStrictEqual(joinedPools([]), []);
    assert.deepStrictEqual(joinedPools([{}, { cap: null }, { cap: { slug: null } }]), []);
    assert.deepStrictEqual(joinedPools([{ state: "revoked", cap: { slug: "friends" } }]), []);
    assert.deepStrictEqual(
      joinedPools([
        { state: "ok", cap: { slug: "zm" } },
        // A missing state is from an older zm, which lists only good joins.
        { cap: { slug: "acme" } },
        { state: "revoked", cap: { slug: "friends" } },
        { state: "purged", cap: { slug: "old" } },
        { state: "ok", cap: { slug: "zm" } },
      ]),
      ["acme", "zm"],
    );
  });
});
