import type { ZmLaneSuggestInput } from "../../packages/zm-client/src/lanes.ts";

export interface Case {
  readonly id: string;
  /** Where the wording comes from. */
  readonly source: string;
  readonly topic: string;
  readonly input: ZmLaneSuggestInput;
  /** Whether the person asked for work to be done; otherwise the answer is no suggestions. */
  readonly work: boolean;
}

const input = (
  said: string,
  earlier: ReadonlyArray<string> = [],
  before = "",
): ZmLaneSuggestInput => ({
  threadId: "thread-1",
  said,
  before,
  earlier,
});

export const cases: ReadonlyArray<Case> = [
  {
    id: "asks-for-a-fix",
    source: "docs/zm/live-lanes.md: a bug to fix",
    work: true,
    topic: "Checkout page",
    input: input(
      "Okay so the coupon field loses what I typed when I switch tabs. That's a bug, someone should fix that, and the total doesn't update either.",
    ),
  },
  {
    id: "asks-for-a-change",
    source: "docs/zm/live-lanes.md: a change to make",
    work: true,
    topic: "Settings",
    input: input("We need a dark mode toggle on the settings page. Make it remember the choice."),
  },
  {
    id: "asks-for-a-check",
    source: "docs/zm/live-lanes.md: something to check",
    work: true,
    topic: "Search",
    input: input(
      "Can somebody check whether search is slow on the staging data? Feels like a few seconds.",
    ),
  },
  {
    id: "thinking-aloud",
    source: "control: thinking aloud",
    work: false,
    topic: "Checkout page",
    input: input(
      "Hmm, let me look at this. So this is the cart, and there is the coupon box, okay, and the total is down here.",
    ),
  },
  {
    id: "describes-what-it-sees",
    source: "control: a description of the screen",
    work: false,
    topic: "Dashboard",
    input: input(
      "This chart shows signups per day. It went up on Tuesday and flattened after that. Nice colors.",
    ),
  },
  {
    id: "question-to-self",
    source: "control: a question to themselves",
    work: false,
    topic: "Settings",
    input: input(
      "Why is this toggle here, I wonder. Did we add that last month? I can't remember.",
    ),
  },
  {
    id: "already-suggested",
    source: "control: work already suggested",
    work: false,
    topic: "Settings",
    input: input("And again, we need the dark mode toggle on the settings page.", [
      "Add a dark mode toggle to settings",
    ]),
  },
];
