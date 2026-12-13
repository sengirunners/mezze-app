/**
 * `zm.automationDesk`: one desk's jobs with their newest shared runs and blocks, read through this
 * machine's zm daemon (zm-7amz.5.8). The socket reads as this machine, so a client sees only what
 * this machine may read; zm answers a hidden job exactly like a missing one.
 */
import { makeZmAutomationRecords } from "@t3tools/zm-client/automationRecords";
import type { ZmDesk, ZmDeskInput } from "@t3tools/zm-client/deskPage";
import * as Effect from "effect/Effect";

export const readDesk = Effect.fn("zm.automations.readDesk")(function* (input: ZmDeskInput) {
  const answer = yield* makeZmAutomationRecords().desk(input);
  return {
    project: input.project,
    desk: input.desk,
    jobs: answer.automations.map((record) => ({
      id: record.id,
      name: record.name,
      ...(record.title === undefined ? {} : { title: record.title }),
      ...(record.header === undefined ? {} : { header: record.header }),
      owner: record.owner ?? null,
      home: record.home,
      taskId: record.task_id,
      enabled: record.enabled,
      health: record.health === undefined ? null : healthOf(record.health),
      sharing: {
        state: record.sharing?.state ?? "unknown",
        by: record.sharing?.by ?? null,
        at: record.sharing?.at ?? null,
      },
      // Defence in depth: a job that stopped sharing sends nothing, whatever zm answered.
      runs: record.sharing?.state === "off" ? [] : (record.runs ?? []),
      blocks: record.sharing?.state === "off" ? {} : (record.blocks ?? {}),
    })),
    truncated: answer.truncated,
  } satisfies ZmDesk;
});

/** The state, and the last-run time when the health post carries one. */
const healthOf = (health: unknown) => {
  if (typeof health !== "object" || health === null) return null;
  if (!("state" in health) || typeof health.state !== "string") return null;
  const lastRunAt =
    "last_run_at" in health && typeof health.last_run_at === "string" ? health.last_run_at : "";
  return lastRunAt.trim() === "" ? { state: health.state } : { state: health.state, lastRunAt };
};
