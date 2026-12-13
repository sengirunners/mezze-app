// oxlint-disable effecttsgo/node-builtin-import -- a fake zm daemon on a Unix socket, and the key file it checks.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type Approver,
  approverKeyPath,
  keyFingerprint,
  makeApprover,
  signAnswer,
  zmAnswerRequest,
  zmSocketRequest,
} from "./approver.ts";
import { fakeZm } from "./testing.ts";

// Go's ecdsa.ParseUncompressedPublicKey + VerifyASN1 over sha256, as zm checks.
const zmVerifies = (publicKey: string, message: Buffer, sig: string) => {
  const raw = Buffer.from(publicKey, "base64");
  assert.strictEqual(raw.length, 65);
  const key = NodeCrypto.createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33).toString("base64url"),
    },
    format: "jwk",
  });
  return NodeCrypto.verify("sha256", message, key, Buffer.from(sig, "base64"));
};

describe("signAnswer", () => {
  it("signs `as` into the payload only when the contact said it", () => {
    const { privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const key = {
      approver: "z3",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    };
    const fields = {
      daemon: "zm:a1",
      project: "P",
      ask: "A",
      cardSha256: "a".repeat(64),
      decision: "a",
      time: "2026-11-07T00:00:00Z",
    };
    const payload = (as?: "owner" | "contact") =>
      JSON.parse(Buffer.from(signAnswer(key, { ...fields, as }).payload, "base64").toString());
    assert.notProperty(payload(), "as");
    assert.strictEqual(payload("contact").as, "contact");
  });
});

// Every fake zm here has the receipt key route, so a key sign-in always starts.
const keyLogin = (approver: Approver, project: string) =>
  approver.keyLogin(project).pipe(Effect.map((start) => start!));

const RECEIPT = "zm:a1ab45d9748defdf";
const OTHER_RECEIPT = "zm:b2bb000000000000";
const ASK = "01M6M3Q3TY7N3XTQYF4X43C1WZ";
const PROJECT_ID = "01M67TDT7RA24PC1JXTSW01VEC";

const notFound = (message: string) => [404, { error: { code: "not_found", message } }] as const;

/** A key the authority bound: what a key sign-in's outcome carries. */
const boundAs = (publicKey: string, receipt = RECEIPT, approver = "key-dev-mac-0") => ({
  approver,
  fingerprint: keyFingerprint(publicKey),
  state: "active",
  receipt_key: receipt,
  account: "github:1001",
  login: "octo-person",
  machine: "dev-mac",
});

describe("Mezze's key", () => {
  it.live("makes one key, signs the key sign-in, keeps the binding 0600, and decides with it", () =>
    Effect.gen(function* () {
      let row: unknown = { name: "key-dev-mac-0", state: "active", via: "login" };
      const zm = yield* fakeZm((seen) => {
        if (seen.url === "/v0/receipts/key?project=alpha") return [200, { key_id: RECEIPT }];
        if (seen.url.startsWith("/v0/approvals/key?project=alpha&key=p256%3A")) return [200, row];
        if (seen.url === "/v0/approvers/self?project=alpha") {
          return [
            200,
            {
              approvers: [
                { name: "key-dev-mac-0", state: "active", key: "p256:aaaa", machine: "dev-mac" },
                { name: "alpha-phone", state: "active" },
                { name: "key-old", state: "removed", key: "p256:bbbb" },
              ],
            },
          ];
        }
        if (seen.url === "/v0/asks/01M6HELD0000000000000000AA/answer?project=alpha") {
          return [200, { id: "01M6HELD0000000000000000AA", released_unchecked: "zm-named-key" }];
        }
        if (seen.url === `/v0/asks/${ASK}/answer?project=alpha`) {
          return [200, { ask: ASK, decision: "b", approver: "key-dev-mac-0", method: "approver" }];
        }
        return [500, {}];
      });
      const home = NodePath.join(zm.dir, "z3home");
      const approver = yield* makeApprover(home);
      assert.deepStrictEqual(yield* approver.status(), { state: "unpaired", bindings: [] });

      const start = yield* keyLogin(approver, "alpha");
      const { body } = start;
      assert.strictEqual(start.receiptKey, RECEIPT);
      assert.strictEqual(body.purpose, "key");
      assert.isTrue(
        zmVerifies(
          body.key,
          Buffer.from(`zm-bind-key/1\n${RECEIPT}\nalpha\n${body.key}\n${body.nonce}\n${body.time}`),
          body.proof,
        ),
      );
      assert.match(body.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      const keyFile = approverKeyPath(home)!;
      assert.strictEqual(NodeFS.statSync(keyFile).mode & 0o777, 0o600);
      // The key is made once: every later sign-in sends it again, with a fresh nonce.
      const again = yield* keyLogin(approver, "alpha");
      assert.strictEqual(again.body.key, body.key);
      assert.strictEqual(again.body.install, body.install);
      assert.notStrictEqual(again.body.nonce, body.nonce);

      yield* approver.bound("alpha", RECEIPT, boundAs(body.key));
      const status = yield* approver.status();
      assert.strictEqual(status.state, "active");
      assert.strictEqual(status.receiptKey, RECEIPT);
      assert.deepInclude(status.bindings![0]!, {
        receiptKey: RECEIPT,
        project: "alpha",
        approver: "key-dev-mac-0",
        state: "active",
        via: "login",
        account: "github:1001",
        login: "octo-person",
        machine: "dev-mac",
      });
      assert.deepStrictEqual(status.bindings![0]!.activeKeys, [
        { approver: "key-dev-mac-0", fingerprint: "p256:aaaa", machine: "dev-mac" },
      ]);

      const decided = yield* approver.decide({
        id: ASK,
        project: "alpha",
        projectId: PROJECT_ID,
        cardSha256: "a".repeat(64),
        receiptKey: RECEIPT,
        decision: "b",
        text: "only these three",
      });
      assert.deepStrictEqual(decided, { decision: "b", approver: "key-dev-mac-0" });
      const answer = zm.seen.at(-1)!.body;
      assert.strictEqual(answer.approver, "key-dev-mac-0");
      const payload = Buffer.from(answer.payload, "base64");
      assert.isTrue(
        zmVerifies(body.key, Buffer.concat([Buffer.from("zm-answer/1\n"), payload]), answer.sig),
      );
      const signed = JSON.parse(payload.toString());
      assert.deepStrictEqual(
        { ...signed, time: undefined },
        {
          v: "zm-answer/1",
          daemon: RECEIPT,
          project: PROJECT_ID,
          ask: ASK,
          card_sha256: "a".repeat(64),
          decision: "b",
          text: "only these three",
          time: undefined,
        },
      );

      const released = yield* approver.decide({
        id: "01M6HELD0000000000000000AA",
        project: "alpha",
        projectId: PROJECT_ID,
        cardSha256: "a".repeat(64),
        receiptKey: RECEIPT,
        decision: "release-unchecked",
      });
      // The name is zm's, read from its answer; the signed payload says release-unchecked.
      assert.deepStrictEqual(released, { decision: "release-unchecked", approver: "zm-named-key" });

      // Another sign-in on this machine ended the key at the authority.
      row = {
        name: "key-dev-mac-0",
        state: "removed",
        via: "login",
        ended: "2026-11-14T10:00:00Z",
        ended_why: "replaced",
        replaced_by: "p256:cccc",
        machine: "dev-mac",
      };
      assert.deepInclude((yield* approver.status()).bindings![0]!, {
        state: "ended",
        endedWhy: "replaced",
        replacedBy: "p256:cccc",
        ended: "2026-11-14T10:00:00Z",
      });
      assert.strictEqual((yield* approver.status()).state, "unpaired");
      row = undefined;

      yield* approver.forget();
      assert.deepStrictEqual(yield* approver.status(), { state: "unpaired", bindings: [] });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("binds one key at two authorities, and a bind never replaces the key", () =>
    Effect.gen(function* () {
      let unreachable = false;
      const zm = yield* fakeZm((seen) => {
        if (seen.url === "/v0/receipts/key?project=alpha") return [200, { key_id: RECEIPT }];
        if (seen.url === "/v0/receipts/key?project=beta") return [200, { key_id: OTHER_RECEIPT }];
        if (unreachable && seen.url.startsWith("/v0/approvals/key?project=beta")) {
          return [502, { error: { code: "unavailable", message: "authority unreachable" } }];
        }
        if (seen.url.startsWith("/v0/approvals/key?")) return [200, { state: "active" }];
        return notFound("no such route here");
      });
      const approver = yield* makeApprover(NodePath.join(zm.dir, "z3home"));
      const alpha = yield* keyLogin(approver, "alpha");
      const beta = yield* keyLogin(approver, "beta");
      assert.strictEqual(alpha.body.key, beta.body.key);
      yield* approver.bound("alpha", RECEIPT, boundAs(alpha.body.key, RECEIPT, "key-a"));
      yield* approver.bound("beta", OTHER_RECEIPT, boundAs(beta.body.key, OTHER_RECEIPT, "key-b"));
      // Signing in again at alpha replaces only alpha's binding.
      yield* approver.bound("alpha", RECEIPT, boundAs(alpha.body.key, RECEIPT, "key-a2"));
      const bindings = (yield* approver.status()).bindings!;
      assert.deepStrictEqual(
        bindings.map((binding) => [binding.receiptKey, binding.project, binding.approver]).sort(),
        [
          [RECEIPT, "alpha", "key-a2"],
          [OTHER_RECEIPT, "beta", "key-b"],
        ],
      );
      // A hand starts only for the key at the authority that answers for the ask's project.
      assert.strictEqual(yield* approver.keyNameAt("alpha", RECEIPT), "key-a2");
      assert.strictEqual(yield* approver.keyNameAt("alpha", OTHER_RECEIPT), undefined);
      const unconfirmed = yield* approver.keyNameAt("gamma", RECEIPT).pipe(Effect.flip);
      assert.include(unconfirmed.message, "can't confirm its key");
      // A bind of some other key is not Z3's: nothing is kept.
      const foreign = yield* approver
        .bound("alpha", RECEIPT, {
          ...boundAs(alpha.body.key),
          fingerprint: "p256:0000000000000000",
        })
        .pipe(Effect.flip);
      assert.include(foreign.message, "not Mezze's key");
      // An outcome naming another authority than the one the proof was signed for is not kept.
      const misrouted = yield* approver
        .bound("alpha", RECEIPT, boundAs(alpha.body.key, OTHER_RECEIPT, "key-x"))
        .pipe(Effect.flip);
      assert.include(misrouted.message, "where Mezze signed in");
      // One authority that can't be read leaves the other's binding readable.
      unreachable = true;
      const mixed = (yield* approver.status()).bindings!;
      assert.deepStrictEqual(
        mixed.map((binding) => [binding.receiptKey, binding.state, binding.approver]).sort(),
        [
          [RECEIPT, "active", "key-a2"],
          [OTHER_RECEIPT, "unknown", "key-b"],
        ],
      );
      assert.strictEqual((yield* keyLogin(approver, "alpha")).body.key, alpha.body.key);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("reads a v1 key file as it is, and answers with its paired approver", () =>
    Effect.gen(function* () {
      let active = false;
      const zm = yield* fakeZm((seen) => {
        if (seen.url.startsWith("/v0/approvals/key?project=gamma&key=p256%3A")) {
          return [200, { name: "pat-z3", state: active ? "active" : "unconfirmed" }];
        }
        if (seen.url === `/v0/asks/${ASK}/answer?project=gamma`) {
          return [200, { ask: ASK, decision: "a", approver: "pat-z3", method: "approver" }];
        }
        return notFound("no such route here");
      });
      const home = NodePath.join(zm.dir, "z3home");
      const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", {
        namedCurve: "P-256",
      });
      const jwk = publicKey.export({ format: "jwk" });
      const raw = Buffer.concat([
        Buffer.from([4]),
        Buffer.from(jwk.x!, "base64url"),
        Buffer.from(jwk.y!, "base64url"),
      ]).toString("base64");
      const v1 = `${JSON.stringify({
        v: 1,
        approver: "pat-z3",
        project: "gamma",
        receiptKey: RECEIPT,
        fingerprint: keyFingerprint(raw),
        publicKey: raw,
        privateKey: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
        pairedAt: "2026-11-01T00:00:00Z",
      })}\n`;
      const keyFile = approverKeyPath(home)!;
      NodeFS.mkdirSync(NodePath.dirname(keyFile), { recursive: true });
      NodeFS.writeFileSync(keyFile, v1, { mode: 0o600 });
      const approver = yield* makeApprover(home);

      const unconfirmed = yield* approver.status();
      assert.strictEqual(unconfirmed.state, "unconfirmed");
      assert.deepInclude(unconfirmed.bindings![0]!, {
        receiptKey: RECEIPT,
        approver: "pat-z3",
        via: "pair",
        state: "unconfirmed",
      });
      active = true;
      assert.strictEqual((yield* approver.status()).state, "active");
      const decided = yield* approver.decide({
        id: ASK,
        project: "gamma",
        projectId: PROJECT_ID,
        cardSha256: "a".repeat(64),
        receiptKey: RECEIPT,
        decision: "a",
      });
      assert.strictEqual(decided.approver, "pat-z3");
      // Reading never rewrote it.
      assert.strictEqual(NodeFS.readFileSync(keyFile, "utf8"), v1);
      // An ask at an authority Z3's key is not bound at sends nothing.
      const elsewhere = yield* approver
        .decide({
          id: ASK,
          project: "gamma",
          projectId: PROJECT_ID,
          cardSha256: "a".repeat(64),
          receiptKey: OTHER_RECEIPT,
          decision: "a",
        })
        .pipe(Effect.flip);
      assert.include(elsewhere.message, "Sign in with GitHub");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "reads a key the authority forgot as missing, and probes a zm without the key route",
    () =>
      Effect.gen(function* () {
        let route = true;
        let probeAnswer = 403;
        const zm = yield* fakeZm((seen) => {
          if (seen.url === "/v0/receipts/key?project=alpha") return [200, { key_id: RECEIPT }];
          if (seen.url.startsWith("/v0/approvals/key?")) {
            return route
              ? notFound('no approver key "p256:x"')
              : notFound("no route GET /v0/approvals/key");
          }
          if (seen.url.startsWith("/v0/asks/00000000000000000000000000/answer")) {
            return probeAnswer === 404
              ? notFound("no such ask")
              : [403, { error: { code: "forbidden", message: "not signed by a paired key" } }];
          }
          return notFound("no such route here");
        });
        const approver = yield* makeApprover(NodePath.join(zm.dir, "z3home"));
        const { body } = yield* keyLogin(approver, "alpha");
        yield* approver.bound("alpha", RECEIPT, boundAs(body.key));
        assert.strictEqual((yield* approver.status()).bindings![0]!.state, "missing");
        route = false;
        assert.strictEqual((yield* approver.status()).bindings![0]!.state, "missing");
        probeAnswer = 404;
        assert.strictEqual((yield* approver.status()).bindings![0]!.state, "active");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("never keeps a key in T3 Code's own home", () => {
    assert.isUndefined(approverKeyPath(NodePath.join(NodeOS.homedir(), ".t3")));
    assert.strictEqual(
      approverKeyPath(NodePath.join(NodeOS.homedir(), ".z3")),
      NodePath.join(NodeOS.homedir(), ".z3", "zm", "approver.json"),
    );
  });
  it.live("tells a slow zm apart from a missing one", () =>
    Effect.gen(function* () {
      const zm = yield* fakeZm(() => [200, {}, 500]);
      const slow = yield* zmSocketRequest("GET", "/v0/slow", undefined, 50).pipe(Effect.flip);
      assert.strictEqual(slow.reason, "timed_out");
      // oxlint-disable-next-line effecttsgo/process-env-in-effect -- zmSocketPath reads $ZM_HOME; fakeZm restores it
      process.env.ZM_HOME = NodePath.join(zm.dir, "gone");
      const gone = yield* zmSocketRequest("GET", "/v0/slow").pipe(Effect.flip);
      assert.strictEqual(gone.reason, "command_failed");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.live("sends an answer again after a timeout or an unreachable authority, not a refusal", () =>
    Effect.gen(function* () {
      const err503 = () =>
        [503, { error: { code: "unavailable", message: "authority unreachable" } }] as const;
      const replies: Array<readonly [number, unknown] | readonly [number, unknown, number]> = [
        [200, {}, 500],
        err503(),
        [200, { decision: "a" }],
        [409, { error: { code: "conflict", message: "already decided" } }],
      ];
      const zm = yield* fakeZm(() => replies.shift()!);
      let built = 0;
      const body = Effect.sync(() => ({ decision: "a", try: ++built }));
      const timing = { timeoutMs: 100, backoffMs: 1 };
      const landed = yield* zmAnswerRequest("/v0/asks/A/choose", body, timing);
      assert.deepStrictEqual(landed, { status: 200, body: { decision: "a" } });
      assert.deepStrictEqual(
        zm.seen.map((seen) => seen.body),
        [1, 2, 3].map((n) => ({ decision: "a", try: n })),
      );
      const refused = yield* zmAnswerRequest("/v0/asks/A/choose", body, timing);
      assert.strictEqual(refused.status, 409);
      assert.strictEqual(zm.seen.length, 4);
      const down = err503();
      replies.push(down, down, down, down);
      const gaveUp = yield* zmAnswerRequest("/v0/asks/A/choose", body, timing);
      assert.strictEqual(gaveUp.status, 503);
      assert.strictEqual(zm.seen.length, 7);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
