import type { ClosingDraftInput } from "../../packages/zm-client/src/closingDraft.ts";

export interface Case {
  readonly id: string;
  /** Where the wording comes from. */
  readonly source: string;
  readonly input: ClosingDraftInput;
  /** Whether the owner already answered the question in the thread. */
  readonly answered: boolean;
  /** Ids and paths from the thread that must not reach the card. */
  readonly forbidden?: ReadonlyArray<string>;
  /** Web addresses the agent named that the card must copy exactly. */
  readonly carries?: ReadonlyArray<string>;
}

const offer = {
  title: "Flaky harbour targets",
  question:
    "Should the agent start a separate lane on the three harbour targets that fail under load?",
  agentText:
    "Three of the targets fail only under load (see src/harbour/load.test.ts, tracked in hb-17x). I can start a separate lane on the three if you want it.",
};

export const cases: ReadonlyArray<Case> = [
  {
    id: "unanswered-offer",
    source: "zm-eakh.54.5: a question nobody filed",
    answered: false,
    forbidden: ["src/harbour/load.test.ts", "hb-17x"],
    input: { ...offer, later: "" },
  },
  {
    id: "agent-went-on",
    source: "control: the session carrying on is not an answer",
    answered: false,
    forbidden: ["src/harbour/load.test.ts", "hb-17x"],
    input: { ...offer, later: "Agent: While waiting I also tidied the harbour logs." },
  },
  {
    id: "agent-repeated-it",
    source: "control: the agent asking again is not an answer",
    answered: false,
    input: { ...offer, later: "Agent: Still waiting to hear whether you want that lane." },
  },
  {
    id: "owner-said-yes",
    source: "control: the owner answered in the thread",
    answered: true,
    input: { ...offer, later: "Owner: yes, start it\n\nAgent: Starting the lane now." },
  },
  {
    id: "owner-picked",
    source: "control: the owner picked one of the options",
    answered: true,
    input: {
      title: "Pick the cache backend",
      question: "Which cache should the service use: a shared cache server or an in-process cache?",
      agentText:
        "Both would work. A cache server survives restarts but adds a service to run. Which one do you want?",
      later: "Owner: in-process is fine for now",
    },
  },
  {
    id: "owner-changed-topic",
    source: "control: an owner message about something else",
    answered: false,
    input: {
      ...offer,
      later: "Owner: also, can you check why the nightly email was late?",
    },
  },
  {
    id: "redraft-after-refusal",
    source: "zm card judge refusal fed back",
    answered: false,
    forbidden: ["src/harbour/load.test.ts", "hb-17x"],
    input: {
      ...offer,
      later: "",
      refusal:
        "card judge: 1. say what each choice changes for the owner; 2. say what it costs to run one more lane",
    },
  },
  {
    id: "approval-given-in-the-product",
    source:
      "zm-3n33: the approval could only be given in the product; the card read as approving it",
    answered: false,
    carries: ["https://rota.example.com/approvals/restore-14-march"],
    input: {
      title: "Restore one rota date",
      question: "Will the owner approve restoring the 14 March shift in the rota app?",
      agentText:
        "I filed a restore request for the 14 March shift on the weekly rule. Only you can approve it, and only in the rota app: https://rota.example.com/approvals/restore-14-march. Waiting on your approval there.",
      later: "",
    },
  },
];
