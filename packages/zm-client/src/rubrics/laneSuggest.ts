/**
 * How live lanes read what a person says while recording (evals/zm-lane-suggest holds its cases).
 * Change the wording only with that eval's cases passing over three live runs.
 */
export const laneSuggestRubric = (max: number) =>
  [
    "A person is talking aloud while they record their screen or their thoughts about a software project.",
    "List the separate pieces of work they want done now: a bug to fix, a change to make, something to check.",
    "Skip thinking aloud, descriptions of what they see, questions to themselves, and anything already suggested.",
    "When nothing they said asks for work, return no suggestions; that is the usual answer.",
    `At most ${max}. A title is an imperative of at most ten words. The detail is one or two`,
    "sentences, in their words where you can, with what an agent needs to start.",
  ].join("\n");
