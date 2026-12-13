/**
 * zm's automation records (SPEC 18.6) through this machine's zm daemon: the home's reads and its
 * writes under the home rule, and the home claim. Bodies can hold prompts, so a decode error
 * never quotes one. zm refuses a write (403) from a process inside an agent session.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  isNoRoute,
  type SocketAnswer,
  withProject,
  zmAnswerData,
  zmAnswerDetail,
  zmSocketRequest,
} from "./approver.ts";
import type { FeedPost, RunsPost } from "./deskBlocks.ts";
import { ZmError } from "./schema.ts";

/**
 * One typed setting (zm's AutomationSetting): `type` is string, number, boolean or enum, and
 * `options` an enum's values. A type or key zm adds later is kept as it came.
 */
export const AutomationSetting = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    value: Schema.Unknown,
    options: Schema.optionalKey(Schema.Array(Schema.String)),
    help: Schema.optionalKey(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
export type AutomationSetting = typeof AutomationSetting.Type;
const AutomationSettings = Schema.Record(Schema.String, AutomationSetting);

/** The parts of a record a definition is made of; the rest zm keeps. */
export const AutomationRecordContent = Schema.Struct({
  name: Schema.String,
  enabled: Schema.Boolean,
  owner: Schema.NullOr(Schema.String),
  fields: Schema.Record(Schema.String, Schema.Unknown),
  body: Schema.String,
  /** Left out when the record has none, so a record without settings reads as it always did. */
  settings: Schema.optionalKey(AutomationSettings),
});
export type AutomationRecordContent = typeof AutomationRecordContent.Type;

const RecordEnvelope = Schema.Struct({
  id: Schema.String,
  project: Schema.String,
  area: Schema.optionalKey(Schema.String),
  kind: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  resume_rev: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  owner: Schema.optionalKey(Schema.NullOr(Schema.String)),
  home: Schema.String,
  task_id: Schema.String,
  rev: Schema.Number,
  created: Schema.String,
  updated: Schema.String,
  updated_by: Schema.optionalKey(Schema.String),
  deleted: Schema.optionalKey(Schema.NullOr(Schema.String)),
  health: Schema.optionalKey(Schema.Unknown),
  /** The record's `fields.desk`, once zm lifts it into the list (zm-7amz.5.1). */
  desk: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Whether the job's runs and blocks are shared; zm adds it to every envelope (zm-7amz.5.4). */
  sharing: Schema.optionalKey(
    Schema.Struct({
      state: Schema.String,
      by: Schema.optionalKey(Schema.String),
      at: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type ZmAutomationEnvelope = typeof RecordEnvelope.Type;

export const ZmAutomationRecord = Schema.Struct({
  ...RecordEnvelope.fields,
  fields: Schema.Record(Schema.String, Schema.Unknown),
  body: Schema.String,
  // Go writes an empty map as null when it is not left out.
  settings: Schema.optionalKey(Schema.NullOr(AutomationSettings)),
});
export type ZmAutomationRecord = typeof ZmAutomationRecord.Type;

/** A record's definition as Z3 compares it: zm leaves out an empty owner. */
export const contentOf = (record: ZmAutomationRecord): AutomationRecordContent => ({
  name: record.name,
  enabled: record.enabled,
  owner: record.owner ?? null,
  fields: record.fields,
  body: record.body,
  ...(record.settings == null || Object.keys(record.settings).length === 0
    ? {}
    : { settings: record.settings }),
});

// Go encodes an empty slice as null.
const ListAnswer = Schema.Struct({
  automations: Schema.NullOr(Schema.Array(RecordEnvelope)),
  holder: Schema.optionalKey(Schema.NullOr(Schema.String)),
  truncated: Schema.optionalKey(Schema.Boolean),
});
const DeskAnswer = Schema.Struct({
  automations: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        ...RecordEnvelope.fields,
        /** A plain job title and whether its blocks head the desk page; older zm omits both. */
        title: Schema.optionalKey(Schema.NullOr(Schema.String)),
        header: Schema.optionalKey(Schema.Boolean),
        runs: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))),
        blocks: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
      }),
    ),
  ),
  truncated: Schema.optionalKey(Schema.Boolean),
});
const HistoryAnswer = Schema.Struct({
  revisions: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        rev: Schema.Number,
        updated: Schema.String,
        updated_by: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
const FeedAnswer = Schema.Struct({
  blocks: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
});
const decodeFeedAnswer = Schema.decodeUnknownOption(FeedAnswer);
const decodeUnshareAnswer = Schema.decodeUnknownOption(
  Schema.Struct({
    sharing: Schema.optionalKey(Schema.Struct({ at: Schema.optionalKey(Schema.String) })),
  }),
);
const HomeClaim = Schema.Struct({
  home: Schema.String,
  install: Schema.String,
  store: Schema.String,
  path: Schema.optionalKey(Schema.String),
  claimed: Schema.optionalKey(Schema.String),
  updated: Schema.optionalKey(Schema.String),
  last_health: Schema.optionalKey(Schema.String),
  wanted: Schema.optionalKey(
    Schema.Struct({
      install: Schema.String,
      store: Schema.String,
      path: Schema.optionalKey(Schema.String),
      first: Schema.String,
    }),
  ),
});
export type ZmAutomationHome = typeof HomeClaim.Type;
const HomesAnswer = Schema.Struct({ homes: Schema.NullOr(Schema.Array(HomeClaim)) });

export const NO_AUTOMATION_RECORDS = "This zm version has no automation records. Update zm.";

/** What the home sends to create a record: its task's content, under its own task id. */
export interface ZmAutomationCreate extends AutomationRecordContent {
  readonly project: string;
  readonly area?: string | undefined;
  readonly home: string;
  readonly taskId: string;
  readonly install: string;
}

/**
 * A change to a record: top-level keys replace, `fields` and `settings` are JSON merge patches
 * (RFC 7396), and `rev` is the revision it was made from.
 */
export interface ZmAutomationPatch {
  readonly rev: number;
  readonly install: string;
  readonly name?: string;
  readonly enabled?: boolean;
  readonly owner?: string | null;
  readonly body?: string;
  readonly fields?: Readonly<Record<string, unknown>>;
  /** `fields` is the whole new value, replacing rather than merging (it holds a null). */
  readonly replaceFields?: true;
  /** A JSON merge patch over `settings`: a key set to null removes that setting. */
  readonly settings?: Readonly<Record<string, unknown>>;
}

/** What the home last saw of a record's task (`PUT /v0/automations/{id}/health`). */
export interface ZmAutomationHealth {
  readonly install: string;
  readonly state: "healthy" | "degraded" | "paused" | "unapplied" | "conflict";
  readonly applied_rev: number;
  /** At most 300 bytes. */
  readonly apply_error?: string;
  readonly failure_streak?: number;
  readonly secret?: "none" | "set" | "missing";
  readonly hook_changed?: boolean;
  readonly last_run_at?: string;
  readonly last_run_status?: string;
  readonly next_run_at?: string;
  readonly as_of: string;
}

/** zm refused because the record or claim moved on: read again, then decide. */
export class ZmAutomationConflict extends Schema.TaggedError<ZmAutomationConflict>()(
  "ZmAutomationConflict",
  { message: Schema.String },
) {}

/** zm's check refused a runs or feed post; `path` is the JSON pointer it names, "" for none. */
export class ZmAutomationRejected extends Schema.TaggedError<ZmAutomationRejected>()(
  "ZmAutomationRejected",
  { message: Schema.String, path: Schema.String },
) {}

const rejectedPath = (answer: SocketAnswer) => {
  const data = zmAnswerData(answer);
  return typeof data === "object" &&
    data !== null &&
    "path" in data &&
    typeof data.path === "string"
    ? data.path
    : "";
};

/** zm has no such record (or the caller may not read it, which zm answers the same way). */
export class ZmAutomationNotFound extends Schema.TaggedError<ZmAutomationNotFound>()(
  "ZmAutomationNotFound",
  { message: Schema.String },
) {}

const refusal = (answer: SocketAnswer) =>
  answer.status === 409
    ? new ZmAutomationConflict({ message: zmAnswerDetail(answer) })
    : answer.status === 404 && !isNoRoute(answer)
      ? new ZmAutomationNotFound({ message: zmAnswerDetail(answer) })
      : new ZmError({
          reason: "command_failed",
          message: isNoRoute(answer) ? NO_AUTOMATION_RECORDS : zmAnswerDetail(answer),
          status: answer.status,
        });

const decoded =
  <S extends Schema.Top>(schema: S) =>
  (answer: SocketAnswer) =>
    answer.status >= 200 && answer.status < 300
      ? Schema.decodeUnknownEffect(schema)(answer.body).pipe(
          Effect.mapError(
            () =>
              // oxlint-disable-next-line t3code/require-error-cause -- ZmError goes to clients, and the cause would quote zm's raw output.
              new ZmError({
                reason: "unexpected_output",
                message: "zm's automation record answer is not what Mezze reads.",
              }),
          ),
        )
      : Effect.fail(refusal(answer));

const query = (path: string, params: Readonly<Record<string, string | undefined>>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) search.set(key, value);
  const text = search.toString();
  return text === "" ? path : `${path}?${text}`;
};

const recordPath = (id: string, rest = "") => `/v0/automations/${encodeURIComponent(id)}${rest}`;

export function makeZmAutomationRecords() {
  /** A project's records as envelopes (no fields or body); with `home`, also its holder. */
  const list = Effect.fn("zm.automationRecords.list")(function* (input: {
    readonly project: string;
    readonly home?: string | undefined;
    readonly deleted?: boolean | undefined;
  }) {
    const answer = yield* zmSocketRequest(
      "GET",
      query("/v0/automations", {
        project: input.project,
        home: input.home,
        deleted: input.deleted ? "1" : undefined,
      }),
    );
    const listed = yield* decoded(ListAnswer)(answer);
    return {
      automations: listed.automations ?? [],
      holder: listed.holder ?? null,
      truncated: listed.truncated ?? false,
    };
  });

  /** One desk's records with their newest runs and blocks (`?desk=` takes one slug). */
  const desk = Effect.fn("zm.automationRecords.desk")(function* (input: {
    readonly project: string;
    readonly desk: string;
  }) {
    const answer = yield* decoded(DeskAnswer)(
      yield* zmSocketRequest(
        "GET",
        query("/v0/automation-desks", { project: input.project, desk: input.desk }),
      ),
    );
    return { automations: answer.automations ?? [], truncated: answer.truncated ?? false };
  });

  const get = Effect.fn("zm.automationRecords.get")(function* (id: string) {
    return yield* decoded(ZmAutomationRecord)(yield* zmSocketRequest("GET", recordPath(id)));
  });

  const history = Effect.fn("zm.automationRecords.history")(function* (id: string) {
    const answer = yield* decoded(HistoryAnswer)(
      yield* zmSocketRequest("GET", recordPath(id, "/history")),
    );
    return answer.revisions ?? [];
  });

  /** A repeat for the same project, home and task id is refused, naming the record. */
  const create = Effect.fn("zm.automationRecords.create")(function* (input: ZmAutomationCreate) {
    const { taskId, ...rest } = input;
    return yield* decoded(ZmAutomationRecord)(
      yield* zmSocketRequest("POST", withProject("/v0/automations", input.project), {
        ...rest,
        task_id: taskId,
      }),
    );
  });

  /** A record moved past `rev` fails with ZmAutomationConflict. */
  const patch = Effect.fn("zm.automationRecords.patch")(function* (
    id: string,
    change: ZmAutomationPatch,
  ) {
    const { replaceFields, ...rest } = change;
    return yield* decoded(ZmAutomationRecord)(
      yield* zmSocketRequest("PATCH", recordPath(id), {
        ...rest,
        ...(replaceFields ? { replace_fields: true } : {}),
      }),
    );
  });

  /**
   * Sets the tombstone; the home deletes its task when it next looks. With `rev`, a record moved
   * past it fails with ZmAutomationConflict.
   */
  const remove = Effect.fn("zm.automationRecords.remove")(function* (
    id: string,
    install: string,
    rev?: number,
  ) {
    const answer = yield* zmSocketRequest(
      "DELETE",
      query(recordPath(id), { install, rev: rev === undefined ? undefined : String(rev) }),
    );
    if (answer.status < 200 || answer.status >= 300) return yield* refusal(answer);
  });

  const putHealth = Effect.fn("zm.automationRecords.putHealth")(function* (
    id: string,
    health: ZmAutomationHealth,
  ) {
    const answer = yield* zmSocketRequest("PUT", recordPath(id, "/health"), health);
    if (answer.status < 200 || answer.status >= 300) return yield* refusal(answer);
  });

  const accepted = (answer: SocketAnswer) =>
    answer.status >= 200 && answer.status < 300 ? Effect.void : Effect.fail(refusal(answer));
  const sharedPost = (answer: SocketAnswer) =>
    answer.status === 400
      ? Effect.fail(
          new ZmAutomationRejected({ message: zmAnswerDetail(answer), path: rejectedPath(answer) }),
        )
      : accepted(answer);

  /** A shared job's settled runs, at most 30, upserted by id. 409: sharing off, claim or tombstone. */
  const putRuns = Effect.fn("zm.automationRecords.putRuns")(function* (id: string, post: RunsPost) {
    return yield* sharedPost(yield* zmSocketRequest("PUT", recordPath(id, "/runs"), post));
  });

  /**
   * A feed patch; answers the feed zm now holds (a stat's kept points included), or null when zm
   * took it but its answer does not read, so the caller never sends a taken patch again.
   */
  const putFeed = Effect.fn("zm.automationRecords.putFeed")(function* (id: string, post: FeedPost) {
    const answer = yield* zmSocketRequest("PUT", recordPath(id, "/feed"), post);
    yield* sharedPost(answer);
    const read = decodeFeedAnswer(answer.body);
    return Option.isSome(read) ? (read.value.blocks ?? {}) : null;
  });

  /** Turns sharing back on (the home rule); only after the home's file says `share: on` again. */
  const share = Effect.fn("zm.automationRecords.share")(function* (id: string, install: string) {
    return yield* accepted(yield* zmSocketRequest("POST", recordPath(id, "/share"), { install }));
  });

  /**
   * Turns sharing off and drops what zm holds; a repeat answers the same. Answers when zm's
   * sharing went off (the first off, for a repeat), or null when zm does not say.
   */
  const unshare = Effect.fn("zm.automationRecords.unshare")(function* (id: string) {
    const answer = yield* zmSocketRequest("POST", recordPath(id, "/unshare"));
    yield* accepted(answer);
    const read = decodeUnshareAnswer(answer.body);
    return Option.isSome(read) ? (read.value.sharing?.at ?? null) : null;
  });

  /** Claims a home for this install; another install holding it fails with ZmAutomationConflict. */
  const claimHome = Effect.fn("zm.automationRecords.claimHome")(function* (input: {
    readonly project: string;
    readonly home: string;
    readonly install: string;
    readonly store: "zm" | "z3";
    readonly path: string;
  }) {
    return yield* decoded(HomeClaim)(
      yield* zmSocketRequest(
        "PUT",
        withProject(`/v0/automation-homes/${encodeURIComponent(input.home)}`, input.project),
        { install: input.install, store: input.store, path: input.path },
      ),
    );
  });

  /** Each home's claim in a project, with the install that wants it when another holds it. */
  const homes = Effect.fn("zm.automationRecords.homes")(function* (project: string) {
    const answer = yield* decoded(HomesAnswer)(
      yield* zmSocketRequest("GET", withProject("/v0/automation-homes", project)),
    );
    return answer.homes ?? [];
  });

  return {
    list,
    desk,
    get,
    history,
    create,
    patch,
    remove,
    putHealth,
    putRuns,
    putFeed,
    share,
    unshare,
    claimHome,
    homes,
  };
}

export type ZmAutomationRecords = ReturnType<typeof makeZmAutomationRecords>;
