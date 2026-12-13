// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a git-only CLI run by zm-ci.
// Scans the tree the publish ships (publish-paths.ts: tracked files, less the dropped and private-only
// paths, replacements swapped in) for what a public repository must not carry: personal mail
// addresses, home directories, tailnet and account-bound worker names, secrets in a documented
// format, and the names in packages/zm-fork/private-names.txt. The generic rules are public; the
// names file exists only in private main (PRIVATE_ONLY there), so a tree without it checks the
// generic rules alone. These are syntax and exact-name checks, never a judgement of meaning.
// By default it reads only what the fork added to upstream (--base <upstream ref>, merge-base diff
// like seam-drift): upstream's own lines are already public at upstream, and its fixtures and
// licence data hold names and test credentials that are not ours. --all reads every published file.
//   node packages/zm-fork/src/public-scan.ts [--base <ref>]   the fork's added lines; fails on a hit no allow line covers
//   node packages/zm-fork/src/public-scan.ts --all            every published file (counts, and a final-tree check)
//   node packages/zm-fork/src/public-scan.ts --require-names  also fail when the names file is missing (zm-ci)
//   node packages/zm-fork/src/public-scan.ts --dir <d> [--names <file>]   every file in a directory (a materialised tree)
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { PRIVATE_ONLY, publishedFiles } from "./publish-paths.ts";

export const ALLOW_FILE = "packages/zm-fork/public-scan-allow.txt";
export const NAMES_FILE = "packages/zm-fork/private-names.txt";

/** Third-party code vendored read-only: left out of whole-tree scans (its fixtures are not ours); a fork edit in it is still read. */
const NOT_SCANNED = [".repos/"];
/** The scanner's own files name what they look for. */
const EXEMPT = new Set([
  ALLOW_FILE,
  "packages/zm-fork/src/public-scan.ts",
  "packages/zm-fork/src/public-scan.test.ts",
]);

const isVendored = (file: string) => NOT_SCANNED.some((prefix) => file.startsWith(prefix));

export interface Rule {
  readonly id: string;
  readonly re: RegExp;
  /** True for a match that is a fixture or placeholder, not a finding. */
  readonly skip?: (match: RegExpExecArray) => boolean;
}

// Names fixtures use for a home directory.
const FIXTURE_HOMES = new Set(
  "a ana alice bob me u x you user users runner zm hometest testdata ubuntu shared test tmp name example foo bar project workspace myuser username ada dev owner acme z3-home public default".split(
    " ",
  ),
);

const PERSONAL_EMAIL =
  /\b([a-z0-9._%+-]+)@(gmail|googlemail|icloud|me|mac|yahoo|ymail|outlook|hotmail|live|msn|aol|proton|protonmail|pm|fastmail|hey|duck|gmx|zoho)\.[a-z]{2,3}(?:\.[a-z]{2})?\b/gi;

// A credential in a format its issuer documents: high precision, no entropy guessing.
const SECRET = new RegExp(
  [
    String.raw`\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})`,
    String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
    String.raw`\bxox[abeprs]-[A-Za-z0-9-]{10,}`,
    String.raw`hooks\.slack\.com/services/T[A-Z0-9]+/B[A-Z0-9]+/[A-Za-z0-9]+`,
    String.raw`\bglpat-[A-Za-z0-9_-]{20,}`,
    String.raw`-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----`,
    String.raw`\bAIza[0-9A-Za-z_-]{35}`,
    String.raw`\b[rs]k_live_[0-9A-Za-z]{20,}`,
    String.raw`\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}`,
    String.raw`\bnpm_[A-Za-z0-9]{36}\b`,
    String.raw`\bsbp_[0-9a-f]{40}\b|\bsb_secret_[A-Za-z0-9_-]{20,}`,
    String.raw`\bwhsec_[A-Za-z0-9+/=]{20,}`,
    String.raw`\btskey-[a-z]+-[A-Za-z0-9-]{10,}`,
    String.raw`\bAGE-SECRET-KEY-1[0-9A-Z]{50,}`,
    String.raw`\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`,
    String.raw`\b[a-z][a-z0-9+.-]*://[^/\s:@'"$]+:[^/\s@'"$]{3,}@[A-Za-z0-9]`,
  ].join("|"),
  "g",
);

export const GENERIC_RULES: ReadonlyArray<Rule> = [
  {
    id: "personal-email",
    re: PERSONAL_EMAIL,
    skip: (m) =>
      ["mailer-daemon", "postmaster", "noreply", "no-reply"].includes(m[1]!.toLowerCase()),
  },
  {
    id: "home-path",
    re: /(?<![A-Za-z0-9_.~-])(?:(?:\/|\\\/)(?:Users|home)(?:\/|\\\/)|[A-Za-z]:[\\/]+Users[\\/]+)([A-Za-z0-9._-]+)/g,
    skip: (m) =>
      FIXTURE_HOMES.has(m[1]!.toLowerCase()) || m[1]!.startsWith("$") || m[1]!.startsWith("."),
  },
  // A tailnet's name: tail + hex, or a word pair. Fixtures use tail, tailnet, tail1234 and example.
  {
    id: "tailnet-name",
    re: /\b(?:[a-z0-9-]+\.)?([a-z0-9-]+)\.ts\.net\b/gi,
    skip: (m) => /^(?:tail(?:net|[0-9a-f]{0,4})|example|test|your-tailnet)$/i.test(m[1]!),
  },
  // A tailnet address; fixtures count up from 100.x.0.1.
  {
    id: "tailnet-ip",
    re: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(\d{1,3})\.\d{1,3}\b/g,
    skip: (m) => m[1] === "0",
  },
  // <worker>.<account>.workers.dev names a Cloudflare account; fixtures use example or test.
  {
    id: "workers-dev-account",
    re: /\b[a-z0-9-]+\.([a-z0-9-]+)\.workers\.dev\b/g,
    skip: (m) => m[1] === "example" || m[1] === "test",
  },
  { id: "secret", re: SECRET },
];

/**
 * The names file: one case-insensitive pattern per line, and `allow <path, glob or dir/**>  # why` lines
 * for a file that may name them for now. Allow lines live here, not in the public allow file, so the
 * public tree does not list which of its files once carried a name.
 */
export function parseNames(text: string): {
  rules: ReadonlyArray<Rule>;
  allow: ReadonlyArray<Allow>;
} {
  const patterns: string[] = [];
  const allow: Allow[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("allow ")) {
      allow.push(parseAllowLine(NAMES_FILE, line.slice("allow ".length), "private-name"));
    } else {
      patterns.push(line);
    }
  }
  return {
    rules:
      patterns.length === 0
        ? []
        : [{ id: "private-name", re: new RegExp(patterns.map((p) => `(?:${p})`).join("|"), "gi") }],
    allow,
  };
}

export interface Allow {
  readonly glob: string;
  readonly rule: string;
  readonly why: string;
  used: boolean;
}

function parseAllowLine(where: string, line: string, rule?: string): Allow {
  const hash = line.indexOf("#");
  const fields = (hash < 0 ? line : line.slice(0, hash)).trim().split(/\s+/);
  const why = hash < 0 ? "" : line.slice(hash + 1).trim();
  if (fields.length !== (rule === undefined ? 2 : 1) || why === "") {
    throw new Error(
      `${where}: want "${rule === undefined ? "<path or glob> <rule>" : "allow <path or glob>"}  # reason", got "${line}"`,
    );
  }
  return { glob: fields[0]!, rule: rule ?? fields[1]!, why, used: false };
}

/** `<path, glob or dir/**> <rule or *>  # why`. A line that is not that is an error, never skipped. */
export function parseAllow(text: string): ReadonlyArray<Allow> {
  return text
    .split("\n")
    .map((raw) => raw.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => parseAllowLine(ALLOW_FILE, line));
}

const globToRegExp = (glob: string) =>
  new RegExp(
    `^${glob
      .split("*")
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^/]*")}$`,
  );

function allowMatches(allow: Allow, file: string, rule: string): boolean {
  if (allow.rule !== rule && allow.rule !== "*") return false;
  return allow.glob.endsWith("/**")
    ? file.startsWith(allow.glob.slice(0, -2))
    : globToRegExp(allow.glob).test(file);
}

export interface Hit {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly match: string;
}

/** A secret shows only its first characters, so a CI log does not spread it. */
export const describeHit = (hit: Hit) =>
  `${hit.file}:${hit.line}: ${hit.rule} "${hit.rule === "secret" && hit.match.length > 8 ? `${hit.match.slice(0, 8)}...` : hit.match}"`;

export interface Line {
  readonly number: number;
  readonly text: string;
}

/** The hits in one file's path and lines that no allow line covers; marks the allow lines it used. */
export function scanFile(
  file: string,
  lines: ReadonlyArray<Line>,
  rules: ReadonlyArray<Rule>,
  allow: ReadonlyArray<Allow>,
): ReadonlyArray<Hit> {
  // The scanner's own files name what they look for, so only the names check reads them.
  const active = EXEMPT.has(file) ? rules.filter((rule) => rule.id === "private-name") : rules;
  const hits: Hit[] = [];
  const check = (rule: Rule, text: string, line: number) => {
    rule.re.lastIndex = 0;
    for (let m = rule.re.exec(text); m !== null; m = rule.re.exec(text)) {
      if (m[0] === "") rule.re.lastIndex += 1;
      if (rule.skip?.(m)) continue;
      const covering = allow.filter((a) => allowMatches(a, file, rule.id));
      for (const a of covering) a.used = true;
      if (covering.length === 0) hits.push({ file, line, rule: rule.id, match: m[0] });
    }
  };
  for (const rule of active) {
    if (rule.id === "private-name") check(rule, file, 0);
    for (const line of lines) check(rule, line.text, line.number);
  }
  return hits;
}

const isBinary = (buffer: Buffer) => buffer.subarray(0, 8000).includes(0);

export interface ScanInput {
  readonly path: string;
  /** The lines to read; none for a binary file, whose path is still checked. */
  readonly read: () => ReadonlyArray<Line>;
}

export function scanTree(
  inputs: ReadonlyArray<ScanInput>,
  rules: ReadonlyArray<Rule>,
  allow: ReadonlyArray<Allow>,
) {
  const hits = inputs.flatMap((input) => scanFile(input.path, input.read(), rules, allow));
  const ran = new Set(rules.map((rule) => rule.id));
  return { hits, unusedAllow: allow.filter((a) => !a.used && (a.rule === "*" || ran.has(a.rule))) };
}

const numbered = (text: string): ReadonlyArray<Line> =>
  text.split("\n").map((line, index) => ({ number: index + 1, text: line }));

/** A file's lines; a symlink's target text; nothing for a binary file or a submodule's directory. */
function readTracked(file: string): ReadonlyArray<Line> {
  const stat = NodeFS.lstatSync(file);
  if (stat.isSymbolicLink()) return numbered(NodeFS.readlinkSync(file));
  if (!stat.isFile()) return [];
  const buffer = NodeFS.readFileSync(file);
  return isBinary(buffer) ? [] : numbered(buffer.toString("utf8"));
}

const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });

/**
 * The lines one file's `git diff -U0` adds, numbered. It follows each hunk's own line counts, so a
 * header-looking line inside a hunk (an added `++ x` shows as `+++ x`) is never read as a file header.
 */
export function hunkLines(diff: string): ReadonlyArray<Line> {
  const out: Line[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  let next = 0;
  for (const raw of diff.split("\n")) {
    if (oldLeft === 0 && newLeft === 0) {
      const header = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
      if (header) {
        oldLeft = Number(header[1] ?? 1);
        next = Number(header[2]);
        newLeft = Number(header[3] ?? 1);
      }
    } else if (raw.startsWith("+")) {
      out.push({ number: next, text: raw.slice(1) });
      next += 1;
      newLeft -= 1;
    } else if (raw.startsWith("-")) {
      oldLeft -= 1;
    } else if (!raw.startsWith("\\")) {
      // A context line, which -U0 never prints; count it against both sides rather than hang.
      oldLeft = Math.max(0, oldLeft - 1);
      newLeft = Math.max(0, newLeft - 1);
      next += 1;
    }
  }
  return out;
}

function tracked(root: string): ReadonlyArray<string> {
  return NodeChildProcess.execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => file !== "");
}

function walk(root: string, dir = ""): ReadonlyArray<string> {
  return NodeFS.readdirSync(NodePath.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === ".git" ? [] : walk(root, rel);
    return entry.isFile() || entry.isSymbolicLink() ? [rel] : [];
  });
}

function main(argv: ReadonlyArray<string>) {
  const flag = (name: string) => {
    const at = argv.indexOf(name);
    return at < 0 ? undefined : argv[at + 1];
  };
  const dir = flag("--dir");
  const root = NodePath.resolve(dir ?? ".");
  const repoRoot = NodePath.resolve(import.meta.dirname, "../../..");
  const namesPath = NodePath.resolve(flag("--names") ?? NodePath.join(repoRoot, NAMES_FILE));
  const allowPath = NodePath.join(dir ? root : repoRoot, ALLOW_FILE);

  const { rules: names, allow: nameAllow } = NodeFS.existsSync(namesPath)
    ? parseNames(NodeFS.readFileSync(namesPath, "utf8"))
    : { rules: [], allow: [] };
  if (!PRIVATE_ONLY.some((entry) => entry.path === NAMES_FILE)) {
    console.error(
      `public-scan: ${NAMES_FILE} is not in PRIVATE_ONLY (publish-paths.ts); the list of names would ship.`,
    );
    process.exit(1);
  }
  if (names.length === 0 && argv.includes("--require-names")) {
    console.error(`public-scan: ${NAMES_FILE} is missing or empty; private main must carry it.`);
    process.exit(1);
  }
  const allow = [
    ...(NodeFS.existsSync(allowPath) ? parseAllow(NodeFS.readFileSync(allowPath, "utf8")) : []),
    ...nameAllow,
  ];

  let inputs: ReadonlyArray<ScanInput>;
  let scope: string;
  if (dir) {
    inputs = walk(root).map((path) => ({
      path,
      read: () => readTracked(NodePath.join(root, path)),
    }));
    scope = "every file";
  } else {
    const published = publishedFiles(tracked(repoRoot));
    if (argv.includes("--all")) {
      inputs = published
        .filter(({ path }) => !isVendored(path))
        .map(({ path, source }) => ({
          path,
          read: () => readTracked(NodePath.join(repoRoot, source)),
        }));
      scope = "every published file";
    } else {
      const base = flag("--base") ?? "upstream/main";
      let mergeBase: string;
      try {
        mergeBase = git(repoRoot, "merge-base", base, "HEAD").trim();
      } catch {
        console.error(
          `public-scan: no ref ${base} to compare with; fetch upstream or pass --base <ref>, or use --all.`,
        );
        process.exit(1);
      }
      // The fork's lines, plus a replaced file's whole replacement (it is ours, though the path is upstream's).
      // Every added or changed file is an input, so its path is checked even when it has no text lines.
      const changed = new Set(
        git(repoRoot, "diff", "--name-only", "-z", "--no-renames", "--diff-filter=d", mergeBase)
          .split("\0")
          .filter((file) => file !== ""),
      );
      inputs = published.flatMap(({ path, source }) => {
        if (source === path && !changed.has(path)) return [];
        return [
          {
            path,
            read: () =>
              source !== path
                ? readTracked(NodePath.join(repoRoot, source))
                : hunkLines(
                    git(
                      repoRoot,
                      "diff",
                      "-U0",
                      "--no-color",
                      "--no-ext-diff",
                      "--no-renames",
                      mergeBase,
                      "--",
                      `:(literal)${path}`,
                    ),
                  ),
          },
        ];
      });
      scope = `lines added since ${base}`;
    }
  }
  const { hits, unusedAllow } = scanTree(inputs, [...GENERIC_RULES, ...names], allow);

  for (const hit of hits) console.error(`public-scan: ${describeHit(hit)}`);
  for (const a of unusedAllow) {
    console.error(`public-scan: allow line "${a.glob} ${a.rule}" matches nothing; remove it.`);
  }
  if (hits.length > 0 || unusedAllow.length > 0) {
    console.error(
      `public-scan: ${hits.length} hits, ${unusedAllow.length} stale allow lines (${scope}, ${inputs.length} files).`,
    );
    process.exit(1);
  }
  console.log(
    `public-scan: ${inputs.length} files (${scope}), ${names.length > 0 ? "generic rules and private names" : "generic rules only"}, no hits.`,
  );
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) main(process.argv.slice(2));
