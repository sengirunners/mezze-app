/**
 * Hands this server's MCP endpoint to zm, so an agent zm starts for an approved Decision can use
 * Z3's tools (scheduled tasks, for one) with no Z3 thread behind it. zm keeps the registration in
 * memory for a short while; Z3 renews it, and revokes the session it minted on stop.
 */
import type { AuthClientSession, AuthMcpClientAccess, AuthSessionId } from "@t3tools/contracts";
import { zmSocketRequest } from "@t3tools/zm-client/approver";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ServerSettings from "../../serverSettings.ts";

/** Its row in Settings > Connections; startup revokes rows with it that a crash left behind. */
export const SESSION_LABEL = "Z3: zm approved actions";
const SERVER_NAME = "t3-code";
const REGISTRATION_TTL_SECONDS = 15 * 60;
const RENEW_EVERY = Duration.minutes(5);

export interface ZmAppMcpIo {
  /** zm takes this server's registration: it has the route and this server is no zm session's. */
  readonly zmTakesIt: Effect.Effect<boolean>;
  /** The HTTP status zm answered; 0 when it could not be reached. */
  readonly register: (body: {
    readonly name: string;
    readonly url: string;
    readonly bearer: string;
    readonly ttl_s: number;
  }) => Effect.Effect<number>;
  readonly forget: (body: {
    readonly name: string;
    readonly bearer: string;
  }) => Effect.Effect<void>;
  readonly access: Effect.Effect<AuthMcpClientAccess>;
  readonly issue: (access: AuthMcpClientAccess) => Effect.Effect<{
    readonly sessionId: AuthSessionId;
    readonly token: string;
    readonly expiresAt: DateTime.DateTime;
  }>;
  /** Undefined when the sessions could not be read. */
  readonly listSessions: Effect.Effect<ReadonlyArray<AuthClientSession> | undefined>;
  readonly revoke: (sessionId: AuthSessionId) => Effect.Effect<void>;
}

interface Live {
  readonly _tag: "live";
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly access: AuthMcpClientAccess;
  readonly expiresAt: DateTime.DateTime;
}

type State = { readonly _tag: "waiting" } | Live | { readonly _tag: "stopped" };

const isOurs = (session: AuthClientSession) =>
  session.subject === "mcp-client" && session.client.label === SESSION_LABEL;

// As McpSessionRegistry builds a thread's endpoint: zm takes loopback addresses only.
const mcpEndpointFor = (address: NetAddress.SocketAddress): string =>
  !NetAddress.isInetAddress(address)
    ? "http://127.0.0.1/mcp"
    : `http://${
        NetAddress.isUnspecified(address.address)
          ? "127.0.0.1"
          : NetAddress.formatUrlHostString(NetAddress.formatIp(address.address))
      }:${address.port}/mcp`;

/** One renewal: mint once zm takes it, register, and stop for good when zm or the user refuses. */
export const make = Effect.fn("ZmAppMcp.make")(function* (io: ZmAppMcpIo, endpoint: string) {
  const state = yield* Ref.make<State>({ _tag: "waiting" });

  const end = (live: Live) =>
    io
      .forget({ name: SERVER_NAME, bearer: live.token })
      .pipe(Effect.andThen(io.revoke(live.sessionId)));

  const stop = Effect.fn("ZmAppMcp.stop")(function* () {
    const current = yield* Ref.getAndSet(state, { _tag: "stopped" });
    if (current._tag === "live") yield* end(current);
  });

  // Uninterruptible, and never over a stop: a session minted here is always recorded or revoked.
  const mint = Effect.uninterruptible(
    Effect.gen(function* () {
      const access = yield* io.access;
      const issued = yield* io.issue(access);
      const kept = yield* Ref.modify(state, (current): readonly [boolean, State] =>
        current._tag === "stopped" ? [false, current] : [true, { _tag: "live", ...issued, access }],
      );
      if (kept) return issued.token;
      yield* io.revoke(issued.sessionId);
      return undefined;
    }),
  );

  const revokeLeftovers = io.listSessions.pipe(
    Effect.flatMap((sessions) =>
      Effect.forEach((sessions ?? []).filter(isOurs), (session) => io.revoke(session.sessionId), {
        discard: true,
      }),
    ),
  );

  const tick = Effect.fn("ZmAppMcp.tick")(function* () {
    const before = yield* Ref.get(state);
    if (before._tag === "stopped") return;
    let token: string | undefined;
    if (before._tag === "live") {
      const sessions = yield* io.listSessions;
      if (sessions === undefined) return;
      const present = sessions.some((s) => s.sessionId === before.sessionId);
      const expired = DateTime.isGreaterThanOrEqualTo(yield* DateTime.now, before.expiresAt);
      // Revoked in Settings > Connections: honour it until the next start.
      if (!present && !expired) return yield* stop();
      if (present && (yield* io.access) === before.access) {
        token = before.token;
      } else {
        // Expired, or the default runtime mode changed: retire it and mint afresh.
        const retired = yield* Ref.modify(state, (current): readonly [boolean, State] =>
          current === before ? [true, { _tag: "waiting" }] : [false, current],
        );
        if (!retired) return;
        yield* end(before);
      }
    }
    if (token === undefined) {
      if (!(yield* io.zmTakesIt)) return;
      token = yield* mint;
      if (token === undefined) return;
    }
    const status = yield* io.register({
      name: SERVER_NAME,
      url: endpoint,
      bearer: token,
      ttl_s: REGISTRATION_TTL_SECONDS,
    });
    // A refusal (an address zm will not take) never changes.
    if (status >= 400 && status < 500) yield* stop();
  });

  return { tick, stop, revokeLeftovers, state };
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const settings = yield* ServerSettings.ServerSettingsService;
    const httpServer = yield* HttpServer.HttpServer;
    const io: ZmAppMcpIo = {
      // Forgetting a bearer zm never had changes nothing; an older zm answers 404, and a server
      // inside a zm session (an agent's dev server) 403.
      zmTakesIt: zmSocketRequest("DELETE", "/v0/tasks/app-mcp", {
        name: SERVER_NAME,
        bearer: "probe",
      }).pipe(
        Effect.map((answer) => answer.status === 204),
        Effect.orElseSucceed(() => false),
      ),
      register: (body) =>
        zmSocketRequest("PUT", "/v0/tasks/app-mcp", body).pipe(
          Effect.map((answer) => answer.status),
          Effect.orElseSucceed(() => 0),
        ),
      forget: (body) => zmSocketRequest("DELETE", "/v0/tasks/app-mcp", body).pipe(Effect.ignore),
      access: settings.getSettings.pipe(
        Effect.map((s): AuthMcpClientAccess => s.defaultRuntimeMode),
        Effect.orElseSucceed((): AuthMcpClientAccess => "approval-required"),
      ),
      issue: (access) =>
        auth
          .issueMcpClientSession({
            label: SESSION_LABEL,
            access,
            peerLink: false,
            client: { label: SESSION_LABEL, deviceType: "bot" },
          })
          .pipe(Effect.orDie),
      listSessions: auth.listSessions().pipe(Effect.orElseSucceed(() => undefined)),
      revoke: (sessionId) => auth.revokeSession(sessionId).pipe(Effect.ignore),
    };
    const registration = yield* make(io, mcpEndpointFor(httpServer.address));
    yield* Effect.addFinalizer(() => registration.stop());
    yield* forkParked(
      registration.revokeLeftovers.pipe(
        Effect.andThen(
          registration
            .tick()
            .pipe(Effect.ignoreCause({ log: true }), Effect.repeat(Schedule.spaced(RENEW_EVERY))),
        ),
      ),
    );
  }),
);
