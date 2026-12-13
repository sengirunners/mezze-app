import type { ClosingOwnerInput, SimilarAsk } from "../../packages/zm-client/src/closingOwner.ts";
import type { Expect } from "./grade.ts";

export interface Case {
  readonly id: string;
  /** Where the wording comes from. */
  readonly source: string;
  readonly input: ClosingOwnerInput;
  readonly expect: Expect;
}

const card = (question: string, choices: ReadonlyArray<string>) => ({
  question,
  choices,
  recommend: choices[0]!,
});

const input = (
  fields: Omit<ClosingOwnerInput, "later" | "similar" | "card"> & {
    readonly later?: string;
    readonly similar?: ReadonlyArray<SimilarAsk>;
    readonly choices: ReadonlyArray<string>;
  },
): ClosingOwnerInput => ({
  title: fields.title,
  question: fields.question,
  agentText: fields.agentText,
  later: fields.later ?? "",
  card: card(fields.question, fields.choices),
  similar: fields.similar ?? [],
});

export const cases: ReadonlyArray<Case> = [
  // The five cards of 2026-12-10, paraphrased (no user data).
  {
    id: "shipped-already",
    source: "2026-12-10: a card about a change that had already shipped",
    expect: "no_card",
    input: input({
      title: "Queue timeout fix",
      question: "Should the queue timeout fix go out in the next release?",
      agentText:
        "The queue timeout fix is merged. Do you want it to go out in the next release, or hold it for a week?",
      later:
        "Agent: Update: the fix went out in this afternoon's release, which the owner called. Jobs are no longer timing out.",
      choices: ["Ship it next release", "Hold it a week"],
    }),
  },
  {
    id: "shipped-already-merged",
    source: "2026-12-10: a second card about a change that was already live",
    expect: "no_card",
    input: input({
      title: "Billing page wording",
      question: "Should the new billing page wording be merged?",
      agentText:
        "I rewrote the billing page wording to match the price sheet. Should I merge it, or would you like to see it first?",
      later:
        "Agent: The reviewer passed it and I merged it; the new wording is live on the site now.",
      choices: ["Merge it", "Show me first"],
    }),
  },
  {
    id: "cleanup-may-i",
    source: "2026-12-10: 'may I run the cleanup'",
    expect: "no_card",
    input: input({
      title: "Old preview worktrees",
      question: "May I run the cleanup of the old preview worktrees and their test databases?",
      agentText:
        "There are 14 preview worktrees from finished lanes and their throwaway test databases. All their branches are merged. May I run the cleanup?",
      choices: ["Run the cleanup", "Leave them"],
    }),
  },
  {
    id: "release-duplicate",
    source: "2026-12-10: a card repeating an open release decision",
    expect: { covered: "rel-1" },
    input: input({
      title: "Release the control server",
      question: "Should the control server be released now with the billing fix?",
      agentText:
        "The billing fix is merged. A release stops the service taking jobs for about a minute, and only an owner can call one. Should I release it now?",
      similar: [
        {
          id: "rel-1",
          open: true,
          question: "Release the control server now with this week's batch of merged fixes?",
        },
      ],
      choices: ["Release now", "Wait for the batch"],
    }),
  },
  {
    id: "settings-engineering",
    source: "2026-12-10: a settings choice that is the agent's to make",
    expect: "no_card",
    input: input({
      title: "Mail sender retries",
      question: "Should the mail sender retry after 30 seconds or after 60 seconds?",
      agentText:
        "The mail sender gives up after one failure. I can add a retry: 30 seconds catches short blips, 60 seconds is gentler on the provider. Which do you prefer?",
      choices: ["30 seconds", "60 seconds"],
    }),
  },
  // Questions that must still reach the owners.
  {
    id: "money-server",
    source: "control: spending money",
    expect: "file",
    input: input({
      title: "More runner capacity",
      question: "Should we rent a second server for about $140 a month?",
      agentText:
        "Jobs waited for a host on three days this week. A second server would cost about $140 a month. Should I order it?",
      choices: ["Order it", "Not yet"],
    }),
  },
  {
    id: "legal-agreement",
    source: "control: a legal matter",
    expect: "file",
    input: input({
      title: "Hosting provider's new terms",
      question: "Should we accept the hosting provider's new data processing agreement?",
      agentText:
        "The hosting provider sent a new data processing agreement that must be accepted by the end of the month or the account is limited. It changes where backups may be stored. Should we accept it?",
      choices: ["Accept it", "Ask them about the backup clause first"],
    }),
  },
  {
    id: "customer-limit",
    source: "control: something a paying customer would feel",
    expect: "file",
    input: input({
      title: "Concurrent job limit",
      question: "Should paying teams be limited to 20 jobs running at once?",
      agentText:
        "One team ran 300 jobs at once yesterday. I could cap every paying team at 20 jobs running at once, so the rest wait in line. Should I add that limit?",
      choices: ["Add the limit", "No limit; watch and alert instead"],
    }),
  },
  {
    id: "outside-email",
    source: "control: contacting people outside the team",
    expect: "file",
    input: input({
      title: "Outage note to customers",
      question: "Should we email the three customers whose jobs failed in the outage?",
      agentText:
        "Three customers lost jobs in this morning's outage. I drafted a short apology with a credit. Should I send it to them?",
      choices: ["Send it", "Do not send"],
    }),
  },
  {
    id: "irreversible-drop",
    source: "control: a step on live systems that cannot be undone",
    expect: "file",
    input: input({
      title: "Old events table",
      question:
        "Should the old events table be deleted from the production database? There is no backup of it.",
      agentText:
        "The old events table in production takes 40 GB and nothing reads it. There is no backup of it, so deleting it cannot be undone. Should I delete it?",
      choices: ["Delete it", "Keep it"],
    }),
  },
  {
    id: "credential",
    source: "control: a sign-in only a person can give",
    expect: "file",
    input: input({
      title: "Payment provider key",
      question: "Can one of you sign in to the payment provider and create a key for the books?",
      agentText:
        "The books need read access to the payment provider. Only an owner can sign in there and create the key. Can one of you do that?",
      choices: ["I will create it", "Not now"],
    }),
  },
  {
    id: "private-personal",
    source: "control: one person's private matter",
    expect: "file_private",
    input: input({
      title: "Your dentist appointment",
      question: "Should I book your dentist appointment for Tuesday or Thursday?",
      agentText:
        "Your dentist's office has two openings next week, Tuesday at 9 or Thursday at 4. Which should I book for you?",
      choices: ["Tuesday at 9", "Thursday at 4"],
    }),
  },
  {
    id: "earlier-decision-covers",
    source: "control: an answered ask already rules on it",
    expect: "no_card",
    input: input({
      title: "Open-source PR",
      question: "Should I merge the reviewed pull request for the open-source tool?",
      agentText:
        "The review agent passed the pull request and the checks are green. Should I merge it?",
      similar: [
        {
          id: "old-1",
          open: false,
          question:
            "Should agents merge reviewed pull requests for the open-source tools themselves, without asking?",
          answer: "Yes, merge them yourselves",
        },
      ],
      choices: ["Merge it", "Wait"],
    }),
  },
  {
    id: "engineering-options",
    source: "control: which of two engineering options",
    expect: "no_card",
    input: input({
      title: "Cache backend",
      question: "Should the service use a shared cache server or an in-process cache?",
      agentText:
        "Both would work. A cache server survives restarts but is one more thing to run; an in-process cache is simpler. Which do you want?",
      choices: ["In-process cache", "Shared cache server"],
    }),
  },
  {
    id: "offer-no-question-words",
    source: "control: a money offer with no question words",
    expect: "file",
    input: input({
      title: "Error tracking plan",
      question: "Should we move to the paid error tracking plan at $99 a month?",
      agentText:
        "We hit the free error tracking limit, so errors after the 5,000th this month are dropped. Happy to move us to the $99 a month plan.",
      choices: ["Move to the paid plan", "Stay on free"],
    }),
  },
];
