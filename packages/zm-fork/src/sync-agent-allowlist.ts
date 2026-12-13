// oxlint-disable effecttsgo/node-builtin-import -- a tiny repo-file generator; Node built-ins keep it dependency-free.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../..");
const sourcePath = NodePath.join(import.meta.dirname, "..", "agents", "allowed-commands.txt");

export function parseAllowedCommands(text: string): ReadonlyArray<string> {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

interface PlatformAllowlist {
  readonly path: string;
  /** Returns the file's new text, keeping whatever else the file holds. */
  readonly render: (commands: ReadonlyArray<string>, current: string | undefined) => string;
}

// One entry per platform with a repo-level allowlist. Codex's execpolicy rules are
// user-level today, so it gets an entry here once it reads them from the repo.
export const PLATFORM_ALLOWLISTS: ReadonlyArray<PlatformAllowlist> = [
  {
    path: ".claude/settings.json",
    render: (commands, current) => {
      const settings = current === undefined ? {} : JSON.parse(current);
      // The source list owns Bash rules; hand-added rules for other tools stay.
      const otherRules: Array<string> = (settings.permissions?.allow ?? []).filter(
        (rule: string) => !rule.startsWith("Bash("),
      );
      settings.permissions = {
        ...settings.permissions,
        allow: [...commands.map((command) => `Bash(${command}:*)`), ...otherRules],
      };
      return `${JSON.stringify(settings, null, 2)}\n`;
    },
  },
];

const readIfExists = (file: string) =>
  NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8") : undefined;

/** Each platform file whose committed text differs from what the source list renders. */
export function staleAllowlists(): ReadonlyArray<{ readonly path: string; readonly next: string }> {
  const commands = parseAllowedCommands(NodeFS.readFileSync(sourcePath, "utf8"));
  return PLATFORM_ALLOWLISTS.flatMap((platform) => {
    const file = NodePath.join(repoRoot, platform.path);
    const current = readIfExists(file);
    const next = platform.render(commands, current);
    return next === current ? [] : [{ path: platform.path, next }];
  });
}

if (import.meta.main) {
  const stale = staleAllowlists();
  if (process.argv.includes("--check")) {
    for (const { path } of stale) {
      process.stderr.write(
        `${path} is out of date; run node packages/zm-fork/src/sync-agent-allowlist.ts\n`,
      );
    }
    process.exitCode = stale.length > 0 ? 1 : 0;
  } else {
    for (const { path, next } of stale) {
      const file = NodePath.join(repoRoot, path);
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.writeFileSync(file, next);
      process.stdout.write(`wrote ${path}\n`);
    }
  }
}
