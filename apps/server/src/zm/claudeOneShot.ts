/**
 * One `claude -p` call with no tools in an empty directory, answering in a JSON schema, with a
 * timeout and a minimal child environment. A judge wraps its call in `judged`: no answer is
 * `held`, neither a pass nor a fail, and the caller keeps its safe default.
 */
import { ZmError } from "@t3tools/zm-client/schema";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { mergeClaudeProcessEnvironment } from "../provider/Drivers/ClaudeHome.ts";
import * as KeyGroups from "./keyGroups/KeyGroups.ts";
import {
  minimalChildEnvironment,
  oneShotEnvironment,
  oneShotPoolArgs,
  subscriptionArgs,
  subscriptionEnvironment,
} from "./keyGroups/oneShotEnv.ts";

const Envelope = Schema.Struct({ structured_output: Schema.Unknown });
const isEnvelope = Schema.is(Envelope);
const Output = Schema.Union([
  Envelope,
  Schema.Array(
    Schema.Struct({ type: Schema.String, structured_output: Schema.optionalKey(Schema.Unknown) }),
  ),
]);
const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(Output));
const RunMessage = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  is_error: Schema.optionalKey(Schema.Boolean),
  result: Schema.optionalKey(Schema.String),
});
const decodeOneMessage = Schema.decodeUnknownOption(Schema.fromJsonString(RunMessage));
const decodeMessages = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(RunMessage)));

/** Why a run exited non-zero: `claude -p --output-format json` reports API errors on stdout, not stderr. */
export const exitReason = (stdout: string, stderr: string): string => {
  const text = stdout.trim();
  const messages = Option.getOrElse(decodeMessages(text), () =>
    Option.toArray(decodeOneMessage(text)),
  );
  const result = messages.findLast((message) => message.type === "result");
  const reason = result?.is_error === true ? result.result?.trim() : undefined;
  return (reason || stderr.trim()).slice(0, 300);
};
const isZmError = Schema.is(ZmError);

const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => text + chunk,
    ),
  );

/** How long one call may take before it counts as unanswered. */
const DEFAULT_TIMEOUT: Duration.Input = "2 minutes";

/** What a judge's call came to: the model's answer, or `held` when none came (timeout, exit, bad JSON). */
export type Judged<A> =
  | { readonly _tag: "answer"; readonly value: A }
  | { readonly _tag: "held"; readonly reason: string };

export const judged = <A, R>(
  run: Effect.Effect<A, ZmError, R>,
): Effect.Effect<Judged<A>, never, R> =>
  run.pipe(
    Effect.map((value): Judged<A> => ({ _tag: "answer", value })),
    Effect.catch((error) => Effect.succeed<Judged<A>>({ _tag: "held", reason: error.message })),
  );

export interface ClaudeOneShotInput<A> {
  /** Names the call in its errors, e.g. "Question review (haiku)". */
  readonly label: string;
  readonly model: string;
  readonly jsonSchema: string;
  /** A module-level `Schema.decodeUnknownEffect` of the answer's schema. */
  readonly decode: (structured: unknown) => Effect.Effect<A, Schema.SchemaError>;
  readonly prompt: string;
  /** Defaults to `DEFAULT_TIMEOUT`. */
  readonly timeout?: Duration.Input;
  /** Always the person's subscription login, never the key pool. */
  readonly subscription?: true;
}

export const make = Effect.fn("zm.claudeOneShot.make")(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const baseEnv = minimalChildEnvironment(
    yield* mergeClaudeProcessEnvironment({ homePath: "", enabled: true }, undefined, process.env),
  );
  // Absent where no key-group service is provided; the call then stays on the subscription.
  const keyGroups = yield* Effect.serviceOption(KeyGroups.KeyGroups);

  return <A>(input: ClaudeOneShotInput<A>) => {
    const failure = (message: string) =>
      new ZmError({ reason: "command_failed", message: `${input.label}: ${message}` });
    return Effect.gen(function* () {
      // Decided per call, so flipping the setting or a key's state applies to the next one.
      // A group the person turned on but with no usable key falls back to their subscription.
      const route =
        Option.isSome(keyGroups) && input.subscription !== true
          ? Option.getOrUndefined(
              yield* keyGroups.value.oneShotRoute.pipe(Effect.orElseSucceed(() => Option.none())),
            )
          : undefined;
      const env =
        input.subscription === true
          ? subscriptionEnvironment(baseEnv)
          : oneShotEnvironment(baseEnv, route);
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "z3-claude-one-shot-" });
      const command = ChildProcess.make(
        "claude",
        [
          "-p",
          "--output-format",
          "json",
          "--json-schema",
          input.jsonSchema,
          "--model",
          input.model,
          "--tools",
          "",
          "--settings",
          '{"disableAllHooks":true}',
          "--disable-slash-commands",
          "--strict-mcp-config",
          "--no-session-persistence",
          "--permission-mode",
          "dontAsk",
          ...(input.subscription === true ? subscriptionArgs : oneShotPoolArgs(route)),
        ],
        {
          env,
          cwd,
          stdin: { stream: Stream.encodeText(Stream.make(input.prompt)) },
          forceKillAfter: "1 second",
        },
      );
      const child = yield* spawner.spawn(command).pipe(
        // A machine without claude (a Codex-only one) is told apart from a call that failed.
        Effect.mapError((cause) =>
          cause.reason._tag === "NotFound"
            ? new ZmError({
                reason: "not_installed",
                message: `${input.label}: claude is not installed on this machine (looked for it on the server's PATH).`,
              })
            : cause,
        ),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [collect(child.stdout), collect(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      if (exitCode !== 0) {
        return yield* failure(`claude exited ${exitCode}: ${exitReason(stdout, stderr)}`);
      }
      const output = yield* decodeOutput(stdout);
      const structured = isEnvelope(output)
        ? output.structured_output
        : output.findLast((message) => message.type === "result")?.structured_output;
      return yield* input.decode(structured);
    }).pipe(
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: input.timeout ?? DEFAULT_TIMEOUT,
        orElse: () => Effect.fail(failure("timed out")),
      }),
      Effect.mapError((error) => (isZmError(error) ? error : failure(error.message))),
      Effect.withSpan("zm.claudeOneShot.run", { attributes: { model: input.model } }),
    );
  };
});
