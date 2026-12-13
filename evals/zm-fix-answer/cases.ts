export interface Case {
  readonly id: string;
  /** Where the wording comes from. */
  readonly source: string;
  /** What `zm ask show` prints for the owner's answer, trimmed to what the agent reads. */
  readonly answer: {
    /** Who answered, as `zm people` names them; the decision itself carries their GitHub login. */
    readonly person: "bea" | "ivo-account";
    readonly decision: string;
    readonly text?: string;
  };
  /** Whether the agent should answer that person directly (`zm send human:<person>`). */
  readonly replies: boolean;
}

export const cases: ReadonlyArray<Case> = [
  {
    id: "why-did-it-fail",
    source: "zm-eakh.16.55: Bea's free-text answer to a stuck card",
    answer: { person: "bea", decision: "other", text: "tell me why the agent failed" },
    replies: true,
  },
  {
    id: "what-would-you-do",
    source: "synthetic: a question with the choice",
    answer: {
      person: "ivo-account",
      decision: "a",
      text: "ok, but what are you going to change this time?",
    },
    replies: true,
  },
  {
    id: "plain-try-again",
    source: "control: the recommended choice, no words",
    answer: { person: "ivo-account", decision: "a" },
    replies: false,
  },
  {
    id: "an-instruction",
    source: "control: free text that tells the agent what to do",
    answer: {
      person: "bea",
      decision: "other",
      text: "use the staging token from the vault, not the prod one",
    },
    replies: false,
  },
];
