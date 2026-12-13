// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- a fake zm daemon socket, found through $ZM_HOME.
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { contentOf, makeZmAutomationRecords } from "./automationRecords.ts";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

// zm's daemon socket in its own ZM_HOME, answering each request with `answer`.
const withDaemon = <A, E>(
  answer: (seen: Seen) => { readonly status: number; readonly body: unknown },
  run: (seen: ReadonlyArray<Seen>) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "zm-ar-"));
    const seen: Array<Seen> = [];
    const server = NodeHttp.createServer((request, response) => {
      let text = "";
      request.on("data", (chunk) => (text += chunk));
      request.on("end", () => {
        const entry = {
          method: request.method ?? "",
          url: request.url ?? "",
          body: text === "" ? undefined : JSON.parse(text),
        };
        seen.push(entry);
        const reply = answer(entry);
        response.writeHead(reply.status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(reply.body));
      });
    });
    yield* Effect.callback<void>((resume) => {
      server.listen(NodePath.join(home, "zm.sock"), () => resume(Effect.void));
    });
    const previous = process.env.ZM_HOME;
    process.env.ZM_HOME = home;
    try {
      return yield* run(seen);
    } finally {
      server.closeAllConnections();
      server.close();
      if (previous === undefined) delete process.env.ZM_HOME;
      else process.env.ZM_HOME = previous;
    }
  });

// A record as zm's Go encoder writes it: omitempty drops owner, area, deleted and health.
const record = {
  id: "01JAUTO",
  project: "zm",
  kind: "automation",
  name: "Nightly",
  enabled: true,
  home: "mac",
  task_id: "task-1",
  rev: 2,
  created: "2026-11-16T18:00:00Z",
  updated: "2026-11-16T18:01:00Z",
  fields: { on: { schedule: "0 9 * * *" }, "thread-mode": "new_thread" },
  body: "Say hi.",
  // A type and a key a later zm adds come back as they went.
  settings: {
    n: { type: "number", value: 3 },
    lead: { type: "duration", value: "12h", min: "1h" },
  },
};

describe("zm automation records", () => {
  it.live("speaks S3-09's wire shape on every route", () =>
    withDaemon(
      ({ method, url }) => {
        if (url.startsWith("/v0/automation-homes/"))
          return {
            status: 200,
            body: { home: "mac", install: "i-1", store: "zm", path: "/u", claimed: "2026-11-16" },
          };
        if (url.startsWith("/v0/automation-homes"))
          return {
            status: 200,
            body: {
              homes: [
                {
                  home: "mac",
                  install: "i-1",
                  store: "z3",
                  wanted: { install: "i-2", store: "zm", first: "2026-11-16T18:00:00Z" },
                },
              ],
            },
          };
        if (url.endsWith("/history")) return { status: 200, body: { revisions: null } };
        if (url.endsWith("/health")) return { status: 200, body: { received: "now" } };
        if (method === "GET" && url.startsWith("/v0/automations?"))
          return { status: 200, body: { automations: null, holder: "i-1" } };
        return { status: 200, body: record };
      },
      (seen) =>
        Effect.gen(function* () {
          const zm = makeZmAutomationRecords();
          const listed = yield* zm.list({ project: "zm", home: "mac", deleted: true });
          assert.deepStrictEqual(listed, { automations: [], holder: "i-1", truncated: false });
          const created = yield* zm.create({
            project: "zm",
            home: "mac",
            taskId: "task-1",
            install: "i-1",
            name: "Nightly",
            enabled: true,
            owner: null,
            fields: record.fields,
            body: "Say hi.",
          });
          assert.strictEqual(contentOf(created).owner, null);
          assert.deepStrictEqual(contentOf(created).settings, record.settings);
          yield* zm.patch("01JAUTO", {
            rev: 2,
            install: "i-1",
            owner: null,
            fields: { signature: null },
            replaceFields: true,
            settings: { lead: null },
          });
          yield* zm.remove("01JAUTO", "i-1", 3);
          yield* zm.remove("01JAUTO", "i-1");
          assert.deepStrictEqual(yield* zm.history("01JAUTO"), []);
          yield* zm.putHealth("01JAUTO", {
            install: "i-1",
            state: "healthy",
            applied_rev: 3,
            as_of: "2026-11-16T18:02:00Z",
          });
          yield* zm.claimHome({
            project: "zm",
            home: "mac",
            install: "i-1",
            store: "zm",
            path: "/u",
          });
          const homes = yield* zm.homes("zm");
          assert.strictEqual(homes[0]?.wanted?.install, "i-2");

          assert.deepStrictEqual(
            seen.map(({ method, url, body }) => [method, url, body]),
            [
              ["GET", "/v0/automations?project=zm&home=mac&deleted=1", undefined],
              [
                "POST",
                "/v0/automations?project=zm",
                {
                  project: "zm",
                  home: "mac",
                  install: "i-1",
                  name: "Nightly",
                  enabled: true,
                  owner: null,
                  fields: record.fields,
                  body: "Say hi.",
                  task_id: "task-1",
                },
              ],
              [
                "PATCH",
                "/v0/automations/01JAUTO",
                {
                  rev: 2,
                  install: "i-1",
                  owner: null,
                  fields: { signature: null },
                  settings: { lead: null },
                  replace_fields: true,
                },
              ],
              ["DELETE", "/v0/automations/01JAUTO?install=i-1&rev=3", undefined],
              ["DELETE", "/v0/automations/01JAUTO?install=i-1", undefined],
              ["GET", "/v0/automations/01JAUTO/history", undefined],
              [
                "PUT",
                "/v0/automations/01JAUTO/health",
                { install: "i-1", state: "healthy", applied_rev: 3, as_of: "2026-11-16T18:02:00Z" },
              ],
              [
                "PUT",
                "/v0/automation-homes/mac?project=zm",
                { install: "i-1", store: "zm", path: "/u" },
              ],
              ["GET", "/v0/automation-homes?project=zm", undefined],
            ],
          );
        }),
    ),
  );

  it.live("names each refusal: 409 conflict, 404 missing, 403 in zm's words", () => {
    const refusals = [
      { status: 409, body: { error: { message: "automation 01JAUTO changed since" } } },
      { status: 404, body: { error: { code: "not_found", message: "automation not found" } } },
      {
        status: 403,
        body: {
          error: {
            message: "this call comes from inside agent session s-1",
            hint: "start the home's Mezze server outside any agent session",
          },
        },
      },
    ];
    let next = 0;
    return withDaemon(
      () => refusals[next++]!,
      () =>
        Effect.gen(function* () {
          const zm = makeZmAutomationRecords();
          const tags = [];
          for (let i = 0; i < refusals.length; i++) {
            const failure = yield* Effect.flip(zm.remove("01JAUTO", "i-1", 2));
            tags.push([failure._tag, failure.message, "status" in failure ? failure.status : null]);
          }
          assert.deepStrictEqual(tags, [
            ["ZmAutomationConflict", "automation 01JAUTO changed since", null],
            ["ZmAutomationNotFound", "automation not found", null],
            [
              "ZmError",
              "this call comes from inside agent session s-1. start the home's Mezze server outside any agent session",
              403,
            ],
          ]);
        }),
    );
  });

  it.live("keeps a desk job's title and header, and reads an older zm that sends neither", () =>
    withDaemon(
      () => {
        const { fields: _fields, body: _body, settings: _settings, ...envelope } = record;
        return {
          status: 200,
          body: {
            automations: [
              { ...envelope, id: "new", title: "Desk summary", header: true, runs: [], blocks: {} },
              { ...envelope, id: "old", runs: [], blocks: {} },
            ],
          },
        };
      },
      () =>
        Effect.gen(function* () {
          const answer = yield* makeZmAutomationRecords().desk({ project: "zm", desk: "d" });
          assert.deepStrictEqual(
            answer.automations.map((entry) => [entry.id, entry.title, entry.header]),
            [
              ["new", "Desk summary", true],
              ["old", undefined, undefined],
            ],
          );
        }),
    ),
  );
});
