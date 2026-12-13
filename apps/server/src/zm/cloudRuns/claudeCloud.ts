/**
 * The Claude Code cloud adapter: `claude --cloud` creates a claude.ai/code session. Claude Code
 * documents no way for a script to read a session's state or stop it, so this adapter launches
 * and queues follow-up messages (`claude -p --cloud <session>`); the run's result comes back
 * through its pull request (CloudRuns.ts).
 */
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ClaudeEnvironmentList from "./claudeEnvironmentList.ts";
import * as ClaudeLogins from "./claudeLogins.ts";
import { isTrustPrompt } from "./claudeScreen.ts";
import { CloudRunError, type CloudRunAdapter, type Launched } from "./contract.ts";

/** Covers packaging and uploading a checkout when the Claude GitHub app cannot clone the repo. */
const LAUNCH_TIMEOUT = Duration.minutes(10);
/** The session exists once the link prints; the CLI then says where it starts from and exits. */
const AFTER_LINK = Duration.minutes(1);
/** Enough of the newest output to hold a link split across chunks. */
const SCAN_CHARS = 4_096;
const TAIL_CHARS = 1_500;
const SESSION_URL = /https:\/\/claude\.ai\/code\/(session_[A-Za-z0-9]+)(?![A-Za-z0-9])/;
const ESCAPES =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[()][0-9A-Za-z]|[0-9A-Za-z=<>])|[\u0000-\u0009\u000b-\u001f]/g;

/** Claude Code queues the message and exits; a cloud session that cannot take it answers at once. */
const SEND_TIMEOUT = Duration.seconds(60);
/** A follow-up is a steering note; a pasted file is not one, and the cloud session has its own limit. */
const SEND_MESSAGE_CHARS = 20_000;
/** claude's answer is one short JSON line; a child that floods a pipe keeps only its newest output. */
const SEND_OUTPUT_CHARS = 65_536;
const newestText = <E>(bytes: Stream.Stream<Uint8Array, E>) =>
  Stream.decodeText(bytes).pipe(
    Stream.runFold(
      () => "",
      (kept, chunk) => (kept + chunk).slice(-SEND_OUTPUT_CHARS),
    ),
  );

/** What `claude -p --cloud <session> --output-format json` prints (docs: "Send follow-ups from the CLI"). */
const SendAnswer = Schema.fromJsonString(
  Schema.Struct({
    ok: Schema.Boolean,
    error: Schema.optional(Schema.String),
  }),
);
const decodeSendAnswer = Schema.decodeUnknownOption(SendAnswer);

/** `claude --version` prints one short line, such as `2.1.327 (Claude Code)`. */
const VERSION_TIMEOUT = Duration.seconds(10);
const VERSION_CHARS = 80;

const plain = (output: string) => output.replace(ESCAPES, "").trim();
/** What the CLI says after the link, such as which commit the session starts from. */
const noticeAfterLink = (text: string) => {
  const lines = text.split("\n");
  const link = lines.findIndex((line) => SESSION_URL.test(line));
  const notice = lines
    .slice(link + 1)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("Resume with"))
    .join(" ");
  return notice === "" ? null : notice;
};

/**
 * The description must directly follow `--cloud`, or the CLI reads it as a session to attach to;
 * auto is the most permissive mode cloud sessions take. `remote.defaultEnvironmentId` picks the
 * environment for hosted and self-hosted ids alike, read from `--settings` for both.
 */
const launchArgs = (brief: string, environmentId: string | null) => [
  "--cloud",
  brief,
  "--permission-mode",
  "auto",
  ...(environmentId === null
    ? []
    : ["--settings", JSON.stringify({ remote: { defaultEnvironmentId: environmentId } })]),
];

export type ListingTiming = ClaudeEnvironmentList.Timing;

export const make = Effect.fn("zm.cloudRuns.claudeCloud.make")(function* (options?: {
  /** Shorter waits for tests that play a stand-in claude. */
  readonly listing?: ListingTiming | undefined;
}) {
  const terminal = yield* Effect.serviceOption(PtyAdapter.PtyAdapter);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const logins = yield* ClaudeLogins.make();

  const adapter: CloudRunAdapter = {
    product: "Claude cloud",
    result: "pull-request",
    needsEnvironmentId: false,
    launch: Effect.fn("zm.cloudRuns.claudeCloud.launch")(function* (input) {
      // `claude --cloud` refuses to create a session without a terminal.
      if (Option.isNone(terminal)) {
        return yield* new CloudRunError({
          message: "claude --cloud needs a terminal, and this server has none to start one in.",
        });
      }
      const pty = terminal.value;
      const login = yield* logins.resolve(input.login);
      let output = "";
      let seen = false;
      const linked = Deferred.makeUnsafe<void>();
      // Exited, or stopped on a prompt nobody here answers.
      const ended = Deferred.makeUnsafe<void>();
      yield* Effect.acquireRelease(
        pty.spawn({
          shell: login.binary,
          args: launchArgs(input.brief, input.environmentId),
          cwd: input.cwd,
          cols: 400,
          rows: 50,
          env: login.env,
        }),
        (spawned) =>
          Effect.sync(() => {
            try {
              spawned.kill();
            } catch {
              // Already exited.
            }
          }),
      ).pipe(
        Effect.tap((child) =>
          Effect.sync(() => {
            child.onData((chunk) => {
              output += chunk;
              const recent = plain(output.slice(-SCAN_CHARS));
              if (!seen && SESSION_URL.test(recent)) {
                seen = true;
                Deferred.doneUnsafe(linked, Effect.void);
              }
              if (!seen && isTrustPrompt(recent)) Deferred.doneUnsafe(ended, Effect.void);
            });
            child.onExit(() => Deferred.doneUnsafe(ended, Effect.void));
          }),
        ),
        Effect.mapError(
          (error) => new CloudRunError({ message: `Could not start claude: ${error.message}` }),
        ),
      );
      yield* Effect.raceFirst(
        Deferred.await(ended),
        Deferred.await(linked).pipe(Effect.andThen(Effect.sleep(AFTER_LINK))),
      ).pipe(Effect.timeoutOrElse({ duration: LAUNCH_TIMEOUT, orElse: () => Effect.void }));
      const text = plain(output);
      const sessionId = SESSION_URL.exec(text)?.[1];
      if (sessionId === undefined && isTrustPrompt(text)) {
        return yield* new CloudRunError({
          message: `Claude Code has not been told to trust ${input.cwd}, so it stops to ask before it starts there. Run claude in that folder once and accept, then launch again.`,
        });
      }
      if (sessionId === undefined) {
        return yield* new CloudRunError({
          message: `claude --cloud created no session (it may have stopped on a question in its terminal). Its output: ${text.slice(-TAIL_CHARS) || "(no output)"}`,
        });
      }
      return {
        sessionId,
        sessionUrl: `https://claude.ai/code/${sessionId}`,
        notice: noticeAfterLink(text),
      } satisfies Launched;
    }, Effect.scoped),
    logins: logins.list,
    listEnvironments: Effect.fn("zm.cloudRuns.claudeCloud.listEnvironments")(function* (input) {
      if (Option.isNone(terminal)) {
        return yield* new CloudRunError({
          message:
            "Claude Code lists environments in a terminal, and this server has none to start one in.",
        });
      }
      const login = yield* logins.resolve(input.login);
      // Asked only when a listing fails: the version dates the screen quoted with the failure.
      const version = Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* spawner.spawn(
            ChildProcess.make(login.binary, ["--version"], {
              cwd: input.cwd,
              env: login.env,
              extendEnv: false,
              forceKillAfter: "1 second",
            }),
          );
          const [stdout] = yield* Effect.all([newestText(handle.stdout), handle.exitCode], {
            concurrency: "unbounded",
          });
          return plain(stdout).slice(0, VERSION_CHARS) || null;
        }),
      ).pipe(
        Effect.timeoutOption(VERSION_TIMEOUT),
        Effect.map(Option.getOrNull),
        Effect.orElseSucceed(() => null),
      );
      return yield* ClaudeEnvironmentList.list({
        pty: terminal.value,
        binary: login.binary,
        env: login.env,
        cwd: input.cwd,
        timing: options?.listing,
        version,
      });
    }),
    send: Effect.fn("zm.cloudRuns.claudeCloud.send")(function* (input) {
      const characters = [...input.message].length;
      if (characters > SEND_MESSAGE_CHARS) {
        return yield* new CloudRunError({
          message: `A message to a cloud session is at most ${SEND_MESSAGE_CHARS} characters; this one has ${characters}. Shorten it, or say the rest on claude.ai.`,
        });
      }
      const login = yield* logins.resolve(input.login);
      // The message goes in on stdin, so one that starts with a dash is never read as a flag, and
      // no terminal is needed: this is a plain child process. The login's environment has no
      // parent Claude session's variables, which would make the CLI act as that session.
      const run = (cwd: string) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make(
                login.binary,
                ["-p", "--cloud", input.session.sessionId, "--output-format", "json"],
                { cwd, env: login.env, extendEnv: false, forceKillAfter: "1 second" },
              ),
            );
            const [stdout, stderr, ended] = yield* Effect.all(
              [
                newestText(handle.stdout),
                newestText(handle.stderr),
                Effect.gen(function* () {
                  // A claude that exits before reading closes the pipe; its exit code and stderr say why.
                  const written = yield* Effect.exit(
                    Stream.run(Stream.encodeText(Stream.make(input.message)), handle.stdin),
                  );
                  return { written: Exit.isSuccess(written), exitCode: yield* handle.exitCode };
                }),
              ],
              { concurrency: "unbounded" },
            );
            return { stdout, stderr, ...ended };
          }),
        );
      const output = yield* Effect.scoped(
        Effect.gen(function* () {
          // Not the server's folder: under -p, claude applies a folder's hooks and MCP servers unasked.
          const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "z3-claude-cloud-send-" }).pipe(
            Effect.mapError(
              (error) =>
                new CloudRunError({
                  message: `Could not make an empty folder to run claude in: ${error.message}`,
                }),
            ),
          );
          return yield* run(cwd).pipe(
            Effect.mapError((error) =>
              error.reason._tag === "NotFound"
                ? new CloudRunError({
                    message: `Could not find claude (${login.binary}) on this server to send the message.`,
                  })
                : new CloudRunError({ message: `Could not run claude: ${error.message}` }),
            ),
            Effect.timeoutOrElse({
              duration: SEND_TIMEOUT,
              orElse: () =>
                Effect.fail(
                  new CloudRunError({
                    message:
                      "claude did not answer within a minute, so the message may not have gone.",
                  }),
                ),
            }),
          );
        }),
      );
      if (output.exitCode === 0 && !output.written) {
        return yield* new CloudRunError({
          message:
            "claude stopped reading before the whole message reached it, so it may not have gone.",
        });
      }
      const answer = decodeSendAnswer(output.stdout.trim());
      if (Option.isSome(answer)) {
        if (!answer.value.ok) {
          return yield* new CloudRunError({
            message: answer.value.error?.trim() || "Claude Code refused the message.",
          });
        }
        if (output.exitCode === 0) return;
      }
      // Configuration errors print to stderr without JSON, and say what to fix.
      const said = plain(output.stderr) || plain(output.stdout);
      return yield* new CloudRunError({
        message:
          output.exitCode === 0
            ? `claude answered something this cannot read: ${said.slice(-TAIL_CHARS) || "(no output)"}`
            : `claude exited ${output.exitCode}${said === "" ? "." : `: ${said.slice(-TAIL_CHARS)}`}`,
      });
    }),
    account: logins.account,
    pickedEnvironment: logins.picked,
    stopByHand: "Claude Code has no command to stop a cloud session: archive it from its page.",
  };
  return adapter;
});
