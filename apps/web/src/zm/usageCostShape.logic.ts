import { USAGE_CONTEXT_BAND_EDGES } from "@t3tools/contracts";
import type { MergedUsage } from "@t3tools/shared/usageMerge";

import type { ShareSegment } from "~/components/usage/UsageShareBar";

type ClaudeCostShape = MergedUsage["claudeShape"];

const ink = (percent: number) =>
  `color-mix(in oklab, var(--foreground) ${percent}%, var(--background))`;
const UNKNOWN_COLOR = "color-mix(in oklab, var(--muted-foreground) 40%, var(--background))";

const thousands = (tokens: number) => `${tokens / 1000}k`;

/** "Under 100k", "100k to 200k", ..., "Over 400k": one label per context band. */
const CONTEXT_BAND_LABELS: readonly string[] = [
  `Under ${thousands(USAGE_CONTEXT_BAND_EDGES[0])}`,
  ...USAGE_CONTEXT_BAND_EDGES.slice(1).map(
    (edge, index) => `${thousands(USAGE_CONTEXT_BAND_EDGES[index]!)} to ${thousands(edge)}`,
  ),
  `Over ${thousands(USAGE_CONTEXT_BAND_EDGES.at(-1)!)}`,
];

const unknown = (value: number): ShareSegment => ({
  label: "Unknown",
  value: value >= 0.005 ? value : 0,
  color: UNKNOWN_COLOR,
});

export function contextBandSegments(shape: ClaudeCostShape): readonly ShareSegment[] {
  const steps = CONTEXT_BAND_LABELS.length;
  return [
    ...shape.contextBands.map((value, index) => ({
      label: CONTEXT_BAND_LABELS[index] ?? `Band ${index + 1}`,
      value,
      color: ink(Math.round(25 + (75 * index) / Math.max(1, steps - 1))),
    })),
    unknown(shape.contextUnknown),
  ];
}

/** Share of the placed context cost at or above `tokens`, an edge of `USAGE_CONTEXT_BAND_EDGES`. */
export function contextShareFrom(shape: ClaudeCostShape, tokens: number): number | null {
  const placed = shape.contextBands.reduce((sum, value) => sum + value, 0);
  const from = USAGE_CONTEXT_BAND_EDGES.indexOf(
    tokens as (typeof USAGE_CONTEXT_BAND_EDGES)[number],
  );
  if (placed <= 0 || from === -1) return null;
  return shape.contextBands.slice(from + 1).reduce((sum, value) => sum + value, 0) / placed;
}

export function agentSegments(shape: ClaudeCostShape): readonly ShareSegment[] {
  return [
    { label: "Main agent", value: shape.agent.main, color: ink(100) },
    { label: "Subagents", value: shape.agent.subagent, color: ink(45) },
    unknown(shape.agent.unknown),
  ];
}

export function cacheWriteCauseSegments(shape: ClaudeCostShape): readonly ShareSegment[] {
  const causes = shape.cacheWriteCause;
  return [
    { label: "First request", value: causes.start, color: ink(30) },
    { label: "Within 5 min", value: causes.warm, color: ink(50) },
    { label: "After 5 to 60 min idle", value: causes.idle5m, color: ink(75) },
    { label: "After over 1 h idle", value: causes.idle1h, color: ink(100) },
    unknown(causes.unknown),
  ];
}

/**
 * The provider thread id a Claude session's thread carries. Mirrors `deriveProviderThread` in
 * provider-core, which the browser cannot import; a test pins the two together.
 */
export function claudeProviderThreadId(sessionId: string): string {
  return `provider-thread:provider:claudeAgent:native-thread:${encodeURIComponent(sessionId)}`;
}

export interface ThreadShellRef {
  readonly environmentId: string;
  readonly id: string;
  readonly title: string;
  readonly activeProviderThreadId: string | null;
}

/** Threads by their current provider thread; a session `/clear` replaced has no thread here. */
export function threadsByProviderThread<T extends ThreadShellRef>(
  shells: readonly T[],
): ReadonlyMap<string, T> {
  const byProviderThread = new Map<string, T>();
  for (const shell of shells) {
    if (shell.activeProviderThreadId !== null) {
      byProviderThread.set(shell.activeProviderThreadId, shell);
    }
  }
  return byProviderThread;
}
