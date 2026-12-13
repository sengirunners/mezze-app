// oxlint-disable effecttsgo/node-builtin-import -- fake zm executables
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { ZmAsk } from "./schema.ts";
import {
  plainRoute,
  secretHandoff,
  sendSecret,
  secretTarget,
  ZmSecretSendInput,
  type ZmRun,
  type ZmSecretRefusal,
  type ZmSecretSendResult,
} from "./secretDrop.ts";
import { runZmOutput } from "./server.ts";

const CANARY = "hunter2-canary-7f3a";
const FP = "abcdefghijklmnopqrstuvwxyz";
const MOVED = "zyxwvutsrqponmlkjihgfedcba";
const key = (pin: string, state = "active", fingerprint = FP) =>
  JSON.stringify([{ project: "sengi", machine: "dev-01", fingerprint, state, pin }]);
const drop = JSON.stringify({
  id: "01M7ZZZZZZZZZZZZZZZZZZZZZZ",
  project: "sengi",
  label: "sudo",
  to: "machine:dev-01",
  key_id: `zmkey:${FP}`,
  fingerprint: FP,
  sender: "ivo",
  size: 120,
  created: "2026-11-19T10:00:00Z",
  expires: "2026-11-20T10:00:00Z",
});

/**
 * A zm that answers `secret keys` (with `then` after the first listing) and `secret send` as given,
 * recording each argv and stdin.
 */
const fakeZm = (
  keys: { out: string; exit?: number; then?: string },
  send: { out: string; exit?: number },
) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-secret-"));
  const bin = NodePath.join(dir, "zm");
  const write = (name: string, text: string) =>
    NodeFS.writeFileSync(NodePath.join(dir, name), text);
  write("keys.out", keys.out);
  write("keys.then", keys.then ?? keys.out);
  write("send.out", send.out);
  NodeFS.writeFileSync(
    bin,
    `#!/bin/sh
echo "$@" >> "${dir}/argv"
case "$*" in
  *"secret keys"*) f=keys.out; [ -f "${dir}/listed" ] && f=keys.then; touch "${dir}/listed"
    cat "${dir}/$f" >&${keys.exit ? 2 : 1}; exit ${keys.exit ?? 0} ;;
  *"secret send"*) cat > "${dir}/stdin"; cat "${dir}/send.out" >&${send.exit ? 2 : 1}; exit ${send.exit ?? 0} ;;
esac
exit 9
`,
    { mode: 0o755 },
  );
  const read = (name: string) => {
    const path = NodePath.join(dir, name);
    return NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : undefined;
  };
  const run: ZmRun = (args, stdin) =>
    runZmOutput({ bin, args, ...(stdin === undefined ? {} : { stdin }) }).pipe(
      Effect.provide(NodeServices.layer),
    );
  return { run, argv: () => read("argv") ?? "", stdin: () => read("stdin") };
};

const decodeInput = Schema.decodeSync(ZmSecretSendInput);
const encodeInput = Schema.encodeSync(ZmSecretSendInput);

const input = (value = CANARY, fingerprint = FP, trustFirst = false) =>
  decodeInput({
    project: "sengi",
    machine: "dev-01",
    label: "sudo",
    fingerprint,
    trustFirst,
    value,
  });
const LOCAL = "127.0.0.1";

const refusalOf = (result: ZmSecretSendResult) =>
  result._tag === "refused" ? result.refusal : assert.fail("expected a refusal");

describe("sendSecret", () => {
  it.live("hands the value to zm secret send on stdin only, and answers the drop", () =>
    Effect.gen(function* () {
      const zm = fakeZm({ out: key("pinned") }, { out: drop });
      const result = yield* sendSecret(input(), zm.run, LOCAL);
      assert.strictEqual(result._tag, "sent");
      assert.strictEqual(result._tag === "sent" ? result.drop.fingerprint : "", FP);
      assert.strictEqual(zm.stdin(), CANARY);
      assert.include(
        zm.argv(),
        `--json --project sengi secret send --to machine:dev-01 --label sudo --expect-key ${FP}`,
      );
      assert.notInclude(zm.argv(), CANARY);
      assert.notInclude(JSON.stringify(result), CANARY);
    }),
  );

  it.live("sends to a key this machine never sent to only when the owner confirmed it", () =>
    Effect.gen(function* () {
      const unconfirmed = fakeZm({ out: key("new") }, { out: drop });
      assert.deepStrictEqual(refusalOf(yield* sendSecret(input(), unconfirmed.run, LOCAL)), {
        reason: "unconfirmed",
      });
      assert.isUndefined(unconfirmed.stdin());
      const confirmed = fakeZm({ out: key("new") }, { out: drop });
      const sent = yield* sendSecret(input(CANARY, FP, true), confirmed.run, LOCAL);
      assert.strictEqual(sent._tag, "sent");
    }),
  );

  it.live("takes the value only from a socket on this machine", () =>
    Effect.gen(function* () {
      for (const caller of ["192.168.1.20", "203.0.113.7", "::ffff:10.0.0.2", undefined]) {
        const zm = fakeZm({ out: key("pinned") }, { out: drop });
        assert.deepStrictEqual(refusalOf(yield* sendSecret(input(), zm.run, caller)), {
          reason: "plain-route",
        });
        assert.strictEqual(zm.argv(), "", String(caller));
      }
      for (const caller of ["::1", "::ffff:127.0.0.1", "127.0.0.53"]) {
        const zm = fakeZm({ out: key("pinned") }, { out: drop });
        assert.strictEqual((yield* sendSecret(input(), zm.run, caller))._tag, "sent", caller);
      }
    }),
  );

  it.live(
    "refuses before sending: no key, a changed or unknown pin, another key than shown, an unavailable authority",
    () =>
      Effect.gen(function* () {
        const cases: ReadonlyArray<{
          keys: { out: string; exit?: number };
          shown?: string;
          want: ZmSecretRefusal;
        }> = [
          { keys: { out: "null" }, want: { reason: "no-key" } },
          {
            keys: { out: key("pinned") },
            shown: "SHOWNBEFOREROTATION",
            want: { reason: "key-moved", fingerprint: FP },
          },
          {
            keys: { out: key("tofu-later") },
            want: {
              reason: "refused",
              message: `zm reports dev-01's key as "tofu-later", which this Mezze doesn't know.`,
              hint: "Update Mezze, or send it with zm secret send on this machine.",
            },
          },
          { keys: { out: key("pinned", "revoked") }, want: { reason: "no-key" } },
          { keys: { out: key("changed") }, want: { reason: "key-changed", fingerprint: FP } },
          {
            keys: {
              out: '{"error":{"code":"unavailable","message":"authority unreachable"}}',
              exit: 3,
            },
            want: { reason: "unavailable" },
          },
        ];
        for (const entry of cases) {
          const zm = fakeZm(entry.keys, { out: drop });
          assert.deepStrictEqual(
            refusalOf(yield* sendSecret(input(CANARY, entry.shown), zm.run, LOCAL)),
            entry.want,
          );
          assert.isUndefined(zm.stdin(), "the value never reached zm");
        }
      }),
  );

  it.live(
    "carries zm's own refusal of the send by its JSON error, its exit 3, and a key moved since",
    () =>
      Effect.gen(function* () {
        const conflict = fakeZm(
          { out: key("pinned") },
          {
            out: 'first send to dev-01\n{"error":{"code":"conflict","message":"over 100 drops for one machine","hint":"withdraw one"}}\n',
            exit: 1,
          },
        );
        assert.deepStrictEqual(refusalOf(yield* sendSecret(input(), conflict.run, LOCAL)), {
          reason: "refused",
          message: "over 100 drops for one machine",
          hint: "withdraw one",
        });
        const moved = fakeZm(
          // oxlint-disable-next-line unicorn/no-thenable -- a fake zm step list, never awaited.
          { out: key("pinned"), then: key("changed", "active", MOVED) },
          {
            out: `{"error":{"code":"conflict","message":"machine dev-01's listed key is ${MOVED}, not the expected ${FP}: nothing was sealed"}}\n`,
            exit: 1,
          },
        );
        assert.deepStrictEqual(refusalOf(yield* sendSecret(input(), moved.run, LOCAL)), {
          reason: "key-moved",
          fingerprint: MOVED,
        });
        const down = fakeZm({ out: key("pinned") }, { out: "zm: dial: refused\n", exit: 3 });
        assert.deepStrictEqual(refusalOf(yield* sendSecret(input(), down.run, LOCAL)), {
          reason: "unavailable",
        });
      }),
  );

  it.live("never runs zm for a target zm would refuse, or for nothing typed", () =>
    Effect.gen(function* () {
      const zm = fakeZm({ out: key("pinned") }, { out: drop });
      const bad = [
        { ...input(), machine: "--to=evil" },
        { ...input(), label: "has space" },
        { ...input(), project: "-P" },
        input(""),
      ];
      for (const entry of bad) {
        assert.strictEqual((yield* sendSecret(entry, zm.run, LOCAL))._tag, "refused");
      }
      assert.strictEqual(zm.argv(), "");
    }),
  );
});

describe("plainRoute", () => {
  it("lets the value travel only over loopback or TLS to the zm that seals it", () => {
    for (const url of [
      "http://127.0.0.1:3773/",
      "http://localhost:5733",
      "http://[::1]:3773",
      "https://box.tail1.ts.net/",
      "ws://127.0.0.1:3773/ws",
      "wss://box.tail1.ts.net/ws",
    ]) {
      assert.isFalse(plainRoute(url), url);
    }
    for (const url of [
      "http://192.168.1.20:3773/",
      "http://dev-01:3773",
      "http://127.0.0.1.evil.example/",
      "ws://192.168.1.20:3773/ws",
      "not a url",
    ]) {
      assert.isTrue(plainRoute(url), url);
    }
  });
});

describe("ZmSecretSendInput", () => {
  it("keeps the value redacted once decoded, so a logged payload never prints it", () => {
    const decoded = input();
    assert.isTrue(Redacted.isRedacted(decoded.value));
    assert.notInclude(String(decoded.value), CANARY);
    assert.notInclude(JSON.stringify(decoded), CANARY);
    assert.strictEqual(encodeInput({ ...decoded, value: Redacted.make(CANARY) }).value, CANARY);
  });
});

describe("secretTarget", () => {
  const ask = (action: Record<string, unknown>): ZmAsk => ({
    id: "a1",
    status: "open",
    created: "2026-11-19T10:00:00Z",
    card: {
      question: "Hand dev-01 the sudo password?",
      choices: [
        { key: "a", label: "Send it" },
        { key: "b", label: "Not now" },
      ],
      action: { kind: "secret", on: "a", ...action },
    },
  });

  it("reads the machine, label and job a secret card names", () => {
    assert.deepStrictEqual(secretTarget(ask({ machine: "dev-01", label: "sudo", job: "disk" })), {
      on: "a",
      machine: "dev-01",
      label: "sudo",
      job: "disk",
    });
  });

  it("names no target when the machine or label is not zm's grammar", () => {
    assert.isUndefined(secretTarget(ask({ machine: "dev-01" })));
    assert.isUndefined(secretTarget(ask({ machine: "Dev 01", label: "sudo" })));
    assert.isUndefined(secretTarget(ask({ machine: "dev-01", label: "-x" })));
  });
});

describe("secretHandoff", () => {
  const sent: ZmSecretSendResult = {
    _tag: "sent",
    drop: {
      id: "01M7ZZZZZZZZZZZZZZZZZZZZZZ",
      project: "sengi",
      label: "sudo",
      to: "machine:dev-01",
      fingerprint: FP,
      expires: "2026-11-20T10:00:00Z",
    },
  };
  const recorder = (answers: ReadonlyArray<ZmSecretSendResult | { failure: string }>) => {
    const values: Array<Redacted.Redacted<string>> = [];
    let next = 0;
    return {
      values,
      send: async (value: Redacted.Redacted<string>) => {
        values.push(value);
        return answers[next++] ?? assert.fail("sent more than expected");
      },
    };
  };

  it("sends once, and a retry after the drop went only answers again", async () => {
    const zm = recorder([sent]);
    const handoff = secretHandoff(CANARY, "dev-01", zm.send);
    const first = await handoff();
    const again = await handoff();
    assert.deepStrictEqual(first, again);
    assert.strictEqual(zm.values.length, 1);
    assert.strictEqual(Redacted.value(zm.values[0]!), CANARY);
    assert.include(first.ok ? first.note : "", "zm secret pickup 01M7ZZZZZZZZZZZZZZZZZZZZZZ");
    assert.notInclude(JSON.stringify(first), CANARY);
  });

  it("says a refusal in plain words with its next step, and lets go of the value", async () => {
    const zm = recorder([{ _tag: "refused", refusal: { reason: "key-changed", fingerprint: FP } }]);
    const handoff = secretHandoff(CANARY, "dev-01", zm.send);
    const refused = await handoff();
    assert.isFalse(refused.ok);
    const message = refused.ok ? "" : refused.problem.message;
    assert.include(message, "dev-01's key changed");
    assert.include(message, `zm secret trust ${FP}`);
    const retried = await handoff();
    assert.include(retried.ok ? "" : retried.problem.message, "Type it again");
    assert.strictEqual(zm.values.length, 1, "a retry never sends without a new value");
  });

  it("names a transport failure without the value", async () => {
    const zm = recorder([{ failure: "the connection closed" }]);
    const failed = await secretHandoff(CANARY, "dev-01", zm.send)();
    assert.include(failed.ok ? "" : failed.problem.message, "the connection closed");
    assert.notInclude(JSON.stringify(failed), CANARY);
  });
});
