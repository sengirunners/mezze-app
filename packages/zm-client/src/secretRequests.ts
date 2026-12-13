import * as Schema from "effect/Schema";

/**
 * A secret an agent in one of this machine's threads is waiting for the owner to paste. Only
 * what a card shows: the owner answers through T3's own secret request RPC with
 * `threadId` and `turnItemId`, and no value ever passes through here.
 */
export const ZmSecretRequest = Schema.Struct({
  threadId: Schema.String,
  turnItemId: Schema.String,
  projectId: Schema.String,
  threadTitle: Schema.String,
  label: Schema.String,
  reason: Schema.String,
  url: Schema.optional(Schema.String),
  placeholder: Schema.optional(Schema.String),
  /** `file`: the value goes to an owner-only file the agent's own shell reads. */
  delivery: Schema.optional(Schema.Literal("file")),
  /** ISO time the agent asked. */
  askedAt: Schema.String,
});
export type ZmSecretRequest = typeof ZmSecretRequest.Type;

/** This machine's waiting secret requests across every thread, newest first. */
export const ZmSecretRequestList = Schema.Struct({
  requests: Schema.Array(ZmSecretRequest),
});
export type ZmSecretRequestList = typeof ZmSecretRequestList.Type;
