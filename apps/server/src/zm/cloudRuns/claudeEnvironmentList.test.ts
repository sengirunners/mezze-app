import { expect, it } from "@effect/vitest";
import type * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as ClaudeEnvironmentList from "./claudeEnvironmentList.ts";

// Nothing here waits on the clock: the stand-in answers each write at once, and only the time
// limit is a real wait, which the test advances.
const LIMIT = Duration.seconds(60);
const ECHO = Duration.seconds(4);
const TIMING = {
  limit: LIMIT,
  echo: ECHO,
  quiet: Duration.zero,
  keystroke: Duration.zero,
} as const;

/**
 * Paints lines the way Claude Code's TUI does: a word at a time at an absolute column, with
 * colours, so the raw bytes are fragments and only the reassembled screen reads.
 */
const paint = (...lines: ReadonlyArray<string>) =>
  lines
    .map((line) => {
      const words = [...line.matchAll(/\S+/g)].map(
        (word) => `\u001b[${word.index + 1}G\u001b[1m${word[0]}\u001b[22m`,
      );
      return `${words.join("")}\r\n`;
    })
    .join("");

/** What Ink writes to replace the last frame of `rows` lines. */
const erase = (rows: number) => `${"\u001b[2K\u001b[1A".repeat(rows)}\u001b[2K\u001b[G`;

const BOOT = `\u001b7\u001b[r\u001b8\u001b[?25h\u001b[?2004h${paint("Claude Code v2.1.326", "", "> Try something", "? for shortcuts")}`;
const LOADING = paint("Select remote environment", "", "Loading environments…");
const FOOTER = "Enter to select · Esc to cancel";

/** The picker's frame: it replaces the loading frame in place. */
const listed = (...frame: ReadonlyArray<string>) => `${erase(3)}${paint(...frame)}`;

/** Two chunks cut inside an escape sequence, as a terminal's reads cut them. */
const splitInsideEscape = (frame: string): ReadonlyArray<string> => {
  const cut = frame.indexOf("\u001b[", frame.length / 2) + 2;
  return [frame.slice(0, cut), frame.slice(cut)];
};

interface StandIn {
  readonly boot: string;
  /** What it paints after the picker is opened with Enter, one chunk after another. */
  readonly afterEnter: ReadonlyArray<string>;
  readonly exitsAfterBoot?: boolean;
  /** Whether typed text shows on screen: an input prompt echoes it, a question ignores it. */
  readonly echoes?: boolean;
  /** How many typed commands are lost before one is taken, as when claude is not ready yet. */
  readonly dropped?: number;
}

const run = (standIn: StandIn, env: NodeJS.ProcessEnv = {}, version = "2.1.327 (Claude Code)") => {
  const writes: Array<string> = [];
  let drops = standIn.dropped ?? 0;
  const spawned: Array<PtyAdapter.PtySpawnInput> = [];
  const pty: PtyAdapter.PtyAdapter["Service"] = {
    spawn: (input) =>
      Effect.sync(() => {
        spawned.push(input);
        const onData = new Set<(data: string) => void>();
        const onExit = new Set<(event: PtyAdapter.PtyExitEvent) => void>();
        const emit = (chunk: string) => {
          for (const listener of onData) listener(chunk);
        };
        return {
          pid: 1,
          write: (data) => {
            writes.push(String(data));
            if (data === "\r") {
              for (const chunk of standIn.afterEnter) emit(chunk);
            } else if (standIn.echoes !== false && String(data).startsWith("/")) {
              if (drops > 0) drops -= 1;
              else emit(paint(`> ${data}`));
            }
          },
          resize: () => {},
          kill: () => {},
          onData: (callback) => {
            onData.add(callback);
            emit(standIn.boot);
            return () => onData.delete(callback);
          },
          onExit: (callback) => {
            onExit.add(callback);
            if (standIn.exitsAfterBoot) {
              for (const listener of onExit) listener({ exitCode: 1, signal: null });
            }
            return () => onExit.delete(callback);
          },
        };
      }),
  };
  const listing = ClaudeEnvironmentList.list({
    pty,
    binary: "claude",
    env,
    cwd: "/work/app",
    timing: TIMING,
    version: Effect.succeed(version),
  });
  return { listing, writes, spawned };
};

it.effect("lists a login's environments by name from the /remote-env screen, then cancels", () => {
  const t = run(
    {
      boot: BOOT,
      afterEnter: [
        LOADING,
        ...splitInsideEscape(
          listed(
            "Select remote environment",
            "",
            "❯ Team pool ✔",
            "  env_01TeamPool9",
            "  Personal sandbox",
            "  env_01Per-sonal.2",
            "  Self hosted",
            "  ccpool_ab12",
            "",
            FOOTER,
          ),
        ),
      ],
    },
    {
      PATH: "/bin",
      ANTHROPIC_API_KEY: "sk-x",
      MCP_TIMEOUT: "9",
      CLAUDE_CONFIG_DIR: "/srv/claude-work",
    },
  );
  return Effect.gen(function* () {
    expect(yield* t.listing).toEqual([
      { name: "Team pool", id: "env_01TeamPool9" },
      { name: "Personal sandbox", id: "env_01Per-sonal.2" },
      { name: "Self hosted", id: "ccpool_ab12" },
    ]);
    // Enter runs the command once and is never sent again; Esc then Ctrl-C twice leave.
    expect(t.writes).toEqual(["/remote-env", "\r", "\u001b", "\u0003", "\u0003"]);
    expect(t.spawned[0]).toMatchObject({ shell: "claude", cwd: "/work/app", cols: 160 });
    // The login keeps its own Claude home; the variables that make claude another account go.
    expect(t.spawned[0]?.env).toEqual({ PATH: "/bin", CLAUDE_CONFIG_DIR: "/srv/claude-work" });
  });
});

// Claude Code retitles its picker between releases (2.1.326, 2.1.327): the title is decoration.
const TITLES = ["Select remote environment", "Remote environment", "Pick where cloud runs go"];

it.effect("a changed picker title alone does not change what is listed", () =>
  Effect.gen(function* () {
    for (const title of TITLES) {
      const t = run({
        boot: BOOT,
        afterEnter: [
          paint(title, "", "Loading environments…"),
          listed(
            title,
            "",
            "────────────────────────────────",
            "❯ Team pool ✔",
            "  env_01TeamPool9",
            "  Personal sandbox",
            "  env_01Personal2",
            "",
            FOOTER,
          ),
        ],
      });
      expect(yield* t.listing).toEqual([
        { name: "Team pool", id: "env_01TeamPool9" },
        { name: "Personal sandbox", id: "env_01Personal2" },
      ]);
      expect(t.writes).toEqual(["/remote-env", "\r", "\u001b", "\u0003", "\u0003"]);
    }
  }),
);

it.effect("reads a picker drawn inside a box", () => {
  const t = run({
    boot: BOOT,
    afterEnter: [
      listed(
        "╭──────────────────╮",
        "│ Remote environment │",
        "│ ❯ Team pool ✔ │",
        "│   env_01TeamPool9 │",
        "╰──────────────────╯",
        FOOTER,
      ),
    ],
  });
  return Effect.gen(function* () {
    expect(yield* t.listing).toEqual([{ name: "Team pool", id: "env_01TeamPool9" }]);
  });
});

it.effect("an empty account reads as empty under any title", () =>
  Effect.gen(function* () {
    for (const title of TITLES) {
      const t = run({
        boot: BOOT,
        afterEnter: [listed(title, "", "No remote environments yet", "", FOOTER)],
      });
      expect(yield* t.listing).toEqual([]);
    }
  }),
);

it.effect("an account with no environments is an empty list", () => {
  const t = run({
    boot: BOOT,
    afterEnter: [
      LOADING,
      listed(
        "Select remote environment",
        "",
        "No remote environments yet",
        "Set up environments at https://claude.ai/code",
        "",
        FOOTER,
      ),
    ],
  });
  return Effect.gen(function* () {
    expect(yield* t.listing).toEqual([]);
  });
});

it.effect("stops at the trust prompt by name and types nothing into it", () => {
  const t = run({
    boot: paint("Do you trust the files in this folder?", "", "❯ 1. Yes, proceed", "  2. No, exit"),
    afterEnter: [],
  });
  return Effect.gen(function* () {
    const error = yield* Effect.flip(t.listing);
    expect(error.message).toContain("trust /work/app");
    expect(error.message).toContain("trust this folder");
    expect(t.writes).toEqual([]);
  });
});

it.effect("never presses Enter at a screen that is not claude's input prompt", () => {
  const t = run({
    boot: paint("Choose the text style that looks best with your terminal", "", "1. Dark mode"),
    afterEnter: [],
    echoes: false,
  });
  return Effect.gen(function* () {
    const listing = yield* Effect.forkChild(Effect.flip(t.listing));
    yield* TestClock.adjust(Duration.times(ECHO, 3));
    const error = yield* Fiber.join(listing);
    expect(error.message).toContain("Choose the text style");
    expect(t.writes.filter((write) => write === "\r")).toEqual([]);
  });
});

it.effect("types the command again when a cold claude dropped it, and presses Enter once", () => {
  const t = run({
    boot: BOOT,
    dropped: 2,
    afterEnter: [
      LOADING,
      listed("Select remote environment", "", "Team pool", "env_01TeamPool9", "", FOOTER),
    ],
  });
  return Effect.gen(function* () {
    const listing = yield* Effect.forkChild(t.listing);
    yield* TestClock.adjust(Duration.times(ECHO, 2));
    expect(yield* Fiber.join(listing)).toEqual([{ name: "Team pool", id: "env_01TeamPool9" }]);
    // Each retry clears the line first, so a late key never doubles the command.
    expect(t.writes.slice(0, 6)).toEqual([
      "/remote-env",
      "\u0015",
      "/remote-env",
      "\u0015",
      "/remote-env",
      "\r",
    ]);
  });
});

it.effect("a picker it cannot read is an error with the screen, never an empty list", () => {
  const t = run({
    boot: BOOT,
    afterEnter: [
      LOADING,
      listed("Select remote environment", "", "Something else entirely", "", FOOTER),
    ],
  });
  return Effect.gen(function* () {
    const error = yield* Effect.flip(t.listing);
    expect(error.message).toContain("not laid out");
    expect(error.message).toContain("Something else entirely");
    expect(error.message).toContain("Claude Code version: 2.1.327 (Claude Code)");
    // Even failing, it never presses Enter again.
    expect(t.writes).toEqual(["/remote-env", "\r"]);
  });
});

it.effect("gives up within its time limit and says what the screen showed", () => {
  const t = run({ boot: BOOT, afterEnter: [LOADING] });
  return Effect.gen(function* () {
    const listing = yield* Effect.forkChild(Effect.flip(t.listing));
    yield* TestClock.adjust(LIMIT);
    const error = yield* Fiber.join(listing);
    expect(error.message).toContain("did not show its environment list");
    expect(error.message).toContain("Loading environments…");
    expect(error.message).toContain("Claude Code version: 2.1.327 (Claude Code)");
  });
});

it.effect("says so when claude exits before the picker", () => {
  const t = run({
    boot: paint("Claude Code needs an update"),
    afterEnter: [],
    exitsAfterBoot: true,
  });
  return Effect.gen(function* () {
    const error = yield* Effect.flip(t.listing);
    expect(error.message).toContain("exited before");
    expect(error.message).toContain("Claude Code needs an update");
  });
});
