// oxlint-disable effecttsgo/node-builtin-import -- Z3's key file lives in a temp home beside the fake zm.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as NodePath from "node:path";

import { keyFingerprint, makeApprover } from "./approver.ts";
import { chooseProblem, makeOwner } from "./owner.ts";
import { fakeZm, type Seen } from "./testing.ts";

const ASK = "01M6M3Q3TY7N3XTQYF4X43C1WZ";
const err = (status: number, message: string) =>
  [status, { error: { code: "x", message } }] as const;
// zm's 409 on an answered ask carries the standing decision as `error.data`.
const decided = (data: unknown) =>
  [409, { error: { code: "conflict", message: `ask ${ASK} was already decided`, data } }] as const;

describe("Mezze decides as the project's owner", () => {
  it.live("reads the owner right, falling back to unknown on a zm without the read", () =>
    Effect.gen(function* () {
      yield* fakeZm((seen) => {
        if (seen.url === "/v0/team/remotes") {
          return [200, { remotes: [{ project: { slug: "harbor" }, url: "http://zm-a:7433/" }] }];
        }
        if (seen.url === "/v0/tailnet") return [200, { url: "http://zm-mac:7433" }];
        if (seen.url === "/v0/owner?project=harbor") {
          return [200, { project: "harbor", identity: "ivo-account", owner: true, github: "ic" }];
        }
        if (seen.url === "/v0/owner?project=sengi") {
          return [200, { project: "sengi", identity: "ivo-account", owner: false }];
        }
        return err(404, "no route GET /v0/owner");
      });
      const owner = makeOwner();
      const { projects } = yield* owner.statuses(["harbor", "sengi", "zm", "harbor"]);
      assert.deepStrictEqual(projects, [
        {
          project: "harbor",
          decides: true,
          github: "ic",
          identity: "ivo-account",
          approvals: "http://zm-a:7433/v0/approvals",
        },
        {
          project: "sengi",
          decides: false,
          github: null,
          identity: "ivo-account",
          approvals: "http://zm-mac:7433/v0/approvals",
        },
        {
          project: "zm",
          decides: null,
          github: null,
          approvals: "http://zm-mac:7433/v0/approvals",
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("chooses once and turns each refusal into one plain sentence", () =>
    Effect.gen(function* () {
      let next: readonly [number, unknown] = [
        200,
        { ask: ASK, decision: "other", method: "owner" },
      ];
      const zm = yield* fakeZm(() => next);
      const owner = makeOwner("dev-05");
      const choose = owner.choose({
        id: ASK,
        project: "harbor",
        decision: "other",
        text: "only three",
      });

      assert.deepStrictEqual(yield* choose, { _tag: "decided", decision: "other" });
      assert.deepStrictEqual(zm.seen[0], {
        method: "POST",
        url: `/v0/asks/${ASK}/choose?project=harbor`,
        protocol: "zm/v0",
        body: { decision: "other", text: "only three" },
      });

      const cases = [
        [
          err(403, "only the project's owner or an admin answers an ask"),
          "Only an owner of this project can decide this.",
          "sign-in",
        ],
        [
          err(403, "a pull request's ask is decided on a paired device over the tailnet"),
          "A pull request's ask is answered on zm's approvals page.",
          undefined,
        ],
        [
          [
            403,
            {
              error: {
                code: "forbidden",
                message: "this choice runs something",
                data: { reason: "signed-only" },
              },
            },
          ] as const,
          "This choice runs a command, so it takes a signed answer: sign in with GitHub in Mezze, or answer on your phone.",
          "pair-key",
        ],
        [
          // zm from before the reason: the same refusal, said only in its fixed message.
          err(403, "answer on a paired device or in Mezze: this choice runs something"),
          "This choice runs a command, so it takes a signed answer: sign in with GitHub in Mezze, or answer on your phone.",
          "pair-key",
        ],
        [err(409, "ask already decided"), "This ask was already decided.", "refresh"],
        [
          decided({
            ask: ASK,
            decision: "b",
            approver: "bea",
            method: "owner",
            time: "2026-11-12T10:00:00Z",
            receipt: { sig: "x" },
            answer: "B) Keep last year's swaps [only these three]",
            text: "only these three",
          }),
          "Already answered by bea: B) Keep last year's swaps [only these three]",
          "refresh",
          {
            decision: "b",
            approver: "bea",
            text: "only these three",
            answer: "B) Keep last year's swaps [only these three]",
          },
        ],
        [decided({ decision: 7 }), "This ask was already decided.", "refresh"],
        [err(409, "ask 01X was withdrawn"), "This ask was withdrawn.", "refresh"],
        [
          err(409, "nobody holds bd:harbor-1 and zm does not know who created it"),
          "zm couldn't record that answer. Try again.",
          "retry",
        ],
        [err(404, "no such ask"), "This ask is gone. It may have been withdrawn.", "refresh"],
      ] as const;
      for (const row of cases) {
        const [answer, message, action] = row;
        next = answer;
        const result = yield* choose;
        assert.strictEqual(result._tag, "refused");
        if (result._tag !== "refused") continue;
        assert.strictEqual(result.problem.message, message);
        assert.strictEqual(result.problem.action, action);
        assert.strictEqual(result.problem.detail, answer[1].error.message);
        assert.deepStrictEqual(result.problem.prior, row.length > 3 ? row[3] : undefined);
      }
      // A 503 is sent again first (approver.test.ts); this is what the card says once it gives up.
      const [status, body] = err(503, "authority unreachable");
      assert.include(chooseProblem({ status, body }, "dev-05"), {
        message: "Mezze can't reach zm on dev-05 right now. Try again in a minute.",
        action: "retry",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("undoes an applied default and turns each refusal into one plain sentence", () =>
    Effect.gen(function* () {
      let next: readonly [number, unknown] = [200, { id: ASK, status: "open" }];
      const zm = yield* fakeZm(() => next);
      const undo = makeOwner("dev-05").undoDefault({ id: ASK, project: "harbor" });

      assert.deepStrictEqual(yield* undo, { _tag: "undone" });
      assert.deepStrictEqual(zm.seen[0], {
        method: "POST",
        url: `/v0/asks/${ASK}/undo?project=harbor`,
        protocol: "zm/v0",
        body: {},
      });

      const cases = [
        [
          err(403, "only the project's owner or an admin answers an ask"),
          "Only an owner of this project can decide this.",
          "sign-in",
        ],
        [
          err(409, "ask has no applied default to undo"),
          "There's no default to undo here.",
          "refresh",
        ],
        [err(409, "ask already answered"), "This ask was already answered.", "refresh"],
        [err(404, "no such ask"), "This ask is gone. It may have been withdrawn.", "refresh"],
        [
          err(503, "authority unreachable"),
          "Mezze can't reach zm on dev-05 right now. Try again in a minute.",
          "retry",
        ],
        [err(500, "boom"), "zm couldn't undo that. Try again.", "retry"],
      ] as const;
      for (const [answer, message, action] of cases) {
        next = answer;
        const result = yield* undo;
        assert.strictEqual(result._tag, "refused");
        if (result._tag !== "refused") continue;
        assert.strictEqual(result.problem.message, message);
        assert.strictEqual(result.problem.action, action);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "says how an answered card's work went, on zm's confirm, object, step and retry routes",
    () =>
      Effect.gen(function* () {
        let next: readonly [number, unknown] = [200, { id: ASK, status: "answered" }];
        const zm = yield* fakeZm(() => next);
        const owner = makeOwner("dev-05");
        const looksRight = owner.askOutcome({ id: ASK, project: "harbor", outcome: "confirm" });
        const wrong = owner.askOutcome({
          id: ASK,
          project: "harbor",
          outcome: "object",
          note: "red",
        });
        const didIt = owner.askOutcome({
          id: ASK,
          project: "harbor",
          outcome: "stepDone",
          card_sha256: "c0ffee",
        });

        assert.deepStrictEqual(yield* looksRight, { _tag: "recorded" });
        assert.deepStrictEqual(yield* wrong, { _tag: "recorded" });
        const stuck = owner.askOutcome({
          id: ASK,
          project: "harbor",
          outcome: "stuck",
          card_sha256: "c0ffee",
          note: "no Agree button",
        });
        assert.deepStrictEqual(yield* didIt, { _tag: "recorded" });
        assert.deepStrictEqual(yield* stuck, { _tag: "recorded" });
        const again = owner.askOutcome({
          id: ASK,
          project: "harbor",
          outcome: "retry",
          card_sha256: "c0ffee",
        });
        assert.deepStrictEqual(yield* again, { _tag: "recorded" });
        assert.deepStrictEqual(
          zm.seen.map((seen) => [seen.url, seen.body]),
          [
            [`/v0/asks/${ASK}/action/confirm?project=harbor`, {}],
            [`/v0/asks/${ASK}/object?project=harbor`, { note: "red" }],
            [`/v0/asks/${ASK}/step?project=harbor`, { card_sha256: "c0ffee" }],
            [
              `/v0/asks/${ASK}/stuck?project=harbor`,
              { card_sha256: "c0ffee", note: "no Agree button" },
            ],
            [`/v0/asks/${ASK}/action/retry?project=harbor`, { card_sha256: "c0ffee" }],
          ],
        );
        next = err(409, "no action that ran");
        const stale = yield* looksRight;
        assert.strictEqual(stale._tag === "refused" && stale.problem.action, "refresh");
        next = err(403, "only the project's owner or an admin answers an ask");
        const notOwner = yield* wrong;
        assert.strictEqual(notOwner._tag === "refused" && notOwner.problem.action, "sign-in");
        next = err(403, "only ivo says their own step is done");
        const notTheirs = yield* didIt;
        // The reason stays on the card: no action, so the card does not just refresh silently.
        assert.ok(notTheirs._tag === "refused" && notTheirs.problem.action === undefined);
        assert.match(notTheirs.problem.message, /Only the person this card is for/);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("cancels a step by giving its work up, then takes it off Decisions", () =>
    Effect.gen(function* () {
      let next: readonly [number, unknown] = [200, { id: ASK, status: "answered" }];
      const zm = yield* fakeZm(() => next);
      const owner = makeOwner("dev-05");
      const cancel = owner.askOutcome({
        id: ASK,
        project: "harbor",
        outcome: "cancel",
        card_sha256: "c0ffee",
      });

      assert.deepStrictEqual(yield* cancel, { _tag: "recorded" });
      assert.deepStrictEqual(
        zm.seen.map((seen) => [seen.url, seen.body]),
        [
          [
            `/v0/asks/${ASK}/check?project=harbor`,
            {
              card_sha256: "c0ffee",
              give_up: "the person cancelled this from Decisions: stop work on it",
            },
          ],
          [`/v0/asks/${ASK}/action/confirm?project=harbor`, {}],
        ],
      );

      // A give-up zm refuses confirms nothing.
      next = err(403, "only its asker, or who may operate on its area, reports an ask's check");
      const refused = yield* cancel;
      assert.ok(refused._tag === "refused");
      assert.strictEqual(refused.problem.message, "Only an owner of this project can cancel this.");
      assert.strictEqual(zm.seen.length, 3);

      // Given up already (its confirm failed before): the press goes on to confirm it.
      next = err(409, "ask's work is already failed");
      yield* cancel;
      assert.deepStrictEqual(
        zm.seen.slice(3).map((seen) => seen.url),
        [`/v0/asks/${ASK}/check?project=harbor`, `/v0/asks/${ASK}/action/confirm?project=harbor`],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("runs zm's GitHub sign-in and keeps the poll secret on the server", () =>
    Effect.gen(function* () {
      let approved = false;
      const zm = yield* fakeZm((seen) => {
        if (seen.url === "/v0/login/github/start?project=harbor") {
          return [
            200,
            {
              id: "L1",
              secret: "s3cret",
              user_code: "WDJB-MJHT",
              verification_uri: "https://github.com/login/device",
              expires: "2026-11-05T00:00:00Z",
            },
          ];
        }
        if (seen.url === "/v0/login/github/L1?project=harbor") {
          return approved
            ? [200, { link: { identity: "ic", login: "ivo-login" } }]
            : [200, { pending: true }];
        }
        return [500, {}];
      });
      const owner = makeOwner();

      const started = yield* owner.githubStart("harbor");
      assert.deepStrictEqual(started, {
        _tag: "started",
        login: "L1",
        userCode: "WDJB-MJHT",
        verificationUri: "https://github.com/login/device",
      });
      assert.deepStrictEqual(zm.seen[0]?.body, { purpose: "link" });

      assert.deepStrictEqual(yield* owner.githubWait("L1"), { _tag: "pending" });
      assert.strictEqual(zm.seen[1]?.body.secret, "s3cret");
      approved = true;
      assert.deepStrictEqual(yield* owner.githubWait("L1"), {
        _tag: "linked",
        github: "ivo-login",
      });

      // Collected once: the login is gone from the server too.
      const again = yield* owner.githubWait("L1");
      assert.strictEqual(
        again._tag === "refused" && again.problem.message,
        "That sign-in expired. Try again.",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  // zm holds a login poll up to the wait_ms Z3 sends; Z3 must wait out that hold, not call zm
  // unreachable after its usual 15 s (the "sign in hell" of zm-wbvr).
  it.live("waits out zm's hold on a login poll instead of calling zm unreachable", () =>
    Effect.gen(function* () {
      const zm = yield* fakeZm((seen) => {
        if (seen.url === "/v0/login/github/start?project=harbor") {
          return [
            200,
            {
              id: "L9",
              secret: "s9",
              user_code: "WDJB-MJHT",
              verification_uri: "https://github.com/login/device",
            },
          ];
        }
        if (seen.url === "/v0/login/github/L9?project=harbor") {
          return [200, { pending: true }, 16_000];
        }
        return [500, {}];
      });
      const owner = makeOwner();
      yield* owner.githubStart("harbor");
      assert.deepStrictEqual(yield* owner.githubWait("L9"), { _tag: "pending" });
      assert.strictEqual(zm.seen[1]?.body.wait_ms, 20_000);
      // A daemon that isn't there still fails at once: only a slow answer keeps the sign-in waiting.
      // oxlint-disable-next-line effecttsgo/process-env-in-effect -- zmSocketPath reads $ZM_HOME; fakeZm restores it
      process.env.ZM_HOME = NodePath.join(zm.dir, "gone");
      assert.strictEqual((yield* owner.githubWait("L9"))._tag, "refused");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.live(
    "signs Mezze's key in with GitHub, and one sign-in answers a card that runs something",
    () =>
      Effect.gen(function* () {
        let approved = false;
        let sentKey = "";
        const zm = yield* fakeZm((seen) => {
          if (seen.url === "/v0/receipts/key?project=alpha") {
            return [200, { key_id: "zm:a1ab45d9748defdf" }];
          }
          if (seen.url === "/v0/login/github/start?project=alpha") {
            sentKey = seen.body.key;
            return [
              200,
              {
                id: "L1",
                secret: "s3cret",
                user_code: "WDJB-MJHT",
                verification_uri: "https://github.com/login/device",
                expires: "2999-01-01T00:00:00Z",
                authority: "auth-box",
              },
            ];
          }
          if (seen.url === "/v0/login/github/L1?project=alpha") {
            return approved
              ? [
                  200,
                  {
                    key: {
                      approver: "key-dev-mac-0",
                      fingerprint: keyFingerprint(sentKey),
                      state: "active",
                      receipt_key: "zm:a1ab45d9748defdf",
                      account: "github:1001",
                      login: "octo-person",
                      machine: "dev-mac",
                    },
                  },
                ]
              : [200, { pending: true }];
          }
          if (seen.url === `/v0/asks/${ASK}/answer?project=alpha`) {
            return [
              200,
              { ask: ASK, decision: "a", approver: "key-dev-mac-0", method: "approver" },
            ];
          }
          return err(404, "no route");
        });
        const approver = yield* makeApprover(NodePath.join(zm.dir, "z3home"));
        const owner = makeOwner("dev-mac", approver);

        const started = yield* owner.githubStart("alpha");
        assert.deepStrictEqual(started, {
          _tag: "started",
          login: "L1",
          userCode: "WDJB-MJHT",
          verificationUri: "https://github.com/login/device",
          bindsKey: true,
          authority: "auth-box",
        });
        const start = zm.seen.find((entry: Seen) =>
          entry.url.startsWith("/v0/login/github/start"),
        )!;
        assert.strictEqual(start.body.purpose, "key");
        assert.containsAllKeys(start.body, ["key", "device", "install", "nonce", "time", "proof"]);

        assert.deepStrictEqual(yield* owner.githubWait("L1"), { _tag: "pending" });
        approved = true;
        assert.deepStrictEqual(yield* owner.githubWait("L1"), {
          _tag: "linked",
          github: "octo-person",
          key: {
            approver: "key-dev-mac-0",
            fingerprint: keyFingerprint(start.body.key),
            machine: "dev-mac",
          },
        });

        // The binding is kept: the next answer is one signed request, no pairing, no confirm.
        const before = zm.seen.length;
        const decided = yield* approver.decide({
          id: ASK,
          project: "alpha",
          projectId: "01M67TDT7RA24PC1JXTSW01VEC",
          cardSha256: "a".repeat(64),
          receiptKey: "zm:a1ab45d9748defdf",
          decision: "a",
        });
        assert.strictEqual(decided.approver, "key-dev-mac-0");
        assert.strictEqual(zm.seen.length, before + 1);

        // Four more sign-ins send the same key, so the authority's one-key-per-node rule leaves one.
        for (let i = 0; i < 4; i++) yield* owner.githubStart("alpha");
        const keys = new Set(
          zm.seen
            .filter((entry: Seen) => entry.url.startsWith("/v0/login/github/start"))
            .map((entry: Seen) => entry.body.key),
        );
        assert.strictEqual(keys.size, 1);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("signs in as before at an authority without key sign-in", () =>
    Effect.gen(function* () {
      // The last case: a zm without the receipt key route, so Z3 can't get its key ready at all.
      for (const old of [
        'invalid JSON body: json: unknown field "key"',
        'unknown login purpose "key"',
        "",
      ]) {
        const zm = yield* fakeZm((seen) => {
          if (seen.url === "/v0/receipts/key?project=alpha") {
            return old ? [200, { key_id: "zm:a1" }] : err(404, "no route GET /v0/receipts/key");
          }
          if (seen.url === "/v0/login/github/start?project=alpha") {
            return seen.body.purpose === "key"
              ? err(400, old)
              : [
                  200,
                  {
                    id: "L2",
                    secret: "s",
                    user_code: "AAAA-BBBB",
                    verification_uri: "https://github.com/login/device",
                  },
                ];
          }
          if (seen.url === "/v0/login/github/L2?project=alpha") {
            return [200, { link: { identity: "pat", login: "octo-person" } }];
          }
          return err(404, "no route");
        });
        const approver = yield* makeApprover(NodePath.join(zm.dir, "z3home"));
        const owner = makeOwner("dev-mac", approver);
        const started = yield* owner.githubStart("alpha");
        assert.deepInclude(started, { _tag: "started", login: "L2", bindsKey: false });
        assert.deepStrictEqual(
          zm.seen
            .filter((entry: Seen) => entry.url.startsWith("/v0/login/github/start"))
            .map((entry: Seen) => entry.body.purpose),
          old ? ["key", "link"] : ["link"],
        );
        // The link sign-in finishes as it always did.
        assert.deepStrictEqual(yield* owner.githubWait("L2"), {
          _tag: "linked",
          github: "octo-person",
        });
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live(
    "says when another sign-in on this machine replaced Mezze's, and when this zm is too old",
    () =>
      Effect.gen(function* () {
        let start: readonly [number, unknown] = [
          200,
          {
            id: "L3",
            secret: "s",
            user_code: "AAAA-BBBB",
            verification_uri: "https://github.com/login/device",
            expires: "2999-01-01T00:00:00Z",
          },
        ];
        const zm = yield* fakeZm((seen) => {
          if (seen.url === "/v0/receipts/key?project=alpha") return [200, { key_id: "zm:a1" }];
          if (seen.url === "/v0/login/github/start?project=alpha") return start;
          if (seen.url === "/v0/login/github/L3?project=alpha")
            return err(404, "login L3 not found");
          return err(404, "no route");
        });
        const approver = yield* makeApprover(NodePath.join(zm.dir, "z3home"));
        const owner = makeOwner("dev-mac", approver);
        const replaced = "Another sign-in on this machine replaced this one. Sign in again.";

        yield* owner.githubStart("alpha");
        const polled = yield* owner.githubWait("L3");
        assert.strictEqual(polled._tag === "refused" && polled.problem.message, replaced);

        start = err(409, "another sign-in from this machine replaced this one");
        const lost = yield* owner.githubStart("alpha");
        assert.strictEqual(lost._tag === "refused" && lost.problem.message, replaced);

        start = [
          403,
          {
            error: {
              code: "forbidden",
              message: "update zm on dev-mac",
              data: { reason: "member-too-old" },
            },
          },
        ];
        const old = yield* owner.githubStart("alpha");
        assert.strictEqual(
          old._tag === "refused" && old.problem.message,
          "zm on dev-mac is too old to sign Mezze's key in. Update zm on dev-mac, then sign in again.",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
