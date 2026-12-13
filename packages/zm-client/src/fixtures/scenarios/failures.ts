import { ago, askRow, baseAnswers, decisionList, type ZmFixtureScenario } from "../scenario.ts";

// Action failures as zm sent them to its owners.
const FAILURES = [
  {
    question: "Start one helper on this Mac to land two small fixes?",
    text: "Failed: bad_request: the parent must be a session on another machine",
    output: "bad_request: the parent must be a session on another machine",
  },
  {
    question: "Merge the release branch now that checks are green?",
    text: "Failed: run.commit a9b8bb04 is not what main resolves to on the remote (b83a28df)",
    output: "run.commit a9b8bb04 is not what main resolves to on the remote (b83a28df)",
  },
  {
    question: "Set up a fresh copy of the project for the cleanup?",
    text: "Failed: --worktree needs a git repository: / is not in one",
    output: "--worktree needs a git repository: / is not in one",
  },
  {
    question: "Run the photo import on the studio box?",
    text: "Failed: dev-05 has no known checkout of the project (pass cwd: ...)",
    output: "dev-05 has no known checkout of the project (pass cwd: ...)",
  },
  {
    question: "Copy the shared notes into the new folder?",
    text: "Failed: worktree contains a submodule or nested repository",
    output: "worktree contains a submodule or nested repository",
  },
  {
    question: "Restart the help-desk agent?",
    text: "Done: the action failed (bad_request: the parent must be a session on another machine), and the asker's check passed",
    output: "bad_request: the parent must be a session on another machine",
  },
  {
    question: "Rebuild the weekly report?",
    text: "Failed: it exited 143: Error: SIGTERM\n    at ChildProcess.exitHandler (node:child_process:422:12)",
    output: "Error: SIGTERM\n    at ChildProcess.exitHandler (node:child_process:422:12)",
  },
  {
    question: "Upload the box images?",
    text: "Failed: curl: (56) The requested URL returned error: 403",
    output: "curl: (56) The requested URL returned error: 403",
  },
];

export const failures: ZmFixtureScenario = {
  name: "failures",
  about: "Cards whose action failed, carrying the raw failure text zm sends today.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.decisions": decisionList(
          FAILURES.map((failure, index) =>
            askRow({
              question: failure.question,
              status: "answered",
              decision: {
                decision: "a",
                answer: "A) Yes, go ahead",
                time: ago(30 + index * 7),
                approver: "ivo",
              },
              cardAction: { kind: "run", on: "a", machine: "ivos-mac" },
              action_state: {
                state: "failed",
                checked_at: ago(25 + index * 7),
                check_exit: 1,
                check_output: failure.output,
              },
              action_state_text: failure.text,
            }),
          ),
        ),
      },
    },
  ],
};
