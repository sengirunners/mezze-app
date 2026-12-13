// oxlint-disable effecttsgo/node-builtin-import -- joins the store path the same way askThreads.ts does.
/**
 * A person's Team chat reply to an agent's report reaches that agent: a live session reads it as
 * zm mail, and an ended one whose T3 thread is here gets it as a new turn in that thread, which
 * resumes it. The thread comes from the session's `runtime_id`, as for ask answers; see
 * docs/zm/questions.md.
 */
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type { AskDelivery } from "./askThreads.ts";
import { sessionMachine } from "./decisions.ts";
import { ZmError, type ZmMail } from "./schema.ts";

const ReplyStore = Schema.Struct({
  v: Schema.Literal(1),
  /** Reply mail id → the thread and message still to send; removed once sent or gone. */
  pending: Schema.Record(
    Schema.String,
    Schema.Struct({ threadId: Schema.String, text: Schema.String }),
  ),
});
type ReplyStore = typeof ReplyStore.Type;

export const reportReplyStorePath = (home: string) =>
  NodePath.join(NodePath.resolve(home), "zm", "report-replies.json");

/** Where a reply went beyond zm mail: read live, sent into the thread, or the mail alone. */
export type ReplyRoute = "live" | "thread" | "mailbox";

export interface ReportRepliesOptions {
  readonly home: string;
  /** zm's state for a session (`zm session show`); fails when zm cannot show it. */
  readonly sessionState: (address: string) => Effect.Effect<string | undefined, ZmError>;
  /** The T3 thread here whose provider thread is this session's. */
  readonly threadOfSession: (address: string) => Effect.Effect<string | undefined>;
  /** Idempotent per reply id (a stable command id), so a retry never sends twice. */
  readonly deliver: (input: {
    readonly replyId: string;
    readonly threadId: string;
    readonly text: string;
  }) => Effect.Effect<AskDelivery, ZmError>;
}

/** The turn a reply becomes in the agent's thread: data from Team chat, not new orders. */
export function replyMessage(input: { readonly report: ZmMail; readonly reply: ZmMail }): string {
  const { report, reply } = input;
  const where = report.to === "owners" ? "Team chat #agents" : "Team chat";
  return [
    `${reply.from} replied in ${where} to your ${report.kind === "report" ? "report" : "message"} ${report.id} ("${report.body.split("\n", 1)[0]}"):`,
    reply.body,
    `It is also in your zm mail as ${reply.id}; answer with zm reply ${reply.id} if they asked something. Do only what they asked.`,
  ].join("\n\n");
}

export const makeReportReplies = Effect.fn("zm.makeReportReplies")(function* (
  options: ReportRepliesOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = reportReplyStorePath(options.home);
  const lock = yield* Semaphore.make(1);
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ReplyStore));
  const encode = Schema.encodeEffect(Schema.fromJsonString(ReplyStore));
  const fileError = (cause: { readonly message: string }) =>
    new ZmError({
      reason: "command_failed",
      message: `Mezze's report reply file: ${cause.message}`,
    });

  const load = Effect.fn("zm.reportReplies.load")(function* () {
    if (!(yield* fs.exists(path))) return { v: 1 as const, pending: {} };
    // A file this version cannot read starts empty rather than failing every reply.
    return yield* decode(yield* fs.readFileString(path)).pipe(
      Effect.orElseSucceed((): ReplyStore => ({ v: 1, pending: {} })),
    );
  }, Effect.mapError(fileError));

  const save = Effect.fn("zm.reportReplies.save")(function* (store: ReplyStore) {
    const temp = `${path}.${process.pid}.tmp`;
    yield* fs.makeDirectory(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(temp, `${yield* encode(store)}\n`, { mode: 0o600 });
    yield* fs.rename(temp, path);
  }, Effect.mapError(fileError));

  /** Sends each pending reply; one that fails stays for the next look. */
  const flush = Effect.fn("zm.reportReplies.flush")(function* () {
    const left = new Map(Object.entries((yield* load()).pending));
    for (const [replyId, { threadId, text }] of left) {
      const outcome = yield* options.deliver({ replyId, threadId, text }).pipe(
        Effect.catchTags({
          ZmError: (error) =>
            Effect.logWarning("zm reply: sending to the agent's thread failed", {
              replyId,
              threadId,
              error: error.message,
            }).pipe(Effect.as(undefined)),
        }),
      );
      if (outcome === undefined) continue;
      if (outcome === "gone") {
        yield* Effect.logInfo("zm reply: the agent's thread is gone; the reply stays in zm mail", {
          replyId,
          threadId,
        });
      }
      left.delete(replyId);
      yield* save({ v: 1, pending: Object.fromEntries(left) });
    }
  });

  const send = Effect.fn("zm.reportReplies.send")(function* (input: {
    readonly report: ZmMail;
    readonly reply: ZmMail;
  }) {
    const from = input.report.from;
    if (sessionMachine(from) === undefined) return "mailbox" as const;
    // Only zm's word that the session ended sends it on: a live agent already has the mail.
    const state = yield* options.sessionState(from).pipe(Effect.orElseSucceed(() => null));
    if (state === null || state === undefined) return "mailbox" as const;
    if (state !== "ended") return "live" as const;
    const threadId = yield* options.threadOfSession(from);
    if (threadId === undefined) return "mailbox" as const;
    const store = yield* load();
    yield* save({
      ...store,
      pending: { ...store.pending, [input.reply.id]: { threadId, text: replyMessage(input) } },
    });
    yield* flush();
    return "thread" as const;
  });

  return {
    /** After `zm reply` stored the reply: sends it on to the report's agent when it has ended. */
    send: (input: { readonly report: ZmMail; readonly reply: ZmMail }) =>
      lock.withPermits(1)(send(input)),
    tick: () => lock.withPermits(1)(flush()),
    /**
     * Whether a reply could resume this sender's thread: `here` when this Z3 has it, `elsewhere`
     * when the session ran on another machine, so only that machine's Z3 could.
     */
    resume: Effect.fn("zm.reportReplies.resume")(function* (
      address: string,
      machine: string | undefined,
    ) {
      const of = sessionMachine(address);
      if (of === undefined) return undefined;
      if (machine !== undefined && of !== machine) return "elsewhere" as const;
      return (yield* options.threadOfSession(address)) === undefined
        ? undefined
        : ("here" as const);
    }),
  };
});

export type ReportReplies = Effect.Success<ReturnType<typeof makeReportReplies>>;

// The server builds one per Z3 home at boot; the RPC handlers, built per connection, read it.
const repliesByHome = new Map<string, Pick<ReportReplies, "send" | "resume">>();

export const registerReportReplies = (
  home: string,
  replies: Pick<ReportReplies, "send" | "resume">,
) => {
  repliesByHome.set(NodePath.resolve(home), replies);
};

export const reportRepliesFor = (home: string) => repliesByHome.get(NodePath.resolve(home));
