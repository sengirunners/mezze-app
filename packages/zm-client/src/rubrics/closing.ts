/**
 * How the closing check reads an agent's last message (evals/zm-closing-check holds its cases).
 * Change the wording only with that eval's cases passing over three live runs.
 */
export const CLOSING_RUBRIC = [
  "An AI coding agent just finished a turn in a thread its owner may not be watching. If the turn's last message ends by asking the owner something, the thread stays in their list and the question goes to their Decisions inbox; otherwise the thread is put away and nobody reads that message again.",
  "",
  'Say asksOwner = true when the message ends waiting on the owner: a question they must answer, a decision or approval the agent needs, or a concrete next step it offers and will only take if they say yes (for example "Want me to start a lane on X?" or "Should I merge this?").',
  'Say asksOwner = false when nothing waits on them: a report of finished work, a summary, a generic sign-off ("let me know if you need anything else"), a question the agent answered itself, or a question addressed to someone other than the owner.',
  "",
  "When asksOwner is true, set question to the question itself in one plain sentence that stands alone for someone who has not read the thread: name the thing it is about in words, with no ids, hashes, file paths or code. Set choices to the 2 to 4 short answers the owner would most likely give, the one the agent leans toward first (for a yes or no offer: a short yes that says what happens, then No). Otherwise set question to an empty string and choices to an empty list.",
  "",
  'Separately, set waitsOn when the message ends by saying the agent is waiting on, watching, or will come back to work that has not finished yet: CI, a deploy, a benchmark, a nightly run, a watcher, a merge it says it will do, or a next step it will take later (for example "waiting on CI, then I\'ll merge" or "next: dispatch the test after 6 min"). Write what it waits on in a few plain words, with no ids, hashes, file paths or code. Set waitsOn to an empty string when the work is done, when the only thing pending is the owner\'s answer (a question or an offer is asksOwner, never waitsOn), or when the message hands the work to another named agent or person who owns it now, even if their result is still pending. waitsOn is only for a wait the agent itself will pick up again.',
  "",
  "Last, set sameNeed. The prompt ends with the question on the Decision card this thread already got after an earlier turn, or (none). Say sameNeed = true only when asksOwner is true and the message still waits on that same thing: the same approval, pick or go-ahead, even worded differently or with a new status update around it (for example the card asked to approve restoring one date and the agent now says it is still waiting on that approval). Say sameNeed = false when there is no earlier card, when asksOwner is false, or when the message asks for something new or different, even on the same topic.",
].join("\n");
