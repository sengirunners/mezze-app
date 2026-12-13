/**
 * Per-session token records from this machine's own transcripts, found by the session's runtime
 * id: Claude writes `projects/<project>/<id>.jsonl` (plus `<id>/subagents/*.jsonl`), Codex
 * writes `sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`. Only the files of sessions zm knows
 * are read, through upstream's parsers, and kept in memory until the file changes.
 */
import { sessionKey, type SessionTokenRecord, type ZmUsageSession } from "@t3tools/zm-client/usage";
import type { TranscriptUsageFormat, UsageRecord } from "@t3tools/provider-core/server/usage";
import type { ProviderDriverKind } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { claudeUsageFormat } from "../../provider/Drivers/claudeUsage.ts";
import { codexUsageFormat } from "../../provider/Drivers/codexUsage.ts";
import { readTranscriptRecords } from "../../usage/usageTranscriptReader.ts";
import { CLAUDE_DRIVER, CODEX_DRIVER } from "./usageAccess.ts";

const READ_CONCURRENCY = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface TranscriptRoots {
  /** `~/.claude` (or `CLAUDE_CONFIG_DIR`). */
  readonly claude: string;
  /** `~/.codex` (or `CODEX_HOME`). */
  readonly codex: string;
}

interface CachedRead {
  readonly size: number;
  readonly mtimeMs: number;
  readonly records: readonly (SessionTokenRecord & { readonly dedupeKey: string | null })[];
}

const reduce = (record: UsageRecord) => ({
  timestampMs: record.timestampMs,
  dedupeKey: record.dedupeKey,
  totals: {
    input: record.totals.uncachedInputTokens,
    cacheRead: record.totals.cachedInputTokens,
    cacheWrite: record.totals.cacheCreationTokens,
    output: record.totals.outputTokens,
  },
});

const utcDayDir = (ms: number) => {
  const iso = DateTime.formatIso(DateTime.makeUnsafe(ms));
  return [iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10)] as const;
};

export const makeSessionTranscripts = Effect.fn("zm.usage.makeSessionTranscripts")(function* (
  roots: TranscriptRoots,
  /** The user's Usage access answer: a transcript is the agent's local history. */
  usageAllowed: (driver: ProviderDriverKind) => Effect.Effect<boolean>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cache = new Map<string, CachedRead>();

  const entries = (dir: string) =>
    fileSystem.readDirectoryEntries(dir).pipe(Effect.orElseSucceed(() => []));

  /** Claude transcript files per wanted runtime id. */
  const claudeFiles = Effect.fn("zm.usage.claudeFiles")(function* (ids: ReadonlySet<string>) {
    const found = new Map<string, string[]>();
    if (ids.size === 0) return found;
    const projectsDir = path.join(roots.claude, "projects");
    const projects = yield* entries(projectsDir);
    yield* Effect.forEach(
      projects.filter((entry) => entry.type === "Directory"),
      (project) =>
        Effect.gen(function* () {
          const dir = path.join(projectsDir, project.name);
          for (const entry of yield* entries(dir)) {
            const id = entry.name.endsWith(".jsonl") ? entry.name.slice(0, -6) : entry.name;
            if (!ids.has(id)) continue;
            // Set before yielding: another project folder may hold the same session.
            const list = found.get(id) ?? [];
            found.set(id, list);
            if (entry.type === "Directory") {
              const subagents = path.join(dir, entry.name, "subagents");
              for (const sub of yield* entries(subagents)) {
                if (sub.name.endsWith(".jsonl")) list.push(path.join(subagents, sub.name));
              }
            } else if (entry.name.endsWith(".jsonl")) {
              list.push(path.join(dir, entry.name));
            }
          }
        }),
      { concurrency: READ_CONCURRENCY },
    );
    return found;
  });

  /** Codex rollouts live under the UTC day they started; look a day either side. */
  const codexFiles = Effect.fn("zm.usage.codexFiles")(function* (
    sessions: readonly ZmUsageSession[],
  ) {
    const found = new Map<string, string[]>();
    const byDir = new Map<string, Set<string>>();
    for (const session of sessions) {
      const id = session.runtime_id;
      const started = session.started === undefined ? Number.NaN : Date.parse(session.started);
      if (id === undefined || Number.isNaN(started)) continue;
      for (const offset of [-DAY_MS, 0, DAY_MS]) {
        const dir = path.join(roots.codex, "sessions", ...utcDayDir(started + offset));
        const wanted = byDir.get(dir) ?? new Set<string>();
        wanted.add(id);
        byDir.set(dir, wanted);
      }
    }
    yield* Effect.forEach(
      [...byDir],
      ([dir, wanted]) =>
        entries(dir).pipe(
          Effect.map((list) => {
            for (const entry of list) {
              const match = /^rollout-.+-([0-9a-f-]{36})\.jsonl$/.exec(entry.name);
              const id = match?.[1];
              if (id === undefined || !wanted.has(id)) continue;
              const files = found.get(id) ?? [];
              files.push(path.join(dir, entry.name));
              found.set(id, files);
            }
          }),
        ),
      { concurrency: READ_CONCURRENCY },
    );
    return found;
  });

  const readFile = Effect.fn("zm.usage.readTranscript")(function* (
    filePath: string,
    format: TranscriptUsageFormat<unknown>,
    notBeforeMs: number,
  ) {
    const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
    if (Option.isNone(info)) return [];
    const size = Number(info.value.size);
    const mtimeMs = Option.match(info.value.mtime, {
      onNone: () => 0,
      onSome: (date) => date.getTime(),
    });
    // A file last written before the window holds no records in it.
    if (mtimeMs > 0 && mtimeMs < notBeforeMs) return [];
    const cached = cache.get(filePath);
    if (cached !== undefined && cached.size === size && cached.mtimeMs === mtimeMs) {
      return cached.records;
    }
    const parsed = yield* Effect.promise(() => readTranscriptRecords(filePath, format));
    if (parsed === null) return cached?.records ?? [];
    const records = [...parsed.records, ...parsed.tailRecords].map(reduce);
    cache.set(filePath, { size, mtimeMs, records });
    return records;
  });

  /**
   * Records per session (`sessionKey`) for sessions whose transcript is on this machine; a session with
   * no transcript here is absent from the map.
   */
  const read = Effect.fn("zm.usage.readSessionTranscripts")(function* (
    sessions: readonly ZmUsageSession[],
    notBeforeMs: number,
  ) {
    const [claudeAllowed, codexAllowed] = yield* Effect.all([
      usageAllowed(CLAUDE_DRIVER),
      usageAllowed(CODEX_DRIVER),
    ]);
    const known = sessions.filter((s) => s.runtime_id !== undefined);
    const claude = claudeAllowed ? known.filter((s) => s.agent === "claude") : [];
    const codex = codexAllowed ? known.filter((s) => s.agent === "codex") : [];
    const [claudeByRuntime, codexByRuntime] = yield* Effect.all(
      [claudeFiles(new Set(claude.map((s) => s.runtime_id!))), codexFiles(codex)],
      { concurrency: 2 },
    );
    const jobs = [
      ...claude.map((session) => ({
        session,
        files: claudeByRuntime.get(session.runtime_id!) ?? [],
        format: claudeUsageFormat as TranscriptUsageFormat<unknown>,
      })),
      ...codex.map((session) => ({
        session,
        files: codexByRuntime.get(session.runtime_id!) ?? [],
        format: codexUsageFormat as TranscriptUsageFormat<unknown>,
      })),
    ].filter((job) => job.files.length > 0);

    const result = new Map<string, readonly SessionTokenRecord[]>();
    yield* Effect.forEach(
      jobs,
      ({ session, files, format }) =>
        Effect.forEach(files, (file) => readFile(file, format, notBeforeMs)).pipe(
          Effect.map((perFile) => {
            // Resumed Claude sessions copy earlier messages into later files.
            const seen = new Set<string>();
            const records: SessionTokenRecord[] = [];
            for (const record of perFile.flat()) {
              if (record.dedupeKey !== null) {
                if (seen.has(record.dedupeKey)) continue;
                seen.add(record.dedupeKey);
              }
              records.push({ timestampMs: record.timestampMs, totals: record.totals });
            }
            result.set(sessionKey(session), records);
          }),
        ),
      { concurrency: READ_CONCURRENCY },
    );
    return result;
  });

  return { read };
});
