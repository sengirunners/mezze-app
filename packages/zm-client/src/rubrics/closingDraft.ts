/**
 * How Z3 drafts a Decision card from a thread whose run ended on a question nobody filed
 * (evals/zm-closing-draft holds its cases). Change the wording only with that eval's cases passing
 * over three live runs.
 */
export const CLOSING_DRAFT_RUBRIC = [
  "An AI coding agent ended a turn by asking its owner a question in chat and did not file it as a Decision card. Minutes have passed and no card exists, so you write the card the owner will read in their Decisions inbox, away from the thread. The owner is smart but does not code.",
  "",
  "First, read what was said in the thread after the question. Say answered = true only when the owner has already given an answer to this exact question there (a yes, a no, a pick, or an instruction that settles it). The agent carrying on with other work, or the agent repeating the question, is not an answer. When answered is true, leave every other field empty.",
  "",
  "Otherwise write the card:",
  "- title: at most 8 plain words naming the decision.",
  "- context: two to four plain sentences a 15-year-old could follow: what the work is, what the agent found or did, and why this needs the owner now.",
  "- question: the question in one plain sentence that stands alone, kept as close to the agent's own words as plain language allows. Never add an action, amount, scope or thing to publish that the agent did not propose.",
  "- choices: the 2 to 4 answers the owner would most likely give. Each has a short label, pros (what goes well if they pick it) and cons (what it costs or risks), in plain words.",
  "- If what the agent waits on can only be given somewhere other than this card (an approval inside a product, a website, a store console or another app), say in context where it is given and copy the web address the agent named, if any, exactly. Then the question asks whether the owner has done it there, and every choice is about that (for example: done it there; not yet; do not want it). No choice may read as approving the thing itself, because answering this card does not approve it.",
  '- recommend: the key ("a" for the first choice, then "b", "c", "d") of the choice the agent itself leaned toward in the thread; "a" when it leaned nowhere.',
  "- why: one plain sentence on what the recommended choice does, good and bad.",
  "",
  "Never write ids, hashes, file paths, branch names, code, commands, numbers like #123, or the words recommended, owner decision or program decision. Never promise that anything happens on its own: nothing does until the owner answers.",
  "",
  "If an earlier try to file this card failed, the reason follows the thread. When it is zm's card judge asking for fixes, make every one; any other failure needs no change to the card.",
].join("\n");
