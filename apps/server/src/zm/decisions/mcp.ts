// oxlint-disable effecttsgo/node-builtin-import -- hashes the default topic as providerQuestions.ts does.
/**
 * `decision_ask`: any provider's agent asks its owner through Decisions (a zm ask), the path Z3's
 * provider questions take, and the answer comes back into the asking thread. See
 * docs/zm/questions.md.
 */
import * as NodeCrypto from "node:crypto";

import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { askThreadsFor } from "@t3tools/zm-client/askThreads";
import { askDeepLink, isSentBack } from "@t3tools/zm-client/decisions";
import { refusedCardText } from "@t3tools/zm-client/providerQuestions";
import type { ZmError } from "@t3tools/zm-client/schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadAsks from "../threadAsks.ts";

const KEYS = ["a", "b", "c", "d"] as const;
const Line = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1900));

const DecisionAskTool = Tool.make("decision_ask", {
  description:
    "Ask a person to decide, through Decisions: a card that reaches their phone and survives this thread settling. It goes to the person this Z3 works for (zm's `me`); if the user told you to ask someone else, put that name in `to`. The answer says who answered: if it was not the person the card was for, hold any step that cannot be undone until that person confirms. Returns at once; keep working on `recommend` and name the ask in one line in your reply. The answer arrives in this thread as a message. Plain words only: zm refuses card text with ids, hashes or paths. The reader may know nothing of this thread, so fill `context` and `background` so the card decides alone.",
  parameters: Schema.Struct({
    question: Line.annotate({ description: "The question, in one line." }),
    context: Line.annotate({
      description:
        "What the thing is and what it is for, explained like the reader is 15. Name the subject in full; never assume they know it.",
    }),
    choices: Schema.Array(
      Schema.Struct({
        label: Line,
        pros: Schema.optional(Line),
        cons: Schema.optional(Line),
      }),
    )
      .check(Schema.isMinLength(2), Schema.isMaxLength(4))
      .annotate({ description: "2 to 4 choices; they become a, b, c, d." }),
    recommend: Schema.Literals(KEYS).annotate({ description: "The choice you would pick." }),
    why: Line.annotate({ description: "What the recommendation does, good and bad." }),
    background: Schema.optional(Line).annotate({
      description:
        "What was tried so far, and what happens if nobody answers. Fill it; zm may refuse a thin card.",
    }),
    searched: Schema.optional(Line).annotate({
      description:
        "What you checked before asking, and what you found, in at least a few words. zm refuses a card without it, so always fill it.",
    }),
    to: Schema.optional(Line).annotate({
      description:
        "Who the card is for: a person's name exactly as the user said it, never a guess. Leave it out unless the user named someone: the card then goes to the person this Z3 works for (zm's `me`; when zm knows no such person, the work item's owner label, else the project's owners). `owners` sends it to the project's owners even when the work item names one owner, and the first of them to answer decides.",
    }),
    title: Schema.optional(Line).annotate({ description: "A short headline." }),
    work: Schema.optional(Line).annotate({
      description: "The zm work item it is about; default: the one this thread holds.",
    }),
    topic: Schema.optional(Line).annotate({
      description: "Distinguishes several asks on one work item.",
    }),
    follows: Schema.optional(Line).annotate({
      description:
        "The id of an ask a person sent back for more context. Pass it when you ask again: the new card quotes their note. Put what they asked for in `context`.",
    }),
  }),
  success: Schema.Struct({ askId: Schema.String, note: Schema.String }),
  failure: OrchestratorMcpFailure,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Ask a person to decide")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ZmDecisionsToolkit = Toolkit.make(DecisionAskTool);

const choiceArg = (choice: {
  readonly label: string;
  readonly pros?: string | undefined;
  readonly cons?: string | undefined;
}) =>
  [choice.label, choice.pros ?? "", choice.cons ?? ""]
    .map((part) => part.replaceAll("|", "/"))
    .join(" | ");

/**
 * A topic per thread, question and recipient, so a retry finds its ask and two threads never share
 * one. An ask that follows a sent-back one is the next in that chain: its topic carries the id it
 * follows, so asking the same question again is no repeat.
 */
export const defaultTopic = (threadId: string, question: string, to?: string, follows?: string) =>
  `decision-${NodeCrypto.createHash("sha256")
    .update(
      `${threadId}\0${question}${to ? `\0${to}` : ""}${follows ? `\0follows\0${follows}` : ""}`,
    )
    .digest("hex")
    .slice(0, 32)}`;

const QUOTE_MAX = 300;

/** The card's first words when it follows a sent-back ask: what the person said was missing. */
const quoteNote = (note: string) => {
  const text = note.replace(/\s+/g, " ").trim();
  return `You asked: "${text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1)}…` : text}" `;
};

const failure = (error: ZmError) =>
  new OrchestratorMcpFailure({
    code: refusedCardText(error) ? "invalid_request" : "orchestration_error",
    message: `zm filing was not confirmed: ${error.message}`,
  });

export const layer = McpToolAccess.toLayer(
  ZmDecisionsToolkit,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const { newAsk, showAsk } = yield* ThreadAsks.make();
    return {
      decision_ask: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
            Effect.flatMap((invocation) =>
              McpInvocationContext.requireThreadScope(invocation, "decision_ask"),
            ),
          );
          const threadId = scope.thread.threadId;
          const followed = input.follows ? yield* showAsk(threadId, input.follows) : undefined;
          if (input.follows && (followed === undefined || !isSentBack(followed))) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `\`follows\` takes the id of an ask a person sent back for more context; ${input.follows} is not one. Leave it out for a new question.`,
            });
          }
          const file = (context: string) =>
            newAsk({
              threadId,
              priority: 2,
              work: input.work,
              ask: {
                topic:
                  input.topic ?? defaultTopic(threadId, input.question, input.to, input.follows),
                question: input.question,
                title: input.title ?? input.question,
                context,
                choices: input.choices.map(choiceArg),
                recommend: input.recommend,
                why: input.why,
                ...(input.searched ? { searched: input.searched } : {}),
                ...(input.background ? { background: input.background } : {}),
                // No `to`: the person this work is for, never every owner by accident (zm-u86y).
                ...(input.to === undefined || input.to.trim().toLowerCase() === ThreadAsks.OWNER_ME
                  ? { to: ThreadAsks.OWNER_ME }
                  : input.to.trim().toLowerCase() === "owners"
                    ? { to: "owners" as const }
                    : { owner: input.to }),
              },
            });
          // zm refuses card text with ids, paths or too many words, and the person's note is
          // theirs to word: without the quote the card still goes, and the agent is told.
          const { ask, quoted } = yield* (
            followed
              ? file(`${quoteNote(followed.decision?.text ?? "")}${input.context}`).pipe(
                  Effect.map((ask) => ({ ask, quoted: true })),
                  Effect.catchIf(
                    (error) =>
                      error.reason === "command_failed" &&
                      /^zm ask exited \d+: (?:zm: )?(?:a person reads this card|single lines without reserved)/.test(
                        error.message,
                      ),
                    () => file(input.context).pipe(Effect.map((ask) => ({ ask, quoted: false }))),
                  ),
                )
              : file(input.context).pipe(Effect.map((ask) => ({ ask, quoted: false })))
          ).pipe(Effect.mapError(failure));
          const returns = askThreadsFor(config.baseDir);
          const linked =
            returns &&
            (yield* returns
              .link(ask.id, threadId)
              .pipe(
                Effect.retry({ times: 2, schedule: Schedule.spaced("100 millis") }),
                Effect.isSuccess,
              ));
          if (!linked) {
            return {
              askId: ask.id,
              note: `Ask filed. Return delivery to this thread is unconfirmed. Check the existing card in the filing project with zm ask show ${ask.id}, or open ${askDeepLink(scope.environmentId, ask.id)} on mobile. Do not file it again.`,
            };
          }
          return {
            askId: ask.id,
            note: `Asked.${followed && !quoted ? " zm would not take their note on the card, so it is not quoted: say what they asked about in your reply." : ""} Keep working on your recommended default and name the ask in one line in your reply; the return link to this thread is saved.`,
          };
        }),
      ),
    };
  }),
);
