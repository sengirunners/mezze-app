import {
  AuthSessionId,
  type AuthClientSession,
  type AuthMcpClientAccess,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ZmAppMcp from "./ZmAppMcp.ts";

const ENDPOINT = "http://127.0.0.1:3773/mcp";
const FAR = DateTime.makeUnsafe("2999-01-01T00:00:00Z");

const session = (id: string, label: string): AuthClientSession => ({
  sessionId: AuthSessionId.make(id),
  subject: "mcp-client",
  scopes: [],
  method: "bearer-access-token",
  client: { label, deviceType: "bot" },
  issuedAt: DateTime.makeUnsafe(0),
  expiresAt: FAR,
  lastConnectedAt: null,
  connected: false,
  current: false,
});

const fake = (options: { takesIt?: boolean; status?: number } = {}) => {
  const calls: Array<string> = [];
  const knobs = {
    access: "approval-required" as AuthMcpClientAccess,
    listFails: false,
    expiresAt: FAR,
    duringIssue: Effect.void as Effect.Effect<void>,
  };
  let sessions: Array<AuthClientSession> = [
    session("left-1", ZmAppMcp.SESSION_LABEL),
    session("someone", "Claude Desktop"),
  ];
  let issued = 0;
  const revoke = (sessionId: AuthSessionId) =>
    Effect.sync(() => {
      sessions = sessions.filter((s) => s.sessionId !== sessionId);
      calls.push(`revoke ${sessionId}`);
    });
  const io: ZmAppMcp.ZmAppMcpIo = {
    zmTakesIt: Effect.sync(() => options.takesIt ?? true),
    register: (body) =>
      Effect.sync(() => {
        calls.push(`register ${body.name} ${body.url} ${body.bearer} ${body.ttl_s}`);
        return options.status ?? 200;
      }),
    forget: (body) => Effect.sync(() => void calls.push(`forget ${body.name} ${body.bearer}`)),
    access: Effect.sync(() => knobs.access),
    issue: (access) =>
      Effect.gen(function* () {
        issued += 1;
        const id = AuthSessionId.make(`ours-${issued}`);
        sessions = [...sessions, session(id, ZmAppMcp.SESSION_LABEL)];
        calls.push(`issue ${access}`);
        yield* knobs.duringIssue;
        return { sessionId: id, token: `tok-${issued}`, expiresAt: knobs.expiresAt };
      }),
    listSessions: Effect.sync(() => (knobs.listFails ? undefined : sessions)),
    revoke,
  };
  return { io, calls, knobs, expire: (id: string) => revoke(AuthSessionId.make(id)) };
};

const reg = (n: number) => `register t3-code ${ENDPOINT} tok-${n} 900`;

it.effect("mints once zm takes it, renews the same bearer, and revokes it on stop", () =>
  Effect.gen(function* () {
    const { io, calls } = fake();
    const registration = yield* ZmAppMcp.make(io, ENDPOINT);
    yield* registration.revokeLeftovers;
    yield* registration.tick();
    yield* registration.tick();
    yield* registration.stop();
    yield* registration.tick();
    expect(calls).toEqual([
      "revoke left-1",
      "issue approval-required",
      reg(1),
      reg(1),
      "forget t3-code tok-1",
      "revoke ours-1",
    ]);
  }),
);

it.effect(
  "mints nothing while zm cannot take it (absent, older, or this is a session's server)",
  () =>
    Effect.gen(function* () {
      const { io, calls } = fake({ takesIt: false });
      const registration = yield* ZmAppMcp.make(io, ENDPOINT);
      yield* registration.tick();
      yield* registration.stop();
      expect(calls).toEqual([]);
    }),
);

it.effect("stops for good when zm refuses the registration or the user revokes the row", () =>
  Effect.gen(function* () {
    const refused = fake({ status: 400 });
    const bad = yield* ZmAppMcp.make(refused.io, ENDPOINT);
    yield* bad.tick();
    yield* bad.tick();
    expect(refused.calls).toEqual([
      "issue approval-required",
      reg(1),
      "forget t3-code tok-1",
      "revoke ours-1",
    ]);

    const revoked = fake();
    const registration = yield* ZmAppMcp.make(revoked.io, ENDPOINT);
    yield* registration.tick();
    yield* revoked.expire("ours-1");
    yield* registration.tick();
    yield* registration.tick();
    expect(revoked.calls.slice(2)).toEqual([
      "revoke ours-1",
      "forget t3-code tok-1",
      "revoke ours-1",
    ]);
  }),
);

it.effect("a failed list skips the tick; expiry or a new runtime mode mints afresh", () =>
  Effect.gen(function* () {
    const { io, calls, knobs, expire } = fake();
    knobs.expiresAt = DateTime.makeUnsafe(0);
    const registration = yield* ZmAppMcp.make(io, ENDPOINT);
    yield* registration.tick();
    knobs.listFails = true;
    yield* registration.tick();
    knobs.listFails = false;
    knobs.expiresAt = FAR;
    yield* expire("ours-1");
    yield* registration.tick();
    knobs.access = "full-access";
    yield* registration.tick();
    expect(calls).toEqual([
      "issue approval-required",
      reg(1),
      "revoke ours-1",
      "forget t3-code tok-1",
      "revoke ours-1",
      "issue approval-required",
      reg(2),
      "forget t3-code tok-2",
      "revoke ours-2",
      "issue full-access",
      reg(3),
    ]);
  }),
);

it.effect("a stop while a session is being minted revokes it and registers nothing", () =>
  Effect.gen(function* () {
    const { io, calls, knobs } = fake();
    const registration = yield* ZmAppMcp.make(io, ENDPOINT);
    knobs.duringIssue = registration.stop();
    yield* registration.tick();
    expect(calls).toEqual(["issue approval-required", "revoke ours-1"]);
  }),
);
