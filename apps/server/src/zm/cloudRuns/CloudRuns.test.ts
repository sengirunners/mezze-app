// oxlint-disable effecttsgo/node-builtin-import -- a fake gh executable in a temp folder.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { RepositoryIdentity } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as ServerConfig from "../../config.ts";
import { advertisedJsonSchema } from "../../mcp/advertisedJsonSchema.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { ZmRunTargets } from "../automations/runTargets.ts";
import * as CloudRuns from "./CloudRuns.ts";
import { ZmCloudRunsToolkit } from "./mcp.ts";

const fakeGh = (dir: string) => `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(dir)} + "/gh-calls", JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write(fs.existsSync(${JSON.stringify(dir)} + "/prs.json") ? fs.readFileSync(${JSON.stringify(dir)} + "/prs.json", "utf8") : "[]");
`;

const github = Schema.decodeSync(RepositoryIdentity)({
  canonicalKey: "github.com/acme/app",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "git@github.com:acme/app.git" },
  provider: "github",
  owner: "acme",
  name: "app",
});

// A fork checkout: the resolver prefers `upstream` for project identity and reports origin apart.
const fork = Schema.decodeSync(RepositoryIdentity)({
  canonicalKey: "github.com/upstream-org/app",
  locator: {
    source: "git-remote",
    remoteName: "upstream",
    remoteUrl: "git@github.com:upstream-org/app.git",
  },
  provider: "github",
  owner: "upstream-org",
  name: "app",
  origin: {
    canonicalKey: "github.com/acme/app",
    remoteUrl: "git@github.com:acme/app.git",
    displayName: "acme/app",
  },
});

/**
 * A stand-in `claude -p --cloud`: records its argv, stdin and environment, then prints what the
 * test put in `answer.json` (stdout, stderr, exit code).
 */
const fakeClaude = (dir: string) => `#!/usr/bin/env node
const fs = require("node:fs");
const dir = ${JSON.stringify(dir)};
if (process.argv[2] === "auth") {
  // \`claude auth status\`: what the test put in auth.json, else no answer.
  if (!fs.existsSync(dir + "/auth.json")) process.exit(1);
  const auth = JSON.parse(fs.readFileSync(dir + "/auth.json", "utf8"));
  process.stdout.write(auth.stdout ?? "");
  process.exit(auth.exit ?? 0);
}
const answer = JSON.parse(fs.readFileSync(dir + "/answer.json", "utf8"));
const stdin = answer.unread ? null : fs.readFileSync(0, "utf8");
const keep = ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_SESSION_ID"];
fs.appendFileSync(dir + "/sent", JSON.stringify({
  args: process.argv.slice(2),
  stdin,
  cwd: process.cwd(),
  files: fs.readdirSync("."),
  env: Object.fromEntries(keep.map((name) => [name, process.env[name] ?? null])),
}) + "\\n");
process.stdout.write(answer.stdout ?? "");
process.stderr.write(answer.stderr ?? "");
process.exit(answer.exit ?? 0);
`;

/**
 * A stand-in `codex`: records its argv, folder and Codex home, leaves an error.log where it runs
 * (as `codex cloud` does), then prints what the test put in `codex.json` for that subcommand.
 */
const fakeCodex = (dir: string) => `#!/usr/bin/env node
const fs = require("node:fs");
const dir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
fs.appendFileSync(dir + "/codex-calls", JSON.stringify({
  args,
  cwd: process.cwd(),
  files: fs.readdirSync("."),
  env: { CODEX_HOME: process.env.CODEX_HOME ?? null, NO_COLOR: process.env.NO_COLOR ?? null },
}) + "\\n");
fs.appendFileSync("error.log", "[stand-in] " + args.join(" ") + "\\n");
const answer = JSON.parse(fs.readFileSync(dir + "/codex.json", "utf8"))[args[1]] ?? { exit: 2 };
process.stdout.write(answer.stdout ?? "");
process.stderr.write(answer.stderr ?? "");
process.exit(answer.exit ?? 0);
`;

/** What the fake terminal prints for one launch, chunk by chunk, before it exits. */
interface Script {
  readonly chunks: ReadonlyArray<string>;
  readonly exitCode: number;
}

const setup = (options: {
  readonly script: Script;
  readonly githubRepo?: boolean;
  readonly forkCheckout?: boolean;
  /** The work login's binary is the stand-in claude that answers `send`. */
  readonly standIn?: boolean;
}) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-cloud-runs-"));
  // A second Claude login: a provider instance with its own Claude home and binary.
  const workHome = NodePath.join(dir, "claude-work");
  NodeFS.mkdirSync(workHome);
  const gh = NodePath.join(dir, "gh");
  NodeFS.writeFileSync(gh, fakeGh(dir), { mode: 0o755 });
  const claude = NodePath.join(dir, "claude-stand-in");
  NodeFS.writeFileSync(claude, fakeClaude(dir), { mode: 0o755 });
  // A Codex login: a provider instance with its own Codex home and the stand-in codex.
  const codexHome = NodePath.join(dir, "codex-work");
  NodeFS.mkdirSync(codexHome);
  const codex = NodePath.join(dir, "codex-stand-in");
  NodeFS.writeFileSync(codex, fakeCodex(dir), { mode: 0o755 });
  // The server's own login runs `claude` from PATH: the stand-in, never a real sign-in.
  const bin = NodePath.join(dir, "bin");
  NodeFS.mkdirSync(bin);
  NodeFS.writeFileSync(NodePath.join(bin, "claude"), fakeClaude(dir), { mode: 0o755 });
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}${NodePath.delimiter}${savedPath ?? ""}`;
  const spawned: Array<PtyAdapter.PtySpawnInput> = [];
  const comments: Array<{ readonly work: string; readonly body: string }> = [];
  const pty = PtyAdapter.PtyAdapter.of({
    spawn: (input) =>
      Effect.sync(() => {
        spawned.push(input);
        const onData = new Set<(data: string) => void>();
        const onExit = new Set<(event: PtyAdapter.PtyExitEvent) => void>();
        // Plays the script once the launch listens for the exit, its last subscription.
        const play = () => {
          for (const chunk of options.script.chunks) for (const listener of onData) listener(chunk);
          for (const listener of onExit)
            listener({ exitCode: options.script.exitCode, signal: null });
        };
        return {
          pid: 1,
          write: () => {},
          resize: () => {},
          kill: () => {},
          onData: (callback) => (onData.add(callback), () => onData.delete(callback)),
          onExit: (callback) => {
            onExit.add(callback);
            queueMicrotask(play);
            return () => onExit.delete(callback);
          },
        };
      }),
  });
  const layer = Layer.mergeAll(
    Layer.succeed(PtyAdapter.PtyAdapter, pty),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({
      resolve: () =>
        Effect.succeed(
          options.githubRepo === false ? null : options.forkCheckout === true ? fork : github,
        ),
    }),
    Layer.mock(ZmRunTargets)({
      workComment: (input) => Effect.sync(() => comments.push(input)),
    }),
    ServerConfig.layerTest(dir, { prefix: "z3-cloud-runs-test-" }),
    ServerSettings.ServerSettingsService.layerTest({
      providerInstances: {
        "claude-work": {
          driver: "claudeAgent",
          displayName: "Work",
          config: {
            homePath: workHome,
            binaryPath: options.standIn === true ? claude : "/opt/claude-work/claude",
          },
        },
        "codex-work": {
          driver: "codex",
          displayName: "ChatGPT work",
          config: { homePath: codexHome, binaryPath: codex },
        },
        // Signed in per session by the server's broker: no home a plain codex call can use.
        "codex-managed": {
          driver: "codex",
          displayName: "Managed",
          config: { setupMode: "managed" },
        },
      },
    } as never),
    NodeCrypto.layer,
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const prs = (value: unknown) =>
    NodeFS.writeFileSync(NodePath.join(dir, "prs.json"), JSON.stringify(value));
  const ghCalls = () =>
    NodeFS.readFileSync(NodePath.join(dir, "gh-calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Array<string>);
  /** What the stand-in claude prints next. */
  const answer = (value: { stdout?: string; stderr?: string; exit?: number; unread?: boolean }) =>
    NodeFS.writeFileSync(NodePath.join(dir, "answer.json"), JSON.stringify(value));
  const sends = () => {
    const file = NodePath.join(dir, "sent");
    return NodeFS.existsSync(file)
      ? NodeFS.readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as {
                args: Array<string>;
                stdin: string | null;
                cwd: string;
                files: Array<string>;
                env: Record<string, string | null>;
              },
          )
      : [];
  };
  /** What the stand-in claude's \`auth status\` prints next; absent, it does not answer. */
  const signedInAs = (email: string | null, orgId: string | null = null) =>
    NodeFS.writeFileSync(
      NodePath.join(dir, "auth.json"),
      JSON.stringify({
        stdout: JSON.stringify(
          email === null
            ? { loggedIn: false }
            : { loggedIn: true, authMethod: "claude.ai", email, orgId, orgName: null },
        ),
      }),
    );
  const authUnanswered = () => NodeFS.rmSync(NodePath.join(dir, "auth.json"), { force: true });
  /** What the stand-in codex prints next, per subcommand (exec, status, list, diff). */
  const codexAnswers = (
    value: Record<string, { stdout?: string; stderr?: string; exit?: number }>,
  ) => NodeFS.writeFileSync(NodePath.join(dir, "codex.json"), JSON.stringify(value));
  const codexCalls = () => {
    const file = NodePath.join(dir, "codex-calls");
    return NodeFS.existsSync(file)
      ? NodeFS.readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as {
                args: Array<string>;
                cwd: string;
                files: Array<string>;
                env: Record<string, string | null>;
              },
          )
      : [];
  };
  const restorePath = () => {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  };
  const cleanup = Effect.sync(() => {
    restorePath();
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    workHome,
    codexHome,
    gh,
    spawned,
    comments,
    layer,
    prs,
    ghCalls,
    answer,
    signedInAs,
    authUnanswered,
    sends,
    codexAnswers,
    codexCalls,
    cleanup,
  };
};

/** Sets process variables for one test; the returned function puts the old ones back. */
const setProcessEnv = (variables: Readonly<Record<string, string>>) => {
  const saved = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
};

/** The tail of a real launch's output, escapes included. */
const created = (id: string): Script => ({
  chunks: [
    "\u001b7\u001b[r\u001b8\u001b[?25hCreated cloud session: Fix it\r\n",
    `View: https://claude.ai/code/${id}?from=cli&m=0\r\nResume with: claude --teleport ${id}\r\n`,
    "Branch fix-it is not on GitHub, so the cloud session starts from its own commit, which origin/main has (60bf4b9eacc4).\r\n\u001b[?1006l\u001b(B\u000f\u001b]0;\u0007",
  ],
  exitCode: 0,
});

it.live(
  "launches claude --cloud in auto mode and reads the result back from the run's pull request",
  () => {
    const t = setup({ script: created("session_01AbcDef") });
    return Effect.gen(function* () {
      const runs = yield* CloudRuns.make({ gh: t.gh });
      const run = yield* runs.launch({
        cloud: "claude-cloud",
        cwd: t.dir,
        prompt: "Fix the flaky test.",
        threadId: "thread-1",
        bead: "zm-abc.1",
      });
      expect(run).toMatchObject({
        target: "claude-cloud",
        sessionId: "session_01AbcDef",
        sessionUrl: "https://claude.ai/code/session_01AbcDef",
        repo: "acme/app",
        notice:
          "Branch fix-it is not on GitHub, so the cloud session starts from its own commit, which origin/main has (60bf4b9eacc4).",
        recorded: true,
        recordedOnBead: true,
      });
      const [launch] = t.spawned;
      // The description must directly follow --cloud.
      expect(launch?.args?.[0]).toBe("--cloud");
      expect(launch?.args?.[1]).toContain("Fix the flaky test.");
      expect(launch?.args?.[1]).toContain(`${CloudRuns.MARKER}: ${run.runId}`);
      expect(launch?.args?.slice(2)).toEqual(["--permission-mode", "auto"]);
      expect(t.comments).toEqual([
        {
          work: "zm-abc.1",
          body: expect.stringContaining("https://claude.ai/code/session_01AbcDef"),
        },
      ]);

      const before = yield* runs.status(run.runId);
      expect(before).toMatchObject({ state: "running", pullRequest: null });
      expect(before.note).toContain("https://claude.ai/code/session_01AbcDef");

      const pr = (state: string) => [
        // Search also matches a body that only mentions the id; only the marker line counts.
        {
          url: "https://github.com/acme/app/pull/1",
          headRefOid: "aaa",
          state: "OPEN",
          body: `See ${run.runId}`,
        },
        {
          url: "https://github.com/acme/app/pull/2",
          headRefOid: "bbb",
          state,
          // Models restyle the marker line and may send CRLF.
          body: `Fixed the race in the test.\r\n\r\n**${CloudRuns.MARKER}:** \`${run.runId}\``,
        },
      ];
      t.prs(pr("OPEN"));
      expect(yield* runs.status(run.runId)).toMatchObject({
        state: "pr-opened",
        note: null,
        pullRequest: {
          url: "https://github.com/acme/app/pull/2",
          headSha: "bbb",
          state: "OPEN",
          summary: "Fixed the race in the test.",
        },
      });
      t.prs(pr("MERGED"));
      expect((yield* runs.status(run.runId)).state).toBe("done");
      expect(t.ghCalls().at(-1)).toEqual(
        expect.arrayContaining(["--repo", "acme/app", "--search", `${run.runId} in:body`]),
      );
    }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
  },
);

it.live("a launch from a fork records the repo Claude pushes to, not the upstream", () => {
  const t = setup({ script: created("session_01Fork"), forkCheckout: true });
  return Effect.gen(function* () {
    const runs = yield* CloudRuns.make({ gh: t.gh });
    const run = yield* runs.launch({
      cloud: "claude-cloud",
      cwd: t.dir,
      prompt: "Go.",
      threadId: null,
      bead: null,
    });
    expect(run.repo).toBe("acme/app");
    yield* runs.status(run.runId);
    expect(t.ghCalls().at(-1)).toEqual(expect.arrayContaining(["--repo", "acme/app"]));
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it.live("a launch that prints no session link fails with the CLI's own words", () => {
  const t = setup({
    script: {
      chunks: ["\u001b[31mRepository is 142 MB; the upload limit is 100 MB.\u001b[0m\r\n"],
      exitCode: 1,
    },
  });
  return Effect.gen(function* () {
    const runs = yield* CloudRuns.make({ gh: t.gh });
    const error = yield* runs
      .launch({ cloud: "claude-cloud", cwd: t.dir, prompt: "Go.", threadId: null, bead: null })
      .pipe(Effect.flip);
    expect(error.message).toContain("Repository is 142 MB; the upload limit is 100 MB.");
    expect(error.message).not.toContain("\u001b");
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it.live("a launch stopped at Claude Code's trust-this-folder prompt says so", () => {
  const t = setup({
    script: {
      chunks: [
        "Do you trust the files in this folder?\r\n",
        "\u001b[1m❯ 1. No, exit\u001b[0m\r\n  2. Yes, proceed\r\n",
      ],
      exitCode: 0,
    },
  });
  return Effect.gen(function* () {
    const runs = yield* CloudRuns.make({ gh: t.gh });
    const error = yield* runs
      .launch({ cloud: "claude-cloud", cwd: t.dir, prompt: "Go.", threadId: null, bead: null })
      .pipe(Effect.flip);
    expect(error.message).toContain(`has not been told to trust ${t.dir}`);
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it.live(
  "refuses targets without an adapter, checkouts outside GitHub, stopping a Claude run, and an unreadable ledger",
  () => {
    const t = setup({ script: created("session_01Stop") });
    const off = setup({ script: created("session_01Never"), githubRepo: false });
    return Effect.gen(function* () {
      const runs = yield* CloudRuns.make({ gh: t.gh });
      const cursor = yield* runs
        .launch({ cloud: "cursor-cloud", cwd: t.dir, prompt: "Go.", threadId: null, bead: null })
        .pipe(Effect.flip);
      expect(cursor.message).toContain("no adapter");
      // Codex cloud has no default environment, so only a named one with an id can run.
      const codex = yield* runs
        .launch({ cloud: "codex-cloud", cwd: t.dir, prompt: "Go.", threadId: null, bead: null })
        .pipe(Effect.flip);
      expect(codex.message).toContain("Codex cloud has no default environment");
      expect(t.codexCalls()).toEqual([]);
      const potluck = yield* runs
        .launch({ cloud: "potluck", cwd: t.dir, prompt: "Go.", threadId: null, bead: null })
        .pipe(Effect.flip);
      expect(potluck.message).toBe(
        "No cloud target or environment named potluck. Known: claude-cloud, codex-cloud, cursor-cloud.",
      );
      expect(t.spawned).toEqual([]);

      const run = yield* runs.launch({
        cloud: "claude-cloud",
        cwd: t.dir,
        prompt: "Go.",
        threadId: null,
        bead: null,
      });
      const stop = yield* runs.cancel(run.runId).pipe(Effect.flip);
      expect(stop.message).toContain("archive it");
      expect(stop.message).toContain(run.sessionUrl);

      // An unreadable ledger is reported, never replaced by one holding only the new run.
      const ledger = NodePath.join(
        (yield* ServerConfig.ServerConfig).stateDir,
        "zm-cloud-runs.json",
      );
      NodeFS.writeFileSync(ledger, "{not json");
      const unkept = yield* runs.launch({
        cloud: "claude-cloud",
        cwd: t.dir,
        prompt: "Go.",
        threadId: null,
        bead: null,
      });
      expect(unkept.recorded).toBe(false);
      expect(NodeFS.readFileSync(ledger, "utf8")).toBe("{not json");
      expect((yield* runs.status(run.runId).pipe(Effect.flip)).message).toContain(
        "zm-cloud-runs.json",
      );

      const offGithub = yield* CloudRuns.make({ gh: off.gh }).pipe(
        Effect.flatMap((other) =>
          other.launch({
            cloud: "claude-cloud",
            cwd: off.dir,
            prompt: "Go.",
            threadId: null,
            bead: null,
          }),
        ),
        Effect.provide(off.layer),
        Effect.flip,
      );
      expect(offGithub.message).toContain("GitHub");
      expect(off.spawned).toEqual([]);
    }).pipe(Effect.provide(t.layer), Effect.ensuring(Effect.andThen(t.cleanup, off.cleanup)));
  },
);

it.live("lists the newest runs first, capped, and says which it could not read", () => {
  const t = setup({ script: created("session_01List") });
  return Effect.gen(function* () {
    const run = (runId: string, target: string, launchedAt: number) => ({
      runId,
      target,
      sessionId: `session_${runId}`,
      sessionUrl: `https://claude.ai/code/session_${runId}`,
      repo: "acme/app",
      threadId: null,
      bead: null,
      launchedAt,
    });
    const stateDir = (yield* ServerConfig.ServerConfig).stateDir;
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(stateDir, "zm-cloud-runs.json"),
      JSON.stringify([
        run("z3runoldest", "claude-cloud", 1),
        run("z3runmiddle", "claude-cloud", 2),
        // A target whose adapter went away: its state cannot be read.
        run("z3runnewest", "cursor-cloud", 3),
        // From before runs recorded their login, in an environment removed since: never guessed.
        { ...run("z3runlegacy", "codex-cloud", 4), environment: "gone" },
      ]),
    );
    const runs = yield* CloudRuns.make({ gh: t.gh });
    const recent = yield* runs.recent(3);
    // Runs from before cloud environments read as the target's default one.
    expect(recent.map((entry) => [entry.runId, entry.state, entry.environment])).toEqual([
      ["z3runlegacy", "unknown", "gone"],
      ["z3runnewest", "unknown", null],
      ["z3runmiddle", "running", null],
    ]);
    expect(recent[0]?.note).toBe(
      "The cloud environment gone was removed, so this server cannot tell which login started the run.",
    );
    expect(recent[1]?.note).toContain("no adapter");
    expect(t.codexCalls()).toEqual([]);
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it.live("launches into a named environment as its login, and refuses one removed since", () => {
  const t = setup({ script: created("session_01Env") });
  // A server started from a Claude Code session, signed in by token.
  const restoreEnv = setProcessEnv({
    CLAUDE_CODE_SESSION_ID: "parent",
    CLAUDE_CODE_OAUTH_TOKEN: "server-token",
  });
  return Effect.gen(function* () {
    const runs = yield* CloudRuns.make({ gh: t.gh });
    yield* runs.addEnvironment({
      name: "team-pool",
      label: "Team pool",
      adapter: "claude-cloud",
      login: "claude-work",
      environmentId: "env_01AbcDef",
    });
    const run = yield* runs.launch({
      cloud: "team-pool",
      cwd: t.dir,
      prompt: "Go.",
      threadId: null,
      bead: null,
    });
    expect(run).toMatchObject({ target: "claude-cloud", environment: "team-pool" });
    const [launch] = t.spawned;
    expect(launch?.shell).toBe("/opt/claude-work/claude");
    expect(launch?.env?.CLAUDE_CONFIG_DIR).toBe(t.workHome);
    // Its own Claude home signs it in, not the server's token; no parent session leaks in.
    expect(launch?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(launch?.env?.CLAUDE_CODE_SESSION_ID).toBeUndefined();
    expect(launch?.args?.[0]).toBe("--cloud");
    expect(launch?.args?.slice(2)).toEqual([
      "--permission-mode",
      "auto",
      "--settings",
      JSON.stringify({ remote: { defaultEnvironmentId: "env_01AbcDef" } }),
    ]);
    expect((yield* runs.recent(1))[0]?.environment).toBe("team-pool");

    // The server's own login keeps its token.
    yield* runs.launch({
      cloud: "claude-cloud",
      cwd: t.dir,
      prompt: "Go.",
      threadId: null,
      bead: null,
    });
    expect(t.spawned[1]?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe("server-token");
    expect(t.spawned[1]?.env?.CLAUDE_CODE_SESSION_ID).toBeUndefined();

    yield* runs.removeEnvironment("team-pool");
    const refused = yield* runs
      .launch({ cloud: "team-pool", cwd: t.dir, prompt: "Go.", threadId: null, bead: null })
      .pipe(Effect.flip);
    expect(refused.message).toBe(
      "No cloud target or environment named team-pool. Known: claude-cloud, codex-cloud, cursor-cloud.",
    );
    expect(t.spawned).toHaveLength(2);
  }).pipe(
    Effect.provide(t.layer),
    Effect.ensuring(Effect.andThen(Effect.sync(restoreEnv), t.cleanup)),
  );
});

it.live(
  "records the account an environment was added under and refuses a launch under another",
  () => {
    const t = setup({ script: created("session_01Acct"), standIn: true });
    const launch = (runs: CloudRuns.CloudRunsShape, cloud: string) =>
      runs.launch({ cloud, cwd: t.dir, prompt: "Go.", threadId: null, bead: null });
    return Effect.gen(function* () {
      const runs = yield* CloudRuns.make({ gh: t.gh });
      t.signedInAs("a@example.com", "org-1");
      yield* runs.addEnvironment({
        name: "acct-a",
        label: "Account A",
        adapter: "claude-cloud",
        login: "claude-work",
        environmentId: "env_01A",
      });
      // The label is what a person reads; the id compared by is opaque, never the email or a token.
      const { account } = (yield* runs.environments)[0]!;
      expect(account?.label).toBe("a@example.com (organization org-1)");
      expect(account?.id).toMatch(/^[0-9a-f]{24}$/);
      // One added while the CLI said nothing has no account to compare, so it keeps working.
      t.authUnanswered();
      yield* runs.addEnvironment({
        name: "old",
        label: "Old",
        adapter: "claude-cloud",
        login: "claude-work",
        environmentId: null,
      });
      t.signedInAs("a@example.com", "org-1");

      // Same account: launches.
      yield* launch(runs, "acct-a");
      expect(t.spawned).toHaveLength(1);

      // Another account: refused before anything starts, naming both, with both ways out.
      t.signedInAs("b@example.com");
      const refused = yield* launch(runs, "acct-a").pipe(Effect.flip);
      expect(refused.message).toBe(
        "Account A belongs to another Claude account (a@example.com (organization org-1)) than the one Claude Code is signed in to now (b@example.com). Sign Claude Code in to a@example.com (organization org-1), or add an environment for b@example.com under Automations > Cloud environments.",
      );
      expect(t.spawned).toHaveLength(1);
      // The same email in another organization is another account.
      t.signedInAs("a@example.com", "org-2");
      const otherOrg = (yield* launch(runs, "acct-a").pipe(Effect.flip)).message;
      expect(otherOrg).toContain("(organization org-1)) than");
      expect(otherOrg).toContain("now (a@example.com (organization org-2))");
      expect(t.spawned).toHaveLength(1);

      // The list says which match now; the old record says nothing either way.
      t.signedInAs("b@example.com");
      const listed = yield* runs.environmentsChecked;
      expect(listed.find((entry) => entry.name === "acct-a")?.account).toEqual({
        label: "a@example.com (organization org-1)",
        now: "b@example.com",
        matches: false,
      });
      expect(listed.find((entry) => entry.name === "old")).not.toHaveProperty("account");
      expect(JSON.stringify(listed)).not.toContain('"id"');
      yield* launch(runs, "old");
      expect(t.spawned).toHaveLength(2);

      // The CLI naming an organization it did not name before is the same sign-in, not another.
      t.signedInAs("c@example.com");
      yield* runs.addEnvironment({
        name: "personal",
        label: "Personal",
        adapter: "claude-cloud",
        login: "claude-work",
        environmentId: null,
      });
      t.signedInAs("c@example.com", "org-9");
      yield* launch(runs, "personal");
      expect(t.spawned).toHaveLength(3);

      // The CLI not answering is not a mismatch: launch as before, claiming nothing.
      t.authUnanswered();
      yield* launch(runs, "acct-a");
      expect(t.spawned).toHaveLength(4);
      t.signedInAs(null);
      yield* launch(runs, "acct-a");
      expect(t.spawned).toHaveLength(5);
      expect(
        (yield* runs.environmentsChecked).find((entry) => entry.name === "acct-a")?.account,
      ).toEqual({ label: "a@example.com (organization org-1)", now: null, matches: null });
    }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
  },
);

it.live("an environment added while the CLI does not answer records no account", () => {
  const t = setup({ script: created("session_01NoAcct"), standIn: true });
  return Effect.gen(function* () {
    const runs = yield* CloudRuns.make({ gh: t.gh });
    yield* runs.addEnvironment({
      name: "blind",
      label: "Blind",
      adapter: "claude-cloud",
      login: "claude-work",
      environmentId: null,
    });
    t.signedInAs("b@example.com");
    expect((yield* runs.environments)[0]).not.toHaveProperty("account");
    yield* runs.launch({ cloud: "blind", cwd: t.dir, prompt: "Go.", threadId: null, bead: null });
    expect(t.spawned).toHaveLength(1);
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it.live("lists a repo's own newest runs, whatever else the server has run since", () => {
  const t = setup({ script: created("session_01Repo") });
  return Effect.gen(function* () {
    const run = (runId: string, repo: string, launchedAt: number) => ({
      runId,
      target: "claude-cloud",
      sessionId: `session_${runId}`,
      sessionUrl: `https://claude.ai/code/session_${runId}`,
      repo,
      threadId: null,
      bead: null,
      launchedAt,
    });
    const stateDir = (yield* ServerConfig.ServerConfig).stateDir;
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(stateDir, "zm-cloud-runs.json"),
      JSON.stringify([
        run("z3runmine", "acme/app", 1),
        run("z3runother1", "acme/other", 2),
        run("z3runother2", "acme/other", 3),
      ]),
    );
    const runs = yield* CloudRuns.make({ gh: t.gh });
    expect((yield* runs.recent(2)).map((entry) => entry.runId)).toEqual([
      "z3runother2",
      "z3runother1",
    ]);
    // The newest two across repos hold none of mine; its own read still finds it, in any case.
    expect((yield* runs.recent(2, "Acme/App")).map((entry) => entry.runId)).toEqual(["z3runmine"]);
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it.live(
  "sends a follow-up on stdin as the run's login, and reads the CLI's own failure words",
  () => {
    const t = setup({ script: created("session_01Send"), standIn: true });
    // A server started from a Claude Code session, signed in by token.
    const restoreEnv = setProcessEnv({
      CLAUDE_CODE_SESSION_ID: "parent",
      CLAUDE_CODE_OAUTH_TOKEN: "server-token",
    });
    return Effect.gen(function* () {
      const runs = yield* CloudRuns.make({ gh: t.gh });
      yield* runs.addEnvironment({
        name: "team-pool",
        label: "Team pool",
        adapter: "claude-cloud",
        login: "claude-work",
        environmentId: "env_01AbcDef",
      });
      const run = yield* runs.launch({
        cloud: "team-pool",
        cwd: t.dir,
        prompt: "Go.",
        threadId: null,
        bead: null,
      });
      const send = (message: string) =>
        runs.send(run.runId, message).pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );

      // A message that starts with a dash, over two lines, reaches claude whole and as no flag.
      const message = "--ignore the plan\nand use the second approach";
      t.answer({
        stdout: `{"ok":true,"session_id":"session_01Send","url":"https://claude.ai/code/session_01Send?from=cli&m=0"}\n`,
      });
      const sent = yield* runs.send(run.runId, message);
      expect(sent).toMatchObject({ runId: run.runId, sessionUrl: run.sessionUrl });
      expect(sent.note).toContain(`read it on ${run.sessionUrl}`);
      // Never the server's own folder: with -p, claude would apply its hooks and MCP servers unasked.
      expect(t.sends()).toEqual([
        {
          args: ["-p", "--cloud", "session_01Send", "--output-format", "json"],
          stdin: message,
          cwd: expect.stringContaining("z3-claude-cloud-send-"),
          files: [],
          env: {
            CLAUDE_CONFIG_DIR: t.workHome,
            CLAUDE_CODE_OAUTH_TOKEN: null,
            CLAUDE_CODE_SESSION_ID: null,
          },
        },
      ]);

      // An archived or missing session answers ok:false with the CLI's words.
      t.answer({
        stdout: `{"ok":false,"session_id":"session_01Send","error":"Session session_01Send is archived."}\n`,
        exit: 1,
      });
      expect(yield* send("More.")).toBe("Session session_01Send is archived.");
      // A configuration error prints to stderr with no JSON.
      t.answer({ stderr: "\u001b[31mNot logged in. Run /login.\u001b[0m\n", exit: 1 });
      const stderrOnly = yield* send("More.");
      expect(stderrOnly).toBe("claude exited 1: Not logged in. Run /login.");
      // Exiting before it reads a message longer than a pipe holds still reports what claude said.
      t.answer({ stderr: "Not logged in. Run /login.\n", exit: 1, unread: true });
      expect(yield* send("\u{1F600}".repeat(20_000))).toBe(
        "claude exited 1: Not logged in. Run /login.",
      );
      // A success that never read the whole message is not taken as sent. Only a write that
      // overflows the socket reveals it, and Linux's buffer holds the longest message (80 KB).
      t.answer({ stdout: `{"ok":true,"session_id":"session_01Send"}`, unread: true });
      const unread = "\u{1F600}".repeat(20_000);
      if (HostProcess.Platform.defaultValue() === "linux") yield* runs.send(run.runId, unread);
      else expect(yield* send(unread)).toContain("stopped reading before the whole");
      // Success is never taken from output alone.
      t.answer({ stdout: `{"ok":true}`, exit: 2 });
      expect(yield* send("More.")).toContain("claude exited 2");
      t.answer({ stdout: "queued" });
      expect(yield* send("More.")).toContain("answered something this cannot read: queued");

      expect(yield* send("   ")).toBe("There is no message to send.");
      expect(yield* send("x".repeat(20_001))).toContain("at most 20000 characters");
      expect((yield* runs.send("z3runnone", "Hi.").pipe(Effect.flip)).message).toBe(
        "No cloud run z3runnone on this server.",
      );
      expect(t.sends()).toHaveLength(7);
      expect(NodeFS.existsSync(t.sends()[0]!.cwd)).toBe(false);

      // The run recorded its login, so removing its environment still sends as that account.
      yield* runs.removeEnvironment("team-pool");
      t.answer({ stdout: `{"ok":true,"session_id":"session_01Send"}` });
      yield* runs.send(run.runId, "More.");
      expect(t.sends()).toHaveLength(8);
      expect(t.sends().at(-1)?.env.CLAUDE_CONFIG_DIR).toBe(t.workHome);
    }).pipe(
      Effect.provide(t.layer),
      Effect.ensuring(Effect.andThen(Effect.sync(restoreEnv), t.cleanup)),
    );
  },
);

it.live("keeps environments valid: names, adapters, logins and ids; relabels and captures", () => {
  const t = setup({ script: created("session_01Never") });
  return Effect.gen(function* () {
    const runs = yield* CloudRuns.make({ gh: t.gh });
    const add = (overrides: Partial<Parameters<typeof runs.addEnvironment>[0]>) =>
      runs
        .addEnvironment({
          name: "default-cloud",
          label: "",
          adapter: "claude-cloud",
          login: null,
          environmentId: null,
          ...overrides,
        })
        .pipe(
          Effect.flip,
          Effect.map((error) => error.message),
        );
    expect(yield* add({ name: "Has Space" })).toContain("lowercase letters");
    expect(yield* add({ name: "claude-cloud" })).toContain("built-in target");
    expect(yield* add({ adapter: "codex-cloud" })).toContain(
      "Codex cloud has no default environment, so an environment there needs its id.",
    );
    expect(yield* add({ adapter: "cursor-cloud" })).toContain("no adapter");
    expect(yield* add({ adapter: "potluck" })).toContain("no adapter");
    expect(yield* add({ login: "claude-gone" })).toContain("no login claude-gone");
    expect(yield* add({ environmentId: "--settings" })).toContain("environment id");
    expect(yield* add({ environmentId: "../etc" })).toContain("environment id");
    expect(yield* runs.environments).toEqual([]);

    // The login's own default: no id, and the label falls back to the name.
    yield* runs.addEnvironment({
      name: "default-cloud",
      label: "",
      adapter: "claude-cloud",
      login: null,
      environmentId: null,
    });
    expect(yield* add({})).toContain("already");
    yield* runs.relabelEnvironment({ name: "default-cloud", label: "Default" });
    expect(yield* runs.environments).toEqual([
      {
        name: "default-cloud",
        label: "Default",
        adapter: "claude-cloud",
        login: null,
        environmentId: null,
      },
    ]);
    expect(yield* runs.cloudNames).toEqual([
      "claude-cloud",
      "codex-cloud",
      "cursor-cloud",
      "default-cloud",
    ]);
    expect(yield* runs.environmentAdapters).toEqual([
      {
        target: "claude-cloud",
        product: "Claude cloud",
        logins: [{ id: "claude-work", label: "Work" }],
        captures: true,
        discovers: true,
        needsEnvironmentId: false,
      },
      {
        target: "codex-cloud",
        product: "Codex cloud",
        logins: [{ id: "codex-work", label: "ChatGPT work" }],
        captures: false,
        discovers: true,
        needsEnvironmentId: true,
      },
    ]);

    // Capture reads what /remote-env saved in that login's user settings.
    const capture = runs.captureEnvironment({ adapter: "claude-cloud", login: "claude-work" });
    expect((yield* Effect.flip(capture)).message).toContain("/remote-env");
    NodeFS.writeFileSync(
      NodePath.join(t.workHome, "settings.json"),
      JSON.stringify({ model: "opus", remote: { defaultEnvironmentId: "env_01Picked" } }),
    );
    expect(yield* capture).toBe("env_01Picked");
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

/** `codex cloud list --json`'s shape (codex-rs cloud-tasks `run_list_command`). */
const codexList = (
  tasks: ReadonlyArray<{
    id: string;
    status: string;
    environment_id?: string | null;
    environment_label?: string | null;
    summary?: { files_changed: number; lines_added: number; lines_removed: number };
  }>,
) =>
  JSON.stringify(
    {
      tasks: tasks.map((task) => ({
        url: `https://chatgpt.com/codex/tasks/${task.id}`,
        title: "Fix the flaky test",
        updated_at: "2026-11-18T05:00:00Z",
        environment_id: "env_web",
        environment_label: "Web app",
        summary: { files_changed: 0, lines_added: 0, lines_removed: 0 },
        is_review: false,
        attempt_total: 1,
        ...task,
      })),
      cursor: null,
    },
    null,
    2,
  );

it.live(
  "runs a Codex cloud task as its login from a private folder, and reads its state and diff back",
  () => {
    const t = setup({ script: created("session_01Never") });
    // A checkout on a branch, which Codex would otherwise read from the folder it runs in.
    const checkout = NodePath.join(t.dir, "checkout");
    NodeFS.mkdirSync(checkout);
    NodeChildProcess.execFileSync("git", ["init", "-q", "-b", "fix-it"], { cwd: checkout });
    return Effect.gen(function* () {
      const runs = yield* CloudRuns.make({ gh: t.gh });
      yield* runs.addEnvironment({
        name: "web-app",
        label: "Web app",
        adapter: "codex-cloud",
        login: "codex-work",
        environmentId: "env_web",
      });
      t.codexAnswers({ exec: { stdout: "https://chatgpt.com/codex/tasks/task_e_42\n" } });
      const run = yield* runs.launch({
        cloud: "web-app",
        cwd: checkout,
        prompt: "--fix the flaky test",
        threadId: null,
        bead: "zm-abc.2",
      });
      expect(run).toMatchObject({
        target: "codex-cloud",
        environment: "web-app",
        sessionId: "task_e_42",
        sessionUrl: "https://chatgpt.com/codex/tasks/task_e_42",
        repo: "acme/app",
        recorded: true,
        recordedOnBead: true,
      });
      expect(run.notice).toContain("starts from fix-it as GitHub has it");
      const [submit] = t.codexCalls();
      // The brief rides after `--`, the branch is the checkout's, and no pull request is asked for.
      expect(submit?.args.slice(0, 6)).toEqual([
        "cloud",
        "exec",
        "--env=env_web",
        "--branch=fix-it",
        "--",
        expect.stringContaining("--fix the flaky test"),
      ]);
      expect(submit?.args).toHaveLength(6);
      expect(submit?.args[5]).not.toContain(CloudRuns.MARKER);
      // Codex writes an error.log where it runs: a private folder, never the checkout.
      expect(submit?.cwd).toContain("z3-codex-cloud-");
      expect(submit?.files).toEqual([]);
      expect(NodeFS.existsSync(submit!.cwd)).toBe(false);
      expect(NodeFS.readdirSync(checkout)).toEqual([".git"]);
      expect(submit?.env).toEqual({ CODEX_HOME: t.codexHome, NO_COLOR: "1" });

      // State and diff size from the list; no pull request is looked for.
      t.codexAnswers({ list: { stdout: codexList([{ id: "task_e_42", status: "pending" }]) } });
      expect(yield* runs.status(run.runId)).toMatchObject({
        state: "running",
        note: null,
        pullRequest: null,
        diff: { files: 0, added: 0, removed: 0 },
      });
      expect(t.codexCalls().at(-1)?.args).toEqual([
        "cloud",
        "list",
        "--json",
        "--limit",
        "20",
        "--env=env_web",
      ]);
      t.codexAnswers({
        list: {
          stdout: codexList([
            {
              id: "task_e_42",
              status: "ready",
              summary: { files_changed: 2, lines_added: 12, lines_removed: 3 },
            },
          ]),
        },
      });
      expect(yield* runs.status(run.runId)).toMatchObject({
        state: "ready",
        diff: { files: 2, added: 12, removed: 3 },
      });
      expect(NodeFS.existsSync(NodePath.join(t.dir, "gh-calls"))).toBe(false);

      // Older than the list's newest: status, whose leading tag is the state whatever its exit.
      t.codexAnswers({
        list: { stdout: codexList([]) },
        status: { stdout: "[ERROR] Fix the flaky test\nWeb app  •  1m ago\nno diff\n", exit: 1 },
      });
      expect(yield* runs.status(run.runId)).toMatchObject({
        state: "failed",
        diff: { files: 0, added: 0, removed: 0 },
      });
      expect(t.codexCalls().at(-1)?.args).toEqual(["cloud", "status", "task_e_42"]);
      t.codexAnswers({
        list: { stdout: codexList([]) },
        status: { stdout: "[READY] Fix the flaky test\nWeb app  •  1m ago\n+5/-2 • 3 files\n" },
      });
      expect(yield* runs.status(run.runId)).toMatchObject({
        state: "ready",
        diff: { files: 3, added: 5, removed: 2 },
      });
      // Neither answers: the CLI's own words, and the list shows the run as unread.
      const signedOut = {
        stderr:
          "Not signed in. Please run 'codex login' to sign in with ChatGPT, then re-run 'codex cloud'.\n",
        exit: 1,
      };
      t.codexAnswers({ list: signedOut, status: signedOut });
      const [unread] = yield* runs.recent(1);
      expect(unread).toMatchObject({ runId: run.runId, state: "unknown", diff: null });
      expect(unread?.note).toContain("Not signed in. Please run 'codex login'");

      // The diff is read when asked.
      t.codexAnswers({ diff: { stdout: "diff --git a/x b/x\n+fixed\n" } });
      expect(yield* runs.diff(run.runId, 100)).toEqual({
        runId: run.runId,
        sessionUrl: run.sessionUrl,
        diff: "diff --git a/x b/x\n+fixed\n",
      });
      expect(t.codexCalls().at(-1)?.args).toEqual(["cloud", "diff", "task_e_42"]);
      // A longer diff is cut where the caller asks, saying where the whole one is.
      t.codexAnswers({ diff: { stdout: `diff --git a/x b/x\n${"+line\n".repeat(50)}` } });
      const cut = (yield* runs.diff(run.runId, 40)).diff;
      expect(cut.startsWith("diff --git a/x b/x\n+line")).toBe(true);
      expect(cut).toContain(
        "… (cut here; the whole change is on https://chatgpt.com/codex/tasks/task_e_42)",
      );
      expect(cut.length).toBeLessThan(150);
      t.codexAnswers({
        diff: { stderr: "No diff available for task task_e_42; it may still be running.", exit: 1 },
      });
      expect((yield* runs.diff(run.runId, 100).pipe(Effect.flip)).message).toBe(
        "codex cloud diff exited 1: No diff available for task task_e_42; it may still be running.",
      );

      // Codex documents no way to message or stop a task from a script.
      expect((yield* runs.send(run.runId, "More.").pipe(Effect.flip)).message).toContain(
        "Codex cloud has no way to send a message",
      );
      expect((yield* runs.cancel(run.runId).pipe(Effect.flip)).message).toContain(
        "stop it from its page",
      );
      // The run recorded its login and environment id: removing the environment still reads it.
      yield* runs.removeEnvironment("web-app");
      t.codexAnswers({ list: { stdout: codexList([{ id: "task_e_42", status: "ready" }]) } });
      expect((yield* runs.status(run.runId)).state).toBe("ready");
      expect(t.codexCalls().at(-1)?.env.CODEX_HOME).toBe(t.codexHome);
    }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
  },
);

it.live("a Codex cloud launch that fails says why, and a managed login is not offered", () => {
  const t = setup({ script: created("session_01Never") });
  return Effect.gen(function* () {
    const runs = yield* CloudRuns.make({ gh: t.gh });
    yield* runs.addEnvironment({
      name: "web-app",
      label: "Web app",
      adapter: "codex-cloud",
      login: "codex-work",
      environmentId: "env_web",
    });
    t.codexAnswers({
      exec: {
        stderr:
          "Error: environment 'env_web' not found; run `codex cloud` to list available environments\n",
        exit: 1,
      },
    });
    const launch = runs.launch({
      cloud: "web-app",
      cwd: t.dir,
      prompt: "Go.",
      threadId: null,
      bead: null,
    });
    expect((yield* Effect.flip(launch)).message).toBe(
      "codex cloud exec exited 1: Error: environment 'env_web' not found; run `codex cloud` to list available environments",
    );
    // Not a checkout on a branch: no --branch, and the notice says where it starts.
    expect(t.codexCalls()[0]?.args.slice(0, 4)).toEqual(["cloud", "exec", "--env=env_web", "--"]);
    t.codexAnswers({ exec: { stdout: "Submitted.\n" } });
    expect((yield* Effect.flip(launch)).message).toContain("printed no task link: Submitted.");
    expect(yield* runs.recent(10)).toEqual([]);

    // A managed Codex login is not offered: its sign-in lives in no home a plain call reads.
    expect(
      (yield* runs.environmentAdapters).find((adapter) => adapter.target === "codex-cloud")?.logins,
    ).toEqual([{ id: "codex-work", label: "ChatGPT work" }]);
  }).pipe(Effect.provide(t.layer), Effect.ensuring(t.cleanup));
});

it("a brief never starts with a dash, so the CLI never reads it as a flag", () => {
  const brief = CloudRuns.briefFor("--fix the flaky test", "z3runabc");
  expect(CloudRuns.briefFor("--fix it", "z3runabc", "diff").startsWith("-")).toBe(false);
  expect(brief.startsWith("-")).toBe(false);
  expect(brief).toContain("--fix the flaky test");
  expect(CloudRuns.briefFor("Fix it.", "z3runabc").startsWith("Fix it.")).toBe(true);
});

it("every cloud run tool advertises an object input schema, without which the MCP server fails", () => {
  for (const tool of Object.values(ZmCloudRunsToolkit.tools)) {
    expect(advertisedJsonSchema(tool).type, tool.name).toBe("object");
  }
});
