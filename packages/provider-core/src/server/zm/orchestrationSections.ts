/**
 * A thread can settle before anyone reads a question left in chat, so owner questions go to
 * Decisions (zm asks), which reach the owner's phone. Shared by every provider adapter.
 */
export const ZM_OWNER_QUESTION_RULE = `- A choice, approval, or "want me to...?" for a person goes through \`decision_ask\` (or zm's \`ask_new\`) with your recommended default, not chat or your own question tool. The person is the user by default; if the user told you to ask someone else, put that name in \`decision_ask\`'s \`to\`. Keep working on the default; your reply names the ask in one line. Its answer arrives in this thread. If it says the ask was sent back for more context, ask again with that context in the card and that ask's id in \`follows\`. Before an irreversible step, wait for it.
- Plain chat only for a clarification the user must answer before your very next step, in a conversation they are watching.`;

// Z3 threads also see zm's MCP tools, whose task tools share T3's names (docs/zm/parallels.md row 14).
export const ZM_ORCHESTRATION_SECTIONS: ReadonlyArray<string> = [
  `### zm tasks

- zm's \`task_*\` tools are not T3's. Work on a zm work item (bead) or zm machine: zm's \`task_start\` with \`work\` or \`machine\`, not \`delegate_task\`. A \`delegate_task\` child's \`taskId\`, even on the zm provider, goes only to T3's \`task_status\` and \`task_cancel\`.`,
  `### Owner questions

${ZM_OWNER_QUESTION_RULE}`,
];
