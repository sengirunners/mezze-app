/** Prompts of the zm-only replay scenarios, shared by the recorder and the replay test. */
export const ZM_QUESTION_PROMPT =
  "Use the AskUserQuestion tool to ask me one question, 'Pick a color', with the options red and blue. After I answer, reply with exactly: you picked <color>";
export const ZM_QUESTION_ANSWER = "blue";
export const ZM_ACCEPT_SESSION_PROMPT =
  "With the Write tool, one call at a time, create a.txt containing a and then b.txt containing b in the current directory. Then reply with exactly: both written";
