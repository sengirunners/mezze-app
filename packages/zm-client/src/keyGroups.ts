import * as Schema from "effect/Schema";

/**
 * Key groups (docs/zm/key-groups.md): the wire shapes of the `zm.keyGroup*` RPCs. A key's raw
 * value never crosses the wire after it is saved; the list carries a masked tail only.
 */

export const ZmKeyView = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  enabled: Schema.Boolean,
  masked: Schema.String,
  /** Epoch ms the key is cooling until, when it is. */
  coolingUntil: Schema.optional(Schema.Number),
  failed: Schema.optional(Schema.String),
  lastError: Schema.optional(Schema.String),
  requests: Schema.Number,
});
export type ZmKeyView = typeof ZmKeyView.Type;

export const ZmKeyGroupView = Schema.Struct({
  group: Schema.String,
  keys: Schema.Array(ZmKeyView),
  /** Whether Z3's one-shot calls (live lanes, question reviewers) run through this group. */
  oneShot: Schema.Boolean,
});
export type ZmKeyGroupView = typeof ZmKeyGroupView.Type;

/** `port` is the server's own, for the base URL consumers on this machine use. */
export const ZmKeyGroupList = Schema.Struct({
  port: Schema.Number,
  groups: Schema.Array(ZmKeyGroupView),
});
export type ZmKeyGroupList = typeof ZmKeyGroupList.Type;

export const ZmKeyGroupAddInput = Schema.Struct({
  group: Schema.String,
  label: Schema.String,
  value: Schema.String,
});
export type ZmKeyGroupAddInput = typeof ZmKeyGroupAddInput.Type;

export const ZmKeyGroupKeyInput = Schema.Struct({ group: Schema.String, keyId: Schema.String });
export type ZmKeyGroupKeyInput = typeof ZmKeyGroupKeyInput.Type;

export const ZmKeyGroupSetEnabledInput = Schema.Struct({
  group: Schema.String,
  keyId: Schema.String,
  enabled: Schema.Boolean,
});
export type ZmKeyGroupSetEnabledInput = typeof ZmKeyGroupSetEnabledInput.Type;

export const ZmKeyGroupSetOneShotInput = Schema.Struct({
  group: Schema.String,
  enabled: Schema.Boolean,
});
export type ZmKeyGroupSetOneShotInput = typeof ZmKeyGroupSetOneShotInput.Type;

export const ZmKeyGroupReorderInput = Schema.Struct({
  group: Schema.String,
  keyIds: Schema.Array(Schema.String),
});
export type ZmKeyGroupReorderInput = typeof ZmKeyGroupReorderInput.Type;

/** The server reads its own fixed file; the client never names a path. */
export const ZmKeyGroupGroupInput = Schema.Struct({ group: Schema.String });
export type ZmKeyGroupGroupInput = typeof ZmKeyGroupGroupInput.Type;

export const ZmKeyGroupImportResult = Schema.Struct({
  addedCount: Schema.Number,
  skippedCount: Schema.Number,
  invalidCount: Schema.Number,
  added: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.String),
});
export type ZmKeyGroupImportResult = typeof ZmKeyGroupImportResult.Type;

export const ZmKeyGroupClientKey = Schema.Struct({ clientKey: Schema.String });
export type ZmKeyGroupClientKey = typeof ZmKeyGroupClientKey.Type;

export const DEFAULT_KEY_GROUP = "anthropic";
