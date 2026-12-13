import {
  NO_DOOR,
  type ZmDoorEntry,
  type ZmDoorMiss,
  type ZmDoorProbe,
  type ZmDoorWant,
  doorPlan,
  doorTaskName,
  makeZmDoor,
} from "@t3tools/zm-client/door";
import { ZmError, type ZmDoorDeliveries, type ZmDoorStatus } from "@t3tools/zm-client/schema";
import type { ScheduledTask, ScheduledTaskError } from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../../serverActivation.ts";
import { loopbackUrlHostForAddress } from "../../startupAccess.ts";
import { ZmHomeClaim } from "../automations/HomeClaim.ts";

const NO_PROJECT = "This Mac isn't in a zm team project.";
const UNREACHABLE = "Mezze can't reach zm on this Mac.";
const REFUSED = "Your zm home's door isn't available right now.";
const DEV_SERVER = "This is a development server; it can't switch the door.";
const DEV_SERVER_ROTATE = "This is a development server; it can't rotate door URLs.";
const NOT_HOME = "This Mezze doesn't hold the automations home, so it can't change the door.";
const TICK = Duration.minutes(10);

const wants = (tasks: ReadonlyArray<ScheduledTask>): ReadonlyArray<ZmDoorWant> =>
  tasks.flatMap((task) =>
    task.webhook ? [{ taskId: task.id, title: task.title, webhookPath: task.webhook.path }] : [],
  );

const wantKey = (tasks: ReadonlyArray<ScheduledTask>) =>
  JSON.stringify(wants(tasks).map((want) => [want.taskId, want.title, want.webhookPath]));

type Located =
  | { readonly _tag: "none" }
  | ZmDoorMiss
  | { readonly _tag: "found"; readonly project: string; readonly probe: ZmDoorProbe };

const missState = (miss: ZmDoorMiss | { readonly _tag: "none" }): ZmDoorStatus["state"] =>
  miss._tag === "none"
    ? "no-project"
    : miss._tag === "unreachable"
      ? "zm-unreachable"
      : miss._tag === "unsupported"
        ? "unsupported"
        : "unavailable";

const isOpen = (probe: ZmDoorProbe) => probe._tag === "answered" && probe.available && probe.on;

export class ZmDoor extends Context.Service<
  ZmDoor,
  {
    readonly status: Effect.Effect<ZmDoorStatus, ZmError | ScheduledTaskError>;
    readonly setOn: (on: boolean) => Effect.Effect<void, ZmError>;
    readonly rotate: (taskId: string) => Effect.Effect<void, ZmError>;
    readonly deliveries: (
      taskId: string,
      limit: number,
    ) => Effect.Effect<ZmDoorDeliveries, ZmError>;
    /** Brings the door in step with the tasks now, when this server may write it. */
    readonly sync: Effect.Effect<void>;
    /** The cheap periodic form of `sync`. */
    readonly tick: Effect.Effect<void>;
  }
>()("t3/zm/door/Door/ZmDoor") {}

/**
 * Keeps the zm door's entries for this machine in step with Z3's webhook tasks while the door is
 * on, each pointing at the task's loopback hook. The hook URL carries the task's token: never log it.
 */
export const makeWith = Effect.fn("zm.door.make")(function* (zm: ReturnType<typeof makeZmDoor>) {
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const config = yield* ServerConfig.ServerConfig;
  const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
  const fixedProject = Option.getOrUndefined(
    yield* Config.option(Config.String("Z3_ZM_PROJECT")),
  )?.trim();
  // Every Z3 server on this Mac shares one zm daemon and its door entries, and a dev server's
  // seeded tasks carry the real install's ids: only the real install writes unless told to.
  const installed = config.devUrl === undefined;
  const writes =
    installed ||
    Option.getOrUndefined(yield* Config.option(Config.String("Z3_ZM_DOOR_SYNC"))) === "1";
  // In `zm` mode only the install holding its automations home in every listed project may
  // point the door at itself.
  const homeClaim = Option.getOrUndefined(yield* Effect.serviceOption(ZmHomeClaim));
  const holdsHome = homeClaim?.mayWriteDoor ?? Effect.succeed(true);
  const lock = yield* Semaphore.make(1);
  const lastProject = yield* Ref.make<string | undefined>(undefined);

  const origin = () => {
    const address = Option.getOrUndefined(httpServer)?.address;
    return address !== undefined && typeof address !== "string" && "port" in address
      ? `http://${loopbackUrlHostForAddress(address)}:${address.port}`
      : `http://127.0.0.1:${config.port}`;
  };

  // Z3_ZM_PROJECT pins it, as for automations; else the joined team project whose door is open,
  // then one switched on, then one available, then the first.
  const locate = Effect.fn("zm.door.locate")(function* () {
    const listed = fixedProject
      ? { _tag: "listed" as const, projects: [fixedProject] }
      : yield* zm.teamProjects();
    if (listed._tag !== "listed") return listed satisfies Located;
    const projects = listed.projects;
    if (projects.length === 0) return { _tag: "none" } satisfies Located;
    const probes = yield* Effect.forEach(projects, zm.probe, { concurrency: 4 });
    const pick =
      [
        probes.findIndex(isOpen),
        probes.findIndex((probe) => probe._tag === "answered" && probe.on),
        probes.findIndex((probe) => probe._tag === "answered" && probe.available),
      ].find((at) => at >= 0) ?? 0;
    return { _tag: "found", project: projects[pick]!, probe: probes[pick]! } satisfies Located;
  });

  // One at a time, reading the tasks inside the lock, so two syncs never undo each other.
  const reconcile = (project: string) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        if (!writes || !(yield* holdsHome)) return;
        const { tasks } = yield* scheduledTasks.list();
        const plan = doorPlan(
          wants(tasks),
          yield* zm.tasks(project),
          origin(),
          installed ? "loopback" : "origin",
        );
        yield* Effect.forEach(
          plan.puts,
          (put) =>
            (plan.rotates.includes(put.task) ? zm.rotate(project, put.task) : Effect.void).pipe(
              Effect.andThen(zm.put(project, put.task, { target: put.target, label: put.label })),
            ),
          { concurrency: 4, discard: true },
        );
        yield* Effect.forEach(plan.removes, (task) => zm.remove(project, task), {
          concurrency: 4,
          discard: true,
        });
      }).pipe(
        Effect.withSpan("zm.door.reconcile"),
        // zm's refusal could quote a target; log only that it failed.
        Effect.catch((error) =>
          Effect.logWarning("Mezze door: could not sync webhook tasks", {
            reason: "reason" in error ? error.reason : error._tag,
          }),
        ),
      ),
    );

  const sync = locate().pipe(
    Effect.flatMap((located) =>
      located._tag === "found" && isOpen(located.probe)
        ? Ref.set(lastProject, located.project).pipe(Effect.andThen(reconcile(located.project)))
        : Ref.set(lastProject, undefined),
    ),
    Effect.withSpan("zm.door.sync"),
  );

  // The periodic check asks only the project it last synced, then lists the door once.
  const tick = Ref.get(lastProject).pipe(
    Effect.flatMap((project) =>
      project === undefined
        ? sync
        : zm
            .probe(project)
            .pipe(Effect.flatMap((probe) => (isOpen(probe) ? reconcile(project) : sync))),
    ),
    Effect.withSpan("zm.door.tick"),
  );

  const status = Effect.gen(function* () {
    const located = yield* locate();
    if (located._tag === "none") {
      return { state: "no-project", on: false, tasks: [] } satisfies ZmDoorStatus;
    }
    if (located._tag !== "found") {
      return { state: missState(located), on: false, tasks: [] } satisfies ZmDoorStatus;
    }
    const { project, probe } = located;
    if (probe._tag !== "answered") {
      return { state: missState(probe), on: false, project, tasks: [] } satisfies ZmDoorStatus;
    }
    const known = { on: probe.on, project, ...(probe.baseUrl ? { baseUrl: probe.baseUrl } : {}) };
    if (!probe.available)
      return { state: "unavailable", ...known, tasks: [] } satisfies ZmDoorStatus;
    if (!probe.on) return { state: "off", ...known, tasks: [] } satisfies ZmDoorStatus;
    // Opening the section also catches the door up when it opened after the last task change.
    yield* reconcile(project);
    const { tasks } = yield* scheduledTasks.list();
    const entries = yield* zm
      .tasks(project)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<ZmDoorEntry> => []));
    const byTask = new Map(entries.map((entry) => [entry.task, entry]));
    return {
      state: "on",
      ...known,
      tasks: wants(tasks).map((want) => {
        const entry = byTask.get(doorTaskName(want.taskId));
        return {
          taskId: want.taskId,
          title: want.title,
          queued: entry?.queued ?? 0,
          ...(entry?.url ? { url: entry.url } : {}),
          ...(entry?.last_at ? { lastAt: entry.last_at } : {}),
          ...(entry?.last_state ? { lastState: entry.last_state } : {}),
        };
      }),
    } satisfies ZmDoorStatus;
  }).pipe(Effect.withSpan("zm.door.status"));

  const project = Effect.fn("zm.door.project")(function* () {
    const located = yield* locate();
    if (located._tag !== "found") {
      return yield* new ZmError({
        reason: "command_failed",
        message:
          located._tag === "none"
            ? NO_PROJECT
            : located._tag === "unreachable"
              ? UNREACHABLE
              : located._tag === "unsupported"
                ? NO_DOOR
                : REFUSED,
      });
    }
    return located.project;
  });

  const setOn = Effect.fn("zm.door.setOn")(function* (on: boolean) {
    if (!writes) return yield* new ZmError({ reason: "command_failed", message: DEV_SERVER });
    if (!(yield* holdsHome))
      return yield* new ZmError({ reason: "command_failed", message: NOT_HOME });
    const at = yield* project();
    yield* zm.setOn(at, on);
    if (on) yield* reconcile(at);
  });

  const rotate = Effect.fn("zm.door.rotate")(function* (taskId: string) {
    if (!writes) {
      return yield* new ZmError({ reason: "command_failed", message: DEV_SERVER_ROTATE });
    }
    if (!(yield* holdsHome))
      return yield* new ZmError({ reason: "command_failed", message: NOT_HOME });
    yield* zm.rotate(yield* project(), doorTaskName(taskId));
  });

  const deliveries = Effect.fn("zm.door.deliveries")(function* (taskId: string, limit: number) {
    return yield* zm.deliveries(yield* project(), doorTaskName(taskId), limit);
  });

  return ZmDoor.of({
    status,
    setOn,
    rotate,
    deliveries,
    sync: writes ? sync : Effect.void,
    tick: writes ? tick : Effect.void,
  });
});

/**
 * Also syncs on start, on every webhook task change and every 10 minutes (a port change, zm coming
 * back, a door opened from the CLI), so a daemon that is down is never retried in a tight loop.
 */
export const layer = Layer.effect(
  ZmDoor,
  Effect.gen(function* () {
    const door = yield* makeWith(makeZmDoor());
    const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
    yield* forkParked(
      scheduledTasks.subscribeList().pipe(
        Stream.map((result) => result.tasks),
        Stream.changesWith((left, right) => wantKey(left) === wantKey(right)),
        Stream.runForEach(() => door.sync),
        Effect.ignoreCause({ log: true }),
        Effect.repeat(Schedule.spaced(Duration.minutes(1))),
      ),
    );
    yield* forkParked(
      Effect.sleep(TICK).pipe(
        Effect.andThen(door.tick),
        Effect.forever,
        Effect.ignoreCause({ log: true }),
      ),
    );
    return door;
  }),
);
