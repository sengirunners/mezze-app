import { AUTOMATION_SECRET_MISSING, type ZmAutomationRecordState } from "@t3tools/zm-client/rpc";

/** What a record row asks of a person, most pressing first. */
export type RecordRowKind = "conflict" | "secret" | "unapplied" | "hold" | "held" | "unlinked";

export interface RecordRow {
  readonly taskId: string;
  readonly recordId: string | null;
  readonly title: string;
  readonly kind: RecordRowKind;
  readonly text: string;
  /** Whether the task is on this machine, so its file can be opened. */
  readonly present: boolean;
}

export interface RecordStatus {
  /** This install may not fire or change its jobs: why, and the way out. */
  readonly claim: { readonly why: string; readonly command: string | null } | null;
  /** zm did not answer the last look: the tasks run from the definitions as of `asOf`. */
  readonly unreachable: { readonly asOf: string | null; readonly error: string } | null;
  readonly importing: boolean;
  readonly rows: ReadonlyArray<RecordRow>;
}

const RECORD_ROW_TEXT: Record<Exclude<RecordRowKind, "unapplied">, string> = {
  conflict: "Changed here and in zm. Pick which version to keep; edits wait until you do.",
  secret: "Not running here yet: it needs its webhook signing secret on this machine.",
  hold: "Paused here by Mezze after failures; zm still says on. A repair or resume ends the hold.",
  held: "Turned off or moved here; zm hears it when it next answers.",
  unlinked: "Not in zm: it runs here, but no other machine sees or changes it.",
};

const NOT_HOLDER = "This install does not hold the automations home.";

/** The proposal that moves a home's jobs to the install waiting for them (zm's P-2 CLI). */
export const takeoverCommand = (project: string, home: string) =>
  `zm automations home takeover ${home} -P ${project} --why "The Mezze install on ${home} lost its claim on the home's jobs, so they do not run; move them to the install waiting for them."`;

const rowOf = (link: ZmAutomationRecordState["links"][number], title: string): RecordRow | null => {
  const row = { taskId: link.taskId, recordId: link.recordId, title, present: link.present };
  if (link.hold === "conflict") return { ...row, kind: "conflict", text: RECORD_ROW_TEXT.conflict };
  if (link.unapplied === AUTOMATION_SECRET_MISSING && !link.present) {
    return { ...row, kind: "secret", text: RECORD_ROW_TEXT.secret };
  }
  if (link.unapplied !== null) {
    return {
      ...row,
      kind: "unapplied",
      text: `zm's latest version is not applied: ${link.unapplied}`,
    };
  }
  if (link.hold === "auto") return { ...row, kind: "hold", text: RECORD_ROW_TEXT.hold };
  if (link.held) return { ...row, kind: "held", text: RECORD_ROW_TEXT.held };
  return null;
};

const RANK: Record<RecordRowKind, number> = {
  conflict: 0,
  secret: 1,
  unapplied: 2,
  hold: 3,
  held: 4,
  unlinked: 5,
};

/**
 * What the Automations panel shows of this home's zm records: null when there is nothing (z3
 * mode with no refused claim). `titleOf` names a task here or a record in zm.
 */
export const recordStatus = (
  state: ZmAutomationRecordState,
  titleOf: (taskId: string, recordId: string | null) => string,
): RecordStatus | null => {
  if (state.mode === "z3") {
    if (state.claim.refused === null) return null;
    return {
      claim: {
        why: `zm refused this install's claim on its home (${state.claim.refused}). It keeps firing in z3 mode; switch Z3_AUTOMATION_STORE to zm before a takeover.`,
        command: null,
      },
      unreachable: null,
      importing: false,
      rows: [],
    };
  }
  const claim = state.claim.holds
    ? null
    : {
        why: state.claim.reason ?? NOT_HOLDER,
        command:
          state.project === null || state.claim.home === null
            ? null
            : takeoverCommand(state.project, state.claim.home),
      };
  const rows = [
    ...state.links.flatMap((link) => {
      const row = rowOf(link, titleOf(link.taskId, link.recordId));
      return row === null ? [] : [row];
    }),
    ...state.unlinked.map((taskId): RecordRow => ({
      taskId,
      recordId: null,
      title: titleOf(taskId, null),
      kind: "unlinked",
      text: RECORD_ROW_TEXT.unlinked,
      present: true,
    })),
  ].toSorted((a, b) => RANK[a.kind] - RANK[b.kind] || a.title.localeCompare(b.title));
  return {
    claim,
    unreachable: state.zmError === null ? null : { asOf: state.asOf, error: state.zmError },
    importing: !state.importDone,
    rows,
  };
};
