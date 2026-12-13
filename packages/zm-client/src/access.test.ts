import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  accessAuthorities,
  accessRevokeArgs,
  mineAt,
  pairMe,
  ZmAccessRevokeInput,
} from "./access.ts";
import { ZmError } from "./schema.ts";

const decode = Schema.decodeUnknownSync(ZmAccessRevokeInput);

describe("accessRevokeArgs", () => {
  it("never lets an id reach zm as a flag", () => {
    expect(() => decode({ kind: "token", id: "--help" })).toThrow();
    expect(() => decode({ kind: "invite", id: "a\nb" })).toThrow();
    const input = decode({ kind: "approver", id: "Ivo's iPhone" });
    expect(accessRevokeArgs(input)).toEqual(["approver", "rm", "--", "Ivo's iPhone"]);
  });
});

const remotes = [
  { authority: "dev-05", url: "http://zm-dev-05:7433/", project: { id: "P2", slug: "zm" } },
  { authority: "dev-05", url: "http://zm-dev-05:7433/", project: { id: "P1", slug: "harbor" } },
  { authority: "box-2", project: { id: "P3" } },
  { project: { id: "P4", slug: "solo" } },
];

describe("accessAuthorities", () => {
  it("lists each authority once with the projects it decides", () => {
    expect(accessAuthorities(remotes)).toEqual([
      { authority: "box-2", projects: ["P3"] },
      { authority: "dev-05", projects: ["harbor", "zm"] },
    ]);
  });
});

describe("mineAt", () => {
  it("names who is paired at the deciding authority, and nothing it can't vouch for", () => {
    const decided = (states: ReadonlyArray<string>, extra = {}) => ({
      decided_at: "dev-05",
      approvers: states.map((state, i) => ({ name: `phone-${i}`, state })),
      ...extra,
    });
    expect(mineAt(decided(["active", "pending", "active", "unconfirmed"]), "dev-05")).toEqual({
      active: ["phone-0", "phone-2"],
      waiting: ["phone-1", "phone-3"],
    });
    expect(mineAt(decided([]), "dev-05")).toEqual({ active: [], waiting: [] });
    // zm answered about another machine, or for a project it no longer joins: this Mac's own list.
    expect(mineAt(decided(["active"]), "mini")).toBeNull();
    expect(mineAt(decided(["active"], { joined: false }), "dev-05")).toBeNull();
    // An older zm ignores -P and answers this machine's own approvers.
    expect(mineAt([{ name: "ivo-phone", state: "active" }], "dev-05")).toBeNull();
    expect(mineAt(null, "dev-05")).toBeNull();
  });
});

describe("pairMe", () => {
  const fakeZm = () => {
    const calls: Array<ReadonlyArray<string>> = [];
    const json = ((args: ReadonlyArray<string>) => {
      calls.push(args);
      return Effect.succeed(
        args[0] === "remotes"
          ? remotes
          : {
              approver: { name: "ivo-account-phone" },
              code: "K7Q2",
              expires: "2026-11-08T22:00:00Z",
              pair_path: "/v0/approvals/pair?code=K7Q2",
              confirm: true,
            },
      );
    }) as unknown as Parameters<typeof pairMe>[0];
    return { json, calls };
  };

  it.effect("opens the pairing page at the project's authority", () =>
    Effect.gen(function* () {
      const zm = fakeZm();
      assert.deepStrictEqual(yield* pairMe(zm.json, { project: "zm" }), {
        name: "ivo-account-phone",
        code: "K7Q2",
        expires: "2026-11-08T22:00:00Z",
        url: "http://zm-dev-05:7433/v0/approvals/pair?code=K7Q2",
        confirm: true,
      });
      assert.deepStrictEqual(zm.calls.at(-1), ["approver", "pair-me", "-P", "zm", "--json"]);
    }),
  );

  it.effect("reserves nothing when zm doesn't say where the project is decided", () =>
    Effect.gen(function* () {
      const zm = fakeZm();
      const error = yield* Effect.flip(pairMe(zm.json, { project: "P3" }));
      assert.instanceOf(error, ZmError);
      assert.deepStrictEqual(zm.calls, [["remotes", "--json"]]);
    }),
  );
});
