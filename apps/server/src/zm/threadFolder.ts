/** A thread's folder: its worktree, else its project's root; undefined when it has neither. */
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

export const make = Effect.fn("zm.threadFolder.make")(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  return Effect.fn("zm.threadFolder")(function* (threadId: string) {
    const { thread } = yield* engine.getThreadRecords(ThreadId.make(threadId), []);
    if (thread.worktreePath) return thread.worktreePath;
    const project = yield* projects.get(thread.projectId);
    return Option.isSome(project) ? project.value.workspaceRoot : undefined;
  });
});
