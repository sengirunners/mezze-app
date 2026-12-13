// oxlint-disable effecttsgo/node-builtin-import -- Codex homes in a temp folder.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServerSettings from "../../serverSettings.ts";
import * as CodexCloud from "./codexCloud.ts";
import type { CloudRunAdapter } from "./contract.ts";
import { ENVIRONMENTS_URL } from "./codexEnvironmentList.ts";

/** The adapter's listing, which the Codex adapter always has. */
const listOf = (adapter: CloudRunAdapter) => {
  const listEnvironments = adapter.listEnvironments;
  if (listEnvironments === undefined) throw new Error("The Codex adapter lists environments.");
  return listEnvironments;
};

interface Call {
  readonly url: string;
  readonly authorization: string | undefined;
  readonly account: string | undefined;
}

const setup = () => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-codex-cloud-"));
  const ownHome = NodePath.join(home, ".codex");
  const workHome = NodePath.join(home, "codex-work");
  NodeFS.mkdirSync(ownHome);
  NodeFS.mkdirSync(workHome);
  const signIn = (dir: string, token: string, account: string) =>
    NodeFS.writeFileSync(
      NodePath.join(dir, "auth.json"),
      JSON.stringify({
        auth_mode: "chatgpt",
        OPENAI_API_KEY: null,
        tokens: { access_token: token, refresh_token: "never-sent", account_id: account },
      }),
    );
  const calls: Array<Call> = [];
  // Each sign-in sees only its own account's environments.
  const byToken: Record<string, { status: number; body: unknown }> = {
    "own-token": { status: 200, body: [{ id: "env_own", label: "acme/app", is_pinned: true }] },
    "work-token": { status: 200, body: [{ id: "env_work", label: null }] },
    "expired-token": { status: 401, body: { detail: "expired" } },
  };
  const chatgpt = HttpClient.make((request) =>
    Effect.sync(() => {
      const authorization = request.headers.authorization;
      calls.push({
        url: request.url,
        authorization,
        account: request.headers["chatgpt-account-id"],
      });
      const answer = byToken[authorization?.replace("Bearer ", "") ?? ""] ?? {
        status: 401,
        body: {},
      };
      return HttpClientResponse.fromWeb(
        request,
        Response.json(answer.body, { status: answer.status }),
      );
    }),
  );
  const layer = Layer.mergeAll(
    ServerSettings.ServerSettingsService.layerTest({
      providerInstances: {
        "codex-work": { driver: "codex", displayName: "Work", config: { homePath: workHome } },
        "codex-managed": { driver: "codex", config: { setupMode: "managed" } },
        "claude-work": { driver: "claudeAgent", config: {} },
      },
    } as never),
    Layer.succeed(HttpClient.HttpClient, chatgpt),
    Layer.succeed(HostProcess.HomeDirectory, home),
    Layer.succeed(HostProcess.Environment, {}),
  ).pipe(Layer.provideMerge(NodeServices.layer));
  return {
    ownHome,
    workHome,
    signIn,
    calls,
    layer,
    cleanup: Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
  };
};

it.effect("lists each Codex login's environments with that login's own sign-in", () => {
  const t = setup();
  return Effect.gen(function* () {
    t.signIn(t.ownHome, "own-token", "acct-own");
    t.signIn(t.workHome, "work-token", "acct-work");
    const lister = yield* CodexCloud.make();

    expect(yield* lister.logins).toEqual([{ id: "codex-work", label: "Work" }]);
    expect(yield* listOf(lister)({ login: null, cwd: "/" })).toEqual([
      { id: "env_own", name: "acme/app" },
    ]);
    expect(yield* listOf(lister)({ login: "codex-work", cwd: "/" })).toEqual([
      { id: "env_work", name: "env_work" },
    ]);
    expect(t.calls).toEqual([
      { url: ENVIRONMENTS_URL, authorization: "Bearer own-token", account: "acct-own" },
      {
        url: ENVIRONMENTS_URL,
        authorization: "Bearer work-token",
        account: "acct-work",
      },
    ]);
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it.effect("says why a login cannot be listed, never quoting its sign-in", () => {
  const t = setup();
  return Effect.gen(function* () {
    const lister = yield* CodexCloud.make();
    const failure = (login: string | null) =>
      listOf(lister)({ login, cwd: "/" }).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      );

    expect(yield* failure(null)).toContain("not signed in");
    NodeFS.writeFileSync(
      NodePath.join(t.ownHome, "auth.json"),
      JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-secret", tokens: null }),
    );
    expect(yield* failure(null)).toContain("API key");
    t.signIn(t.ownHome, "expired-token", "acct-own");
    const expired = yield* failure(null);
    expect(expired).toContain("refused");
    expect(expired).not.toContain("expired-token");
    NodeFS.writeFileSync(NodePath.join(t.ownHome, "auth.json"), "{ not json sk-secret");
    expect(yield* failure(null)).not.toContain("sk-secret");
    expect(yield* failure("codex-managed")).toContain("No Codex provider");
    expect(yield* failure("claude-work")).toContain("No Codex provider");
    expect(t.calls).toHaveLength(1);
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});
