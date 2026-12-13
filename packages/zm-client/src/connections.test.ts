import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { it } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";

import {
  orderConnections,
  readConnections,
  toConnection,
  ZmConnectionRawShow,
} from "./connections.ts";
import { ZmError } from "./schema.ts";

// What `zm connection show <id> --json` prints for the fake CI (zm's internal/connections/fakeci).
const fakeCi = {
  connection: { id: "01JCI", name: "Fake CI", project: "harbor" },
  state: "fresh",
  checked_at: "2026-11-05T12:00:00Z",
  fetched_at: "2026-11-05T12:00:00Z",
  summary: {
    schema: "zm.connection.show/1",
    title: "Fake CI",
    as_of: "2026-11-05T12:00:00Z",
    stale_after_s: 60,
    headline: [
      {
        key: "queue",
        label: "Waiting for a runner",
        state: "ok",
        count: 0,
        account: "example-org",
      },
      {
        key: "runners",
        label: "Runners",
        state: "red",
        count: 0,
        detail: "no runner is online",
        account: "example-org",
      },
    ],
    meters: [
      {
        key: "runners",
        label: "Runners busy",
        used: 1,
        total: 2,
        unit: "runners",
        account: "example-org",
      },
    ],
    running: [
      {
        id: "j1",
        title: "check",
        owner: "example-org/harbor",
        started: "2026-11-05T11:58:00Z",
        links: [{ label: "Run", url: "https://github.com/example-org/harbor/actions/runs/1" }],
        account: "example-org",
      },
    ],
  },
};
const decode = Schema.decodeUnknownSync(ZmConnectionRawShow);

describe("toConnection", () => {
  it("draws any provider from the schema: worst headline first, defaults filled", () => {
    const connection = toConnection(decode(fakeCi));
    expect(connection.tone).toBe("red");
    expect(connection.headline.map((row) => row.key)).toEqual(["runners", "queue"]);
    expect(connection.meters[0]).toMatchObject({ used: 1, reserved: 0, total: 2 });
    expect(connection.running[0]?.links).toHaveLength(1);
    expect(connection.accounts).toEqual(["example-org"]);
    expect(connection.asOf).toBe("2026-11-05T12:00:00Z");
    expect(connection.reason).toBeUndefined();
  });

  it("keeps zm's plain words for a stale or unavailable connection", () => {
    const stale = toConnection(
      decode({
        ...fakeCi,
        state: "stale",
        reason: "zm could not refresh it: the provider answered HTTP 502",
      }),
    );
    expect(stale).toMatchObject({
      freshness: "stale",
      reason: expect.stringContaining("HTTP 502"),
    });
    const gone = toConnection(
      decode({
        connection: fakeCi.connection,
        state: "unavailable",
        reason: "its newest numbers are 2 days old",
      }),
    );
    expect(gone).toMatchObject({ freshness: "unavailable", headline: [], meters: [], running: [] });
    expect(gone.asOf).toBeUndefined();
  });

  it("ignores fields from a newer zm", () => {
    expect(() => decode({ ...fakeCi, summary: { ...fakeCi.summary, future: 1 } })).not.toThrow();
  });
});

describe("orderConnections", () => {
  it("puts problems first, then out of date, then fine, by name", () => {
    const base = toConnection(decode(fakeCi));
    const fine = { ...base, id: "a", name: "A fine", tone: "ok" as const };
    const stale = {
      ...base,
      id: "b",
      name: "B stale",
      tone: "ok" as const,
      freshness: "stale" as const,
    };
    const red = { ...base, id: "c", name: "C red" };
    expect(orderConnections([fine, stale, red]).map((c) => c.id)).toEqual(["c", "b", "a"]);
  });
});

describe("readConnections", () => {
  it.effect("shows one connection zm cannot read as unavailable, not the whole surface", () =>
    Effect.gen(function* () {
      const json = ((args: ReadonlyArray<string>) => {
        if (args[1] === "ls") {
          return Effect.succeed({
            connections: [fakeCi.connection, { id: "01JBAD", name: "Broken", project: "harbor" }],
          });
        }
        return args[2] === "01JBAD"
          ? Effect.fail(
              new ZmError({ reason: "command_failed", message: "zm connection exited 1" }),
            )
          : Effect.succeed(decode(fakeCi));
      }) as Parameters<typeof readConnections>[0];
      const out = yield* readConnections(json);
      expect(out.connections.map((c) => [c.name, c.freshness])).toEqual([
        ["Fake CI", "fresh"],
        ["Broken", "unavailable"],
      ]);
    }),
  );
});
