// This machine's claim on each zm project it publishes into, one line per project (TA-6). Pure.
import type { ZmAutomationRecordState } from "./rpc.ts";

export interface ProjectClaimLine {
  readonly project: string;
  readonly text: string;
  readonly tone: "ok" | "warning" | "muted";
}

/** In `z3` mode nothing is claimed, so there is nothing to say per project. */
export const projectClaimLines = (
  state: Pick<ZmAutomationRecordState, "mode" | "claims">,
): ReadonlyArray<ProjectClaimLine> =>
  state.mode === "z3"
    ? []
    : state.claims.map((claim): ProjectClaimLine => {
        if (!claim.holds) {
          return {
            project: claim.project,
            text:
              claim.reason ?? claim.refused ?? `This machine does not run ${claim.project}'s jobs.`,
            tone: "warning",
          };
        }
        return claim.importDone
          ? { project: claim.project, text: "This machine runs its jobs", tone: "ok" }
          : {
              project: claim.project,
              text: "Importing this machine's jobs; changes wait until it finishes",
              tone: "muted",
            };
      });
