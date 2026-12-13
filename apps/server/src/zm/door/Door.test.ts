import { assert, it } from "@effect/vitest";
import type { ScheduledTask } from "@t3tools/contracts";
import type { makeZmDoor } from "@t3tools/zm-client/door";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import { type HomeClaimShape, ZmHomeClaim } from "../automations/HomeClaim.ts";
import { makeWith } from "./Door.ts";

const hook = {
  id: "task-hook",
  title: "deploy hook",
  webhook: { path: "/api/hooks/task-hook/token", url: null, hasSecret: false },
} as unknown as ScheduledTask;

/** A door that is on, holds no entries, and records every change asked of it. */
const fakeDoor = (writes: Array<string>) =>
  ({
    teamProjects: () => Effect.succeed({ _tag: "listed", projects: ["proj-home"] }),
    probe: () => Effect.succeed({ _tag: "answered", on: true, available: true }),
    tasks: () => Effect.succeed([]),
    put: (_project: string, task: string) => Effect.sync(() => void writes.push(`put ${task}`)),
    rotate: (_project: string, task: string) =>
      Effect.sync(() => void writes.push(`rotate ${task}`)),
    remove: (_project: string, task: string) =>
      Effect.sync(() => void writes.push(`remove ${task}`)),
    setOn: () => Effect.sync(() => void writes.push("setOn")),
    deliveries: () => Effect.die("no deliveries read expected"),
  }) as unknown as ReturnType<typeof makeZmDoor>;

const doorFor = (holds: boolean, writes: Array<string>) =>
  makeWith(fakeDoor(writes)).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [hook] }),
        }),
        Layer.succeed(ServerConfig.ServerConfig, {
          devUrl: undefined,
          port: 3773,
        } as unknown as ServerConfig.ServerConfig["Service"]),
        Layer.succeed(ZmHomeClaim, {
          mayWriteDoor: Effect.succeed(holds),
        } as unknown as HomeClaimShape),
        ConfigProvider.layer(ConfigProvider.fromEnv({ env: { Z3_ZM_PROJECT: "proj-home" } })),
      ),
    ),
  );

it.effect("an install that does not hold the automations home changes no door entry", () =>
  Effect.gen(function* () {
    const refused: Array<string> = [];
    const notHome = yield* doorFor(false, refused);
    yield* notHome.sync;
    yield* notHome.tick;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(notHome.setOn(true))));
    assert.isTrue(Exit.isFailure(yield* Effect.exit(notHome.rotate("task-hook"))));
    assert.deepEqual(refused, []);

    const held: Array<string> = [];
    const home = yield* doorFor(true, held);
    yield* home.sync;
    assert.deepEqual(held, ["put task-hook"]);
  }),
);
