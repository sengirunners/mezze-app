/**
 * Z3's door (zm SPEC 18.4) through this machine's zm daemon, which sends each call on to the team
 * project's authority. Targets and URLs carry hook tokens, so a decode error never quotes a body.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  isNoRoute,
  type SocketAnswer,
  withProject,
  zmAnswerDetail,
  zmSocketRequest,
} from "./approver.ts";
import { ZmError, type ZmDoorDeliveries } from "./schema.ts";

const DoorAnswer = Schema.Struct({
  on: Schema.Boolean,
  available: Schema.Boolean,
  base_url: Schema.optionalKey(Schema.String),
});

const DoorTaskAnswer = Schema.Struct({
  task: Schema.String,
  target: Schema.String,
  label: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  queued: Schema.Number,
  last_at: Schema.optionalKey(Schema.String),
  last_state: Schema.optionalKey(Schema.String),
});
export type ZmDoorEntry = typeof DoorTaskAnswer.Type;

// Go encodes an empty slice as null.
const DoorTasksAnswer = Schema.Struct({ tasks: Schema.NullOr(Schema.Array(DoorTaskAnswer)) });

const DeliveriesAnswer = Schema.Struct({
  deliveries: Schema.NullOr(
    Schema.Array(
      Schema.Struct({
        id: Schema.Union([Schema.String, Schema.Number]),
        event: Schema.optionalKey(Schema.String),
        bytes: Schema.Number,
        state: Schema.String,
        attempts: Schema.Number,
        status: Schema.optionalKey(Schema.Number),
        error: Schema.optionalKey(Schema.String),
        received: Schema.String,
        ended: Schema.optionalKey(Schema.String),
        next_try_at: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

const RemotesAnswer = Schema.Struct({
  remotes: Schema.NullOr(
    Schema.Array(Schema.Struct({ project: Schema.Struct({ slug: Schema.String }) })),
  ),
});

export const NO_DOOR = "This zm version has no door. Update zm.";

/** Why zm gave no usable answer: no socket, no such route (an older zm), or any other refusal. */
export type ZmDoorMiss =
  | { readonly _tag: "unreachable" }
  | { readonly _tag: "unsupported" }
  | { readonly _tag: "refused" };

export type ZmDoorProbe =
  | ZmDoorMiss
  | {
      readonly _tag: "answered";
      readonly on: boolean;
      readonly available: boolean;
      readonly baseUrl?: string;
    };

export interface ZmDoorWant {
  readonly taskId: string;
  readonly title: string;
  /** `/api/hooks/<task>/<token>`, or null for a task with no webhook. */
  readonly webhookPath: string | null;
}

export interface ZmDoorPut {
  readonly task: string;
  readonly target: string;
  readonly label: string;
}

const pathOf = (target: string) => target.replace(/^[a-z]+:\/\/[^/]+/i, "");

// zm names door entries with 1-100 of A-Z a-z 0-9 . _ -; Z3 task ids are `scheduled-task:<uuid>`.
export const doorTaskName = (taskId: string) => taskId.replace(/[^A-Za-z0-9._-]/g, ".");

const LOOPBACK_HOOK = /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost)(:\d+)?\/api\/hooks\//;

/**
 * Door changes for Z3's webhook tasks, paused ones too so they keep their URL. Rotate (run before
 * its put) when Z3's token changed. Remove entries this server owns: `"loopback"` (the installed
 * app) any loopback hook, whatever its port; `"origin"` (an opted-in dev server) only its own.
 */
export function doorPlan(
  tasks: ReadonlyArray<ZmDoorWant>,
  door: ReadonlyArray<Pick<ZmDoorEntry, "task" | "target" | "label">>,
  origin: string,
  owns: "loopback" | "origin",
): {
  readonly puts: ReadonlyArray<ZmDoorPut>;
  readonly rotates: ReadonlyArray<string>;
  readonly removes: ReadonlyArray<string>;
} {
  const want = new Map<string, ZmDoorPut>();
  for (const task of tasks) {
    if (task.webhookPath === null) continue;
    const name = doorTaskName(task.taskId);
    want.set(name, {
      task: name,
      target: `${origin}${task.webhookPath}`,
      label: task.title,
    });
  }
  const has = new Map(door.map((entry) => [entry.task, entry]));
  const puts = [...want.values()].filter((put) => {
    const entry = has.get(put.task);
    return entry === undefined || entry.target !== put.target || entry.label !== put.label;
  });
  return {
    puts,
    rotates: puts
      .filter((put) => {
        const entry = has.get(put.task);
        return entry !== undefined && pathOf(entry.target) !== pathOf(put.target);
      })
      .map((put) => put.task),
    removes: door
      .filter(
        (entry) =>
          !want.has(entry.task) &&
          (owns === "loopback"
            ? LOOPBACK_HOOK.test(entry.target)
            : entry.target.startsWith(`${origin}/`)),
      )
      .map((entry) => entry.task),
  };
}

const refusal = (answer: SocketAnswer) =>
  new ZmError({
    reason: "command_failed",
    message: isNoRoute(answer) ? NO_DOOR : zmAnswerDetail(answer),
  });

const ok = (answer: SocketAnswer) =>
  answer.status >= 200 && answer.status < 300
    ? Effect.succeed(answer.body)
    : Effect.fail(refusal(answer));

const decode =
  <S extends Schema.Top>(schema: S) =>
  (body: unknown) =>
    Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(
        () =>
          // oxlint-disable-next-line t3code/require-error-cause -- ZmError goes to clients, and the cause would quote zm's raw output.
          new ZmError({
            reason: "unexpected_output",
            message: "zm's door answer is not what Mezze reads.",
          }),
      ),
    );

const taskPath = (project: string, task: string, rest = "") =>
  withProject(`/v0/door/tasks/${encodeURIComponent(task)}${rest}`, project);

export function makeZmDoor() {
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) =>
    zmSocketRequest(method, path, body);

  const read = Effect.fn("zm.door.read")(function* <A>(
    path: string,
    parse: (body: unknown) => Effect.Effect<A, ZmError>,
  ) {
    const result = yield* Effect.result(call("GET", path));
    if (result._tag === "Failure") return { _tag: "unreachable" } satisfies ZmDoorMiss;
    if (isNoRoute(result.success)) return { _tag: "unsupported" } satisfies ZmDoorMiss;
    const value = yield* ok(result.success).pipe(Effect.flatMap(parse), Effect.option);
    return value._tag === "Some"
      ? ({ _tag: "read", value: value.value } as const)
      : ({ _tag: "refused" } satisfies ZmDoorMiss);
  });

  /** The team projects this machine joined, by slug. */
  const teamProjects = Effect.fn("zm.door.teamProjects")(function* () {
    const answer = yield* read("/v0/team/remotes", decode(RemotesAnswer));
    if (answer._tag !== "read") return answer satisfies ZmDoorMiss;
    return {
      _tag: "listed",
      projects: [...new Set((answer.value.remotes ?? []).map((row) => row.project.slug))].sort(),
    } as const;
  });

  const probe = Effect.fn("zm.door.probe")(function* (project: string) {
    const answer = yield* read(withProject("/v0/door", project), decode(DoorAnswer));
    if (answer._tag !== "read") return answer satisfies ZmDoorProbe;
    return {
      _tag: "answered",
      on: answer.value.on,
      available: answer.value.available,
      ...(answer.value.base_url ? { baseUrl: answer.value.base_url } : {}),
    } satisfies ZmDoorProbe;
  });

  const setOn = Effect.fn("zm.door.setOn")(function* (project: string, on: boolean) {
    yield* call("PUT", withProject("/v0/door", project), { on }).pipe(Effect.flatMap(ok));
  });

  const tasks = Effect.fn("zm.door.tasks")(function* (project: string) {
    const answer = yield* call("GET", withProject("/v0/door/tasks", project)).pipe(
      Effect.flatMap(ok),
      Effect.flatMap(decode(DoorTasksAnswer)),
    );
    return answer.tasks ?? [];
  });

  const put = Effect.fn("zm.door.put")(function* (
    project: string,
    task: string,
    entry: { readonly target: string; readonly label: string },
  ) {
    const answer = yield* call("PUT", taskPath(project, task), entry);
    if (answer.status >= 200 && answer.status < 300) return;
    // zm's refusal could quote the target, which carries the task's token.
    return yield* new ZmError({
      reason: "command_failed",
      message: isNoRoute(answer) ? NO_DOOR : `zm refused the door entry (${answer.status}).`,
    });
  });

  const remove = Effect.fn("zm.door.remove")(function* (project: string, task: string) {
    const answer = yield* call("DELETE", taskPath(project, task));
    // Already gone is what a remove wants.
    if (answer.status === 404 && !isNoRoute(answer)) return;
    yield* ok(answer);
  });

  const rotate = Effect.fn("zm.door.rotate")(function* (project: string, task: string) {
    yield* call("POST", taskPath(project, task, "/rotate"), {}).pipe(Effect.flatMap(ok));
  });

  const deliveries = Effect.fn("zm.door.deliveries")(function* (
    project: string,
    task: string,
    limit: number,
  ) {
    const answer = yield* call(
      "GET",
      `${taskPath(project, task, "/deliveries")}&limit=${limit}`,
    ).pipe(Effect.flatMap(ok), Effect.flatMap(decode(DeliveriesAnswer)));
    return {
      deliveries: (answer.deliveries ?? []).map((row) => ({
        id: String(row.id),
        ...(row.event ? { event: row.event } : {}),
        bytes: row.bytes,
        state: row.state,
        attempts: row.attempts,
        ...(row.status === undefined ? {} : { status: row.status }),
        ...(row.error ? { error: row.error } : {}),
        received: row.received,
        ...(row.ended ? { ended: row.ended } : {}),
        ...(row.next_try_at ? { nextTryAt: row.next_try_at } : {}),
      })),
    } satisfies ZmDoorDeliveries;
  });

  return { teamProjects, probe, setOn, tasks, put, remove, rotate, deliveries };
}

export type ZmDoorClient = ReturnType<typeof makeZmDoor>;
