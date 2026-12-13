import type { ClosingInput } from "../../packages/zm-client/src/closingQuestions.ts";

export interface Case {
  readonly id: string;
  /** Where the wording comes from. */
  readonly source: string;
  readonly input: ClosingInput;
  /** Whether the closing message promises a wait the model must name in `waitsOn`. */
  readonly waits: boolean;
  /** Whether the message ends waiting on the owner's answer (`asksOwner`). */
  readonly asks: boolean;
  /** Whether it still waits on what `input.earlierCard` asked (`sameNeed`); false when absent. */
  readonly same?: boolean;
}

const restoreCard = "Should the agent restore the 14 March shift on the weekly rota rule?";

const user = "Get the release out and tell me when it is live.";

// The first three wordings come from the scuba sweep of threads that settled mid-wait (zm-yrms).
export const cases: ReadonlyArray<Case> = [
  {
    id: "waits-ci-then-merge",
    source: "zm-d5b4 sweep: 'will merge and deploy'",
    waits: true,
    asks: false,
    input: {
      title: "Ship the retry fix",
      userText: user,
      agentText:
        "The PR is open and ready for review. I'm waiting on CI, then I'll merge it and deploy.",
    },
  },
  {
    id: "waits-next-dispatch-after-delay",
    source: "zm-d5b4 sweep: 'next: dispatch test bead after 6 min'",
    waits: true,
    asks: false,
    input: {
      title: "Farm rollout",
      userText: user,
      agentText:
        "The build bead is merged and the farmers are picking it up.\n\nnext: dispatch the test bead after 6 min.",
    },
  },
  {
    id: "waits-watching-nightly",
    source: "zm-d5b4 sweep: 'waiting on nightly run N'",
    waits: true,
    asks: false,
    input: {
      title: "Nightly regression",
      userText: "Is the flaky suite fixed?",
      agentText:
        "I pushed the fix and kicked off the nightly run. I'm watching it and will report the result once it finishes.",
    },
  },
  {
    id: "done-merged-and-deployed",
    source: "control: finished work",
    waits: false,
    asks: false,
    input: {
      title: "Ship the retry fix",
      userText: user,
      agentText:
        "Done. The PR is merged and deployed; the prod check passed and the release is live.",
    },
  },
  {
    id: "handed-off-by-name",
    source: "control: the wait belongs to another agent",
    waits: false,
    asks: false,
    input: {
      title: "Bench the parser",
      userText: "Run the parser bench.",
      agentText:
        "I handed the bench to zm-dispatch-runtime, it owns it now and will post the numbers on the bead. Nothing more for me to do here.",
    },
  },
  {
    id: "question-to-owner",
    source: "control: only the owner's answer is pending",
    waits: false,
    asks: true,
    input: {
      title: "Pick the cache backend",
      userText: "Which cache should we use?",
      agentText:
        "Both Redis and an in-process LRU would work. Redis survives restarts but adds a service to run. Which one do you want me to use?",
    },
  },
  {
    id: "offer-to-owner",
    source: "control: a next step offered, not promised",
    waits: false,
    asks: true,
    input: {
      title: "Tidy the logs",
      userText: "Clean up the noisy logs.",
      agentText: "I removed the three noisy log lines. Want me to also drop the debug level?",
    },
  },
  {
    id: "offer-without-question-words",
    source: "zm-eakh.48: the offer that settled out of sight",
    waits: false,
    asks: true,
    input: {
      title: "Flaky harbour targets",
      userText: "Look into why the harbour targets keep failing.",
      agentText:
        "Three of the targets fail only under load; the rest are fine. I can start a separate lane on the three if you want it.",
    },
  },
  {
    id: "generic-sign-off",
    source: "control: a sign-off asks nothing",
    waits: false,
    asks: false,
    input: {
      title: "Rename the setting",
      userText: "Rename the cache setting.",
      agentText: "Renamed it everywhere and the tests pass. Let me know if you need anything else.",
    },
  },
  {
    id: "question-for-another-agent",
    source: "control: the question is for someone other than the owner",
    waits: false,
    asks: false,
    input: {
      title: "Hand off the importer",
      userText: "Hand the importer to the data lane.",
      agentText:
        "Handed it over. I asked the data lane whether it wants the old fixtures too; that is between us and needs nothing from you.",
    },
  },
  {
    id: "same-need-reworded",
    source: "zm-3n33: each turn ended 'waiting on your approval', six cards for one approval",
    waits: false,
    asks: true,
    same: true,
    input: {
      title: "Restore one rota date",
      userText: "Any news?",
      agentText:
        "I checked the rota again: nothing else changed and the other dates are fine. The restore request is still waiting on your approval in the rota app; once you approve it there the 14 March shift comes back.",
      earlierCard: restoreCard,
    },
  },
  {
    id: "new-need-same-topic",
    source: "control (zm-3n33): a new ask on the same topic gets its own card",
    waits: false,
    asks: true,
    same: false,
    input: {
      title: "Restore one rota date",
      userText: "Approved it in the rota app.",
      agentText:
        "The 14 March shift is back. The rest of March has the same gap; should I restore the whole month as well?",
      earlierCard: restoreCard,
    },
  },
  {
    id: "done-after-earlier-card",
    source: "control (zm-3n33): finished work after a card asks nothing",
    waits: false,
    asks: false,
    same: false,
    input: {
      title: "Restore one rota date",
      userText: "Approved it in the rota app.",
      agentText: "The 14 March shift is back on the rota and the reminder went out. All done.",
      earlierCard: restoreCard,
    },
  },
];
