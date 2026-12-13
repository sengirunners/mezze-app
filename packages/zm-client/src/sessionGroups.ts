import type { ZmSession } from "./schema.ts";

export interface ZmSessionGroup {
  readonly key: string;
  readonly label: string;
  readonly sessions: readonly ZmSession[];
}

const STATE_ORDER: Record<string, number> = { needs_human: 0, running: 1, idle: 2 };
const lastSeen = (session: ZmSession) => session.activity_at ?? session.updated ?? "";

const bySessionPriority = (left: ZmSession, right: ZmSession) =>
  (STATE_ORDER[left.state] ?? 3) - (STATE_ORDER[right.state] ?? 3) ||
  lastSeen(right).localeCompare(lastSeen(left));

/** Sessions that need a person first, from every machine; then each machine's own. */
export function groupSessions(sessions: readonly ZmSession[]): ZmSessionGroup[] {
  const needsYou = sessions.filter((session) => session.state === "needs_human");
  const byMachine = new Map<string, ZmSession[]>();
  for (const session of sessions) {
    if (session.state === "needs_human") continue;
    byMachine.set(session.machine, [...(byMachine.get(session.machine) ?? []), session]);
  }
  return [
    ...(needsYou.length > 0
      ? [{ key: "needs-you", label: "Needs you", sessions: needsYou.sort(bySessionPriority) }]
      : []),
    ...[...byMachine.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([machine, machineSessions]) => ({
        key: `machine:${machine}`,
        label: machine,
        sessions: machineSessions.sort(bySessionPriority),
      })),
  ];
}

// Terminal titles carry a leading spinner or status glyph.
const TITLE_GLYPHS = /^[\s◐◑◒◓✳✶✻✽·•⠁-⣿]+/u;

export const withoutGlyphs = (title: string) => title.replace(TITLE_GLYPHS, "").trim();

export function sessionTitle(session: ZmSession): string {
  const raw = session.activity ?? session.term_title;
  const title = raw === undefined ? undefined : withoutGlyphs(raw);
  if (title) return title;
  const folder = session.cwd?.split("/").filter(Boolean).at(-1);
  return folder ?? session.address;
}
