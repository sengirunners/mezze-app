/**
 * Lists a Claude login's cloud environments by reading its `/remote-env` picker, the only place
 * Claude Code names them. It starts claude in a terminal, opens the picker, reads the screen and
 * leaves with Esc, so nothing is saved. Enter is sent once, to run the command, and never again.
 */
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { CLOUD_SCREEN_MARKER } from "@t3tools/zm-client/automations";

import { isTrustPrompt, readPicker, type OfferedEnvironment } from "./claudeScreen.ts";
import { CloudRunError } from "./contract.ts";
import { TerminalScreen } from "./terminalScreen.ts";

export interface Timing {
  /** The whole listing, from starting claude to leaving it. */
  readonly limit: Duration.Input;
  /** How long the screen must hold still to count as painted. */
  readonly quiet: Duration.Input;
  /** How long typed text may take to show in claude's input before it is typed again. */
  readonly echo: Duration.Input;
  /** Between keystrokes, so the input has taken one before the next arrives. */
  readonly keystroke: Duration.Input;
}

const TIMING: Timing = {
  limit: Duration.seconds(60),
  quiet: Duration.seconds(2),
  echo: Duration.seconds(4),
  keystroke: Duration.millis(250),
};

const COMMAND = "/remote-env";
/** On a cold start claude can drop keys typed before its input is ready, so typing is retried. */
const TYPE_ATTEMPTS = 3;
const CLEAR_LINE = "\u0015";
const COLS = 160;
const ROWS = 50;
const TAIL_LINES = 12;

/** The variables that make a nested claude act as the session around it or as another account. */
const FOREIGN_VARIABLE = /^(?:ANTHROPIC|MCP)_/;

const tail = (screen: TerminalScreen) => {
  const lines = screen.lines().slice(-TAIL_LINES).join("\n");
  return lines === "" ? "(an empty screen)" : lines;
};

export const list = Effect.fn("zm.cloudRuns.claudeEnvironmentList.list")(function* (input: {
  readonly pty: PtyAdapter.PtyAdapter["Service"];
  readonly binary: string;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly timing?: Timing | undefined;
  /** `claude --version`'s answer, or null when it gave none; named in a failure to date the screen. */
  readonly version?: Effect.Effect<string | null> | undefined;
}) {
  const timing = input.timing ?? TIMING;
  const screen = new TerminalScreen(COLS, ROWS);
  // One signal per change; a slow reader only needs to know the screen moved.
  const changed = yield* Queue.sliding<void>(1);
  const exited = yield* Deferred.make<void>();
  const env = Object.fromEntries(
    Object.entries(input.env).filter(([name]) => !FOREIGN_VARIABLE.test(name)),
  );
  const child = yield* Effect.acquireRelease(
    input.pty.spawn({ shell: input.binary, args: [], cwd: input.cwd, cols: COLS, rows: ROWS, env }),
    (spawned) =>
      Effect.sync(() => {
        try {
          spawned.kill();
        } catch {
          // Already exited.
        }
      }),
  ).pipe(
    Effect.mapError(
      (error) => new CloudRunError({ message: `Could not start claude: ${error.message}` }),
    ),
  );
  child.onData((chunk) => {
    screen.write(chunk);
    Queue.offerUnsafe(changed, undefined);
  });
  child.onExit(() => Deferred.doneUnsafe(exited, Effect.void));

  const version = input.version ?? Effect.succeed(null);
  /** Fails with what happened, the Claude Code version and the screen, which wording changes show up in. */
  const stopped = (what: string) =>
    Effect.suspend(() => {
      // The screen as it was when this failed, not as it is after the version has been asked.
      const shown = tail(screen);
      return version.pipe(
        Effect.flatMap((found) =>
          Effect.fail(
            new CloudRunError({
              message: `${what} Claude Code version: ${found ?? "unknown"}. ${CLOUD_SCREEN_MARKER}${shown}`,
            }),
          ),
        ),
      );
    });
  const trusting = () =>
    new CloudRunError({
      message: `Claude Code has not been told to trust ${input.cwd}, so it stops at its "trust this folder" question before it can list environments. Run claude in that folder once and accept, then list again.`,
    });
  const awaitChange = Queue.take(changed).pipe(Effect.timeoutOption(timing.quiet));
  /** Waits for the screen to hold still: a change, then `quiet` with none. */
  const settle = Effect.gen(function* () {
    yield* Queue.take(changed);
    while (Option.isSome(yield* awaitChange)) {
      // Still painting.
    }
  });

  const drive = Effect.gen(function* () {
    // The prompt is up once the screen has been painted and holds still.
    yield* settle;
    if (isTrustPrompt(screen.text())) return yield* trusting();
    // Enter only runs the command if the typed text shows in claude's input. Any other screen (a
    // question, sign-in) ignores typing, and its Enter would answer it. Text that never shows was
    // dropped, so the line is cleared and the command typed again, a few times.
    const echoed = Effect.gen(function* () {
      while (!screen.text().includes(COMMAND)) yield* Queue.take(changed);
    }).pipe(Effect.timeoutOption(timing.echo));
    let shown = false;
    for (let attempt = 0; attempt < TYPE_ATTEMPTS && !shown; attempt += 1) {
      if (attempt > 0) child.write(CLEAR_LINE);
      child.write(COMMAND);
      shown = Option.isSome(yield* echoed);
      if (!shown && isTrustPrompt(screen.text())) return yield* trusting();
    }
    if (!shown) {
      return yield* stopped("Claude Code is not at its input prompt, so it was not asked.");
    }
    yield* Effect.sleep(timing.keystroke);
    child.write("\r");
    // From here on, never Enter: the picker's own Enter would save a choice.
    while (true) {
      yield* settle;
      const picker = readPicker(screen.lines());
      if (picker.kind === "list") return picker.environments;
      if (picker.kind === "empty") return [] as ReadonlyArray<OfferedEnvironment>;
      // A frame without ids may be a loading screen worded differently: it must hold still twice.
      if (picker.kind === "unreadable" && Option.isNone(yield* awaitChange)) {
        return yield* stopped(
          "Claude Code's environment picker is not laid out the way Mezze reads it.",
        );
      }
      if (isTrustPrompt(screen.text())) return yield* trusting();
    }
  });

  const environments = yield* Effect.raceFirst(
    drive,
    Deferred.await(exited).pipe(
      Effect.andThen(stopped("Claude Code exited before it showed its environment picker.")),
    ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: timing.limit,
      orElse: () =>
        stopped(
          `Claude Code did not show its environment list within ${Duration.format(Duration.fromInputUnsafe(timing.limit))}.`,
        ),
    }),
  );
  // Esc cancels the picker and nothing is saved; Ctrl-C twice leaves claude. The list is read by
  // now, so claude having exited already is no failure.
  const press = (keys: string) =>
    Effect.try({ try: () => child.write(keys), catch: () => "exited" as const }).pipe(
      Effect.ignore,
    );
  yield* press("\u001b").pipe(
    Effect.andThen(Effect.sleep(timing.keystroke)),
    Effect.andThen(press("\u0003")),
    Effect.andThen(Effect.sleep(timing.keystroke)),
    Effect.andThen(press("\u0003")),
  );
  return environments;
}, Effect.scoped);
