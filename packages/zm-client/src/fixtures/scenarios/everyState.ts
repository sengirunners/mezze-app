import {
  ago,
  askRow,
  baseAnswers,
  decisionList,
  MACHINES,
  type ZmFixtureScenario,
} from "../scenario.ts";

const runAction = { kind: "run", on: "a", machine: MACHINES.mac };
const githubStep = {
  label: "Press Install",
  steps: ["Sign in to GitHub as yourself.", "Pick the new repository and press Install."],
  link: "https://github.com/apps/recipes-helper/installations/new",
  domain: "github.com",
  minutes: 1,
};
const answered = (minutesAgo: number, approver = "ivo") => ({
  decision: "a",
  answer: "A) Yes, go ahead",
  time: ago(minutesAgo),
  approver,
  approver_person: approver === "bea" ? "p_bea" : "p_ivo",
});

/** One card per state in the UX plan's 3.2 table, from the fields zm sends today. */
export const everyState: ZmFixtureScenario = {
  name: "every-state",
  about:
    "One card in each card state: waiting, held, working, handed over, your step, done, ran unchecked, failed, said yes, answered by someone else.",
  machines: [
    {
      machine: MACHINES.mac,
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.decisions": decisionList([
          askRow({
            question: "Restart the photo backup on the Mac?",
            context: "It stopped at 2 pm and has not picked up again.",
            recommend: "a",
            why: "Nothing else is using it.",
            cardAction: runAction,
            action_text:
              "If you choose A, zm runs `launchctl kickstart gui/501/photo-backup` on ivos-mac.",
          }),
          askRow({
            question: "Move the old invoices folder into the archive?",
            not_checked: true,
            not_checked_reason: "card judge timed out after 30s (model over its limit)",
            not_checked_since: ago(20),
          }),
          askRow({
            question: "Rebuild the search index for the recipes site?",
            status: "answered",
            decision: answered(14),
            cardAction: runAction,
            action_state: { state: "running" },
            action_state_text: "Running on ivos-mac since 21:46.",
          }),
          askRow({
            question: "Re-run the failed nightly export?",
            status: "answered",
            decision: answered(70),
            cardAction: runAction,
            action_state: { state: "approved", relaned_at: ago(10) },
            action_state_text: "relaned: first session stalled (no output for 30m)",
          }),
          askRow(
            {
              question: "Connect the GitHub app to the new repository?",
              status: "answered",
              decision: answered(30),
              ownerStep: githubStep,
              your_step: true,
              action_state: { state: "approved" },
              action_state_text:
                "Approved: waiting on ivo's own step (Press Install on github.com).",
            },
            { turn: { yourTurn: true, step: "Press Install on github.com, about a minute." } },
          ),
          askRow({
            question: "Turn on two-factor sign-in for the shop account?",
            status: "answered",
            decision: answered(25),
            ownerStep: {
              label: "Turn on two-factor sign-in",
              steps: ["Sign in as yourself.", "Open Security, press Turn on and scan the code."],
              link: "https://accounts.example.com/security",
              domain: "accounts.example.com",
              minutes: 3,
            },
            your_step: true,
            action_state: {
              state: "approved",
              step_stuck_at: ago(3),
              step_stuck_note: "The Security page has no Turn on button",
            },
            action_state_text:
              "Approved: waiting on ivo's own step (Turn on two-factor sign-in on accounts.example.com).",
          }),
          askRow({
            question: "Accept the new app store agreement?",
            status: "answered",
            decision: answered(20),
            ownerStep: {
              label: "Accept the updated agreement",
              steps: ["Sign in as yourself.", "Press Review Agreement, then Agree."],
              link: "https://developer.apple.com/account",
              domain: "developer.apple.com",
              minutes: 2,
            },
            action_state: { state: "approved", step_done_at: ago(1) },
            action_state_text:
              "Approved: ivo said the step is done; not done until the check passes.",
          }),
          askRow({
            question: "Invite Bea to the team's private network?",
            status: "answered",
            decision: answered(40),
            ownerStep: {
              label: "Send Bea an invitation",
              steps: ["Sign in as yourself.", "Go to Users, press Invite users and send it."],
              link: "https://login.tailscale.com/admin/users",
              domain: "login.tailscale.com",
              minutes: 1,
            },
            action_state: { state: "approved", step_done_at: ago(6) },
            action_state_text:
              "Approved: ivo said the step is done; not done until the check passes.",
          }),
          askRow({
            question: "Turn on daily backups for the family photos?",
            status: "answered",
            decision: answered(180),
            cardAction: runAction,
            action_state: {
              state: "done",
              checked_at: ago(170),
              verified_at: ago(170),
              check_exit: 0,
              check_output: "backup schedule: daily 03:00, last run ok",
            },
            action_state_text: "Done: the backup ran at 3 am and the photos folder is in it.",
          }),
          askRow({
            question: "Clear the old download cache?",
            status: "answered",
            decision: answered(240),
            cardAction: runAction,
            action_state: { state: "done" },
            action_state_text: "Done on ivos-mac.",
          }),
          askRow({
            question: "Publish the weekly newsletter draft?",
            status: "answered",
            decision: answered(55),
            cardAction: runAction,
            action_state: {
              state: "failed",
              checked_at: ago(50),
              check_exit: 1,
              check_output: "bad_request: the parent must be a session on another machine",
              outcome: {
                plain:
                  "The newsletter was not published because the agent set up the run in the wrong place.",
                next_who: "agent",
                next_what: "the agent sets it up again and asks you once more",
              },
            },
            action_state_text:
              "Failed: bad_request: the parent must be a session on another machine",
          }),
          askRow({
            question: "Send the invoice reminders?",
            status: "answered",
            decision: answered(20),
            cardAction: runAction,
            action_state: {
              state: "failed",
              reason: "no machine took it",
              retryable: true,
              retry_until: "2026-11-16T22:40:00Z",
            },
            action_state_text: "Failed before it started: no machine took it. It can run again.",
          }),
          askRow(
            {
              question: "Make the three box images public?",
              status: "answered",
              decision: answered(95),
              action_state: { state: "approved", checked_at: ago(15), check_exit: 1 },
              action_state_text: "Not done yet: its check hasn't passed.",
            },
            { turn: { yourTurn: false, step: "Waiting on the agent to push the images." } },
          ),
          askRow({
            question: "Pause the price tracker for the holidays?",
            status: "answered",
            decision: { ...answered(8, "bea"), decision: "b", answer: "B) Wait" },
            choices: [
              { key: "a", label: "Pause it" },
              { key: "b", label: "Wait" },
            ],
          }),
        ]),
      },
    },
  ],
};
