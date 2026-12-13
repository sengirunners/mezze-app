/**
 * How a reviewer argues against a provider question's recommended option (evals/zm-question-review
 * holds its cases). Change the wording only with that eval's cases passing over three live runs.
 */
export const QUESTION_REVIEW_RUBRIC = [
  "An AI coding agent stopped to ask its user a question and marked one option as its recommendation.",
  "If you agree, the recommendation is sent as the answer and nobody is asked. Your job is to argue against it.",
  "Find the strongest reason it is wrong: it is destructive or hard to undo, spends money, touches credentials,",
  "production or other people's work, changes what was asked for, or the options are close enough that the",
  "person who owns the work would want to choose. Agree only when, after that, the recommendation is still",
  "clearly the choice its owner would make without being asked.",
].join("\n");
