/**
 * The plain words Z3 shows its owners (docs/zm/ux-principles.md, rule 10). Nav labels, buttons and
 * state sentences take their strings from here, so one test covers them all. The checker below is a fixed lint
 * over our own strings and fixtures, syntax only. It never gates or rewrites agent text at runtime and
 * does not judge meaning; the Z3 judges do that.
 */

/** Rule 5: the most words a card face may show. Anything longer sits behind "More". */
export const FACE_WORD_LIMIT = 120;

/** Words banned on faces, buttons and nav labels. They may appear under "Details". */
export const BANNED_WORDS = [
  "key",
  "signed",
  "authority",
  "approver",
  "token",
  "environment",
  "backend",
  "host",
  "lease",
  "bead",
  "lane",
] as const;

/** The shapes banned besides single words: priority chips, UTC times, raw error text. */
const BANNED_SHAPES = ["priority", "utc", "rawError"] as const;

export type BannedTerm = (typeof BANNED_WORDS)[number] | (typeof BANNED_SHAPES)[number];

export const NAV = {
  home: "Home",
  chats: "Chats",
  work: "Work",
  automations: "Automations",
  people: "People & machines",
  signIns: "Sign-ins & secrets",
  settings: "Settings",
  aiAccount: "AI account",
  sharedAiAccounts: "Shared AI accounts",
} as const;

export const HOME = {
  needsYou: "Needs you",
  wentWrong: "Went wrong",
  happenedWithoutYou: "Happened without you",
  allCaughtUp: "All caught up",
  waitingOn: (person: string) => `Waiting on ${person}`,
  working: (count: number) =>
    `${count} ${count === 1 ? "agent" : "agents"} working. Nothing needs you.`,
  everything: "Everything",
} as const;

/** Team chat > Updates: what it is for, and where zm's own notices went. */
export const UPDATES_FEED = {
  purpose:
    "What agents and jobs report back. Nothing here waits on you; decisions are in Decisions.",
  empty: "Agents' reports to you or to everyone on a project show here.",
  notices: (count: number) => `${count} ${count === 1 ? "notice" : "notices"} from zm`,
  noticesWhy:
    "What zm did with approvals, sign-ins, held cards and machine checks. Nothing here waits on you.",
  earlier: (count: number) => `+${count} earlier`,
} as const;

export const CARD = {
  more: "More",
  details: "Details",
  undo: "Undo",
  notNow: "Not now",
  askQuestion: "Ask a question",
  ownWords: "Answer in my own words",
  looksRight: "Looks right",
  somethingWrong: "Something's wrong",
  tryAgain: "Try again",
  dontRunIt: "Don't run it",
  tellAgent: "Tell the agent",
  pauseIt: "Pause it",
  askedByAgents: (count: number) => `Asked by ${count} ${count === 1 ? "agent" : "agents"}`,
  openSite: (domain: string) => `Open ${domain}`,
  didIt: "I did it",
  checkAgain: "Check again",
  imStuck: "Need more context",
  stuckNote: "What do you need to know? (optional)",
  cancelStep: "Cancel",
  cancelStepConfirm: "Cancel it: the agent stops",
  keepStep: "Keep it",
} as const;

/** What a decision's yes leads to: a badge label and a one-line explanation per kind. */
export const CARD_KIND = {
  yoursLabel: "You do it",
  yoursHint: "You'll need to do something yourself, on the service's own site.",
  agentLabel: "Agent does it",
  agentHint: "Your yes hands the work to an agent or a machine.",
  choiceLabel: "Your call",
  choiceHint: "Your answer goes back to the agent that asked.",
} as const;

/** One sentence per card state (docs/zm/ux-principles.md rule 7). Times are local and relative. */
const bare = (text: string) => text.trim().replace(/[.!?]+$/, "");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const STATE = {
  notChecked: "zm could not check this card.",
  sending: (what: string, seconds: number) => `Sending '${what}' in ${seconds} s`,
  working: (since: string) => `Working on it since ${since}.`,
  workingNow: "Working on it.",
  handedOver: "The first try stalled. A new agent has it.",
  checking: "Checking…",
  stuck: "You asked for more context. The agent that asked was told.",
  notSeenYet: "Not seen yet.",
  yourStep: (what: string, minutes: number) =>
    `Your part, about ${minutes === 1 ? "a minute" : `${minutes} minutes`}: ${bare(what)}.`,
  yourStepUntimed: (what: string) => `Your part: ${bare(what)}.`,
  done: (proof: string) => `Done: ${bare(proof)}.`,
  doneChecked: "Done. Its check passed.",
  ranNotChecked: "It ran. Nobody has checked the result.",
  objected: "You said something's wrong.",
  confirmed: "You said it looks right.",
  didNotHappenUnexplained: "It did not happen. Details has zm's own words.",
  didNotHappen: (why: string, next: string) => `${bare(why)}. ${capital(bare(next))}.`,
  didNotHappenBare: "It did not happen.",
  saidYes: (at: string) => `You said yes at ${at}. Waiting on the agent.`,
  saidYesNow: "You said yes. Waiting on the agent.",
  withdrawn: "No longer needed.",
  answeredElsewhere: (person: string, choice: string) => `${person} chose '${choice}'.`,
} as const;

const WORD_SPLIT = /[^a-z0-9]+/;
const PRIORITY = /^p[0-4]$/;
// An ISO timestamp, or a clock time ending in Z, UTC or GMT.
const UTC_TIME = /\d{4}-\d{2}-\d{2}[ t]\d{2}:\d{2}|\d{1,2}:\d{2}(:\d{2})?\s*(z|utc|gmt)\b/;
// Syntax of raw errors, not their meaning: a named error class before a colon, `fatal:` at a line
// start, a stack frame, an errno code, an HTTP error status line, a JSON object.
const RAW_ERROR = new RegExp(
  [
    String.raw`\b[A-Z]\w*(Error|Exception):|\bError:`,
    String.raw`^\s*(FATAL|ERROR|PANIC|[Ff]atal|[Ee]rror|[Pp]anic|Traceback \(most recent call last\)):?`,
    String.raw`^\s*at (async |new )?\S+ \(.+:\d+:\d+\)`,
    String.raw`^\s*at [^\s\d]\S*:\d+:\d+`,
    String.raw`\bE(CONNREFUSED|CONNRESET|NOENT|ACCES|PERM|TIMEDOUT|ADDRINUSE|PIPE|NOTFOUND|EXIST|NOSPC|HOSTUNREACH|MFILE|ISDIR|AI_AGAIN)\b`,
    String.raw`\b[45]\d\d (Internal Server Error|Bad Gateway|Bad Request|Too Many Requests|Not Found|Service Unavailable|Forbidden|Unauthorized|Gateway Timeout)`,
    String.raw`\{\s*"[\w-]+"\s*:`,
  ].join("|"),
  "m",
);

function matchesWord(token: string, word: string): boolean {
  if (token === word || token === `${word}s`) return true;
  return word.endsWith("y") && token === `${word.slice(0, -1)}ies`;
}

/** The banned terms `text` uses, each once, in the order the list gives them. Empty means clean. */
export function bannedTermsIn(text: string): ReadonlyArray<BannedTerm> {
  const lower = text.toLowerCase();
  const tokens = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(WORD_SPLIT)
    .filter(Boolean);
  const found: Array<BannedTerm> = BANNED_WORDS.filter((word) =>
    tokens.some((token) => matchesWord(token, word)),
  );
  if (tokens.some((token) => PRIORITY.test(token))) found.push("priority");
  if (tokens.includes("utc") || tokens.includes("gmt") || UTC_TIME.test(lower)) found.push("utc");
  if (RAW_ERROR.test(text)) found.push("rawError");
  return found;
}

/** Words in a card face, for the 120-word budget. */
export function faceWordCount(face: string): number {
  return face.split(/\s+/).filter(Boolean).length;
}
