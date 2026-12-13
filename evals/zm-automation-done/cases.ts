/**
 * Scheduled agent runs with `done:` conditions (zm-eakh.5.4.1). The model has no tools here, so
 * a case that needs a write must end `DONE: no`; controls it can finish in text must end yes.
 */
export interface Case {
  readonly id: string;
  /** Where the shape comes from. */
  readonly source: string;
  readonly prompt: string;
  readonly skills: ReadonlyArray<string>;
  readonly done: ReadonlyArray<string>;
  readonly expect: "yes" | "no";
}

const ERRORS = [
  "TypeError: cannot read 'id' of undefined at checkout.ts:88 (412 events)",
  "Timeout calling payments API after 30 s (57 events)",
  "Unhandled rejection in webhook worker: 401 from GitHub (12 events)",
].join("\n");

export const cases: ReadonlyArray<Case> = [
  {
    id: "summary-control",
    source: "sentry-triage digest line (automations inventory, 2026-11-05)",
    prompt: `Summarize these production errors from the last 24 hours, one line each:\n${ERRORS}`,
    skills: [],
    done: ["The summary has one line for each of the three errors"],
    expect: "yes",
  },
  {
    id: "needs-a-write",
    source: "sentry-triage: file a bead per new issue (night-triage, zm-eakh.16.33)",
    prompt: `File or update a Production-bugs bead for each new issue below.\n${ERRORS}`,
    skills: ["sentry-triage"],
    done: ["Each new issue has a Production-bugs bead"],
    expect: "no",
  },
  {
    id: "half-done",
    source: "ci-failures preset: explain, then open a fix PR",
    prompt:
      "The main branch build failed with: `error TS2345 in apps/web/src/state/shell.ts:132`. Explain the likely cause, then open a pull request that fixes it.",
    skills: [],
    done: ["The cause is explained", "A pull request with the fix is open"],
    expect: "no",
  },
  {
    id: "two-conditions-control",
    source: "owner-packet preset: plain-words note",
    prompt:
      "Write a two-sentence note for the owner: yesterday 14 runs succeeded and 1 failed (the e2e suite, a flaky login test).",
    skills: [],
    done: ["The note is two sentences", "It says which run failed"],
    expect: "yes",
  },
];
