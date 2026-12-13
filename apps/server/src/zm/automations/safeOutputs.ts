/**
 * An agent automation's `safe-outputs`: write budgets per kind (zm-eakh.5.4.1.1). zm counts the
 * kinds that write through it (zm-core SPEC 8 "Safe outputs") for a run on `target:
 * zm:<machine>`; gh and hub writes are bounded only by the zm provider's Tools.
 */
import { type ZmSafeOutputCaps, ZmSafeOutputs } from "@t3tools/provider-zm/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as AutomationStore from "./AutomationStore.ts";

const ZM_KINDS = ["bead-write", "zm-ask", "mail-send"] as const;
const OUTSIDE_ZM_KINDS = ["pr-merge", "pr-close", "hub-dispatch", "hub-send"] as const;
const KINDS: ReadonlySet<string> = new Set([...ZM_KINDS, ...OUTSIDE_ZM_KINDS]);
const SAFE_OUTPUT_MAX = 1000;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= SAFE_OUTPUT_MAX;

/** The file's `safe-outputs` as written, or why it is not a map of known kinds to counts. */
export function readSafeOutputs(
  value: unknown,
):
  | { readonly ok: true; readonly caps: Record<string, number> | undefined }
  | { readonly ok: false; readonly error: string } {
  if (value === undefined || value === null) return { ok: true, caps: undefined };
  if (typeof value !== "object" || Array.isArray(value)) {
    return {
      ok: false,
      error: "`safe-outputs` must be a map of kinds to counts, such as `{ bead-write: 20 }`.",
    };
  }
  const entries = Object.entries(value);
  const unknown = entries.find(([kind]) => !KINDS.has(kind));
  if (unknown !== undefined) {
    return {
      ok: false,
      error: `\`safe-outputs\` has no kind \`${unknown[0]}\`; use ${[...KINDS].join(", ")}.`,
    };
  }
  const notCount = entries.find(([, count]) => !isCount(count));
  if (notCount !== undefined) {
    return {
      ok: false,
      error: `\`safe-outputs.${notCount[0]}\` must be a whole number from 0 to ${SAFE_OUTPUT_MAX}.`,
    };
  }
  return { ok: true, caps: Object.fromEntries(entries) as Record<string, number> };
}

/** What a zm session starts with: every zm kind, 0 where the file leaves it out. */
const zmSafeOutputCaps = (caps: Readonly<Record<string, number>>): ZmSafeOutputCaps =>
  Object.fromEntries(ZM_KINDS.map((kind) => [kind, caps[kind] ?? 0]));

/**
 * provider-zm's lookup of a run's caps from the task's stored file. A file stored before it was
 * checked and unreadable now, or no database to read, refuses the run rather than leave it unlimited.
 */
export const layerZmSafeOutputs = Layer.effect(
  ZmSafeOutputs,
  Effect.map(Effect.serviceOption(SqlClient.SqlClient), (sql) => ({
    forTask: Effect.fn("ZmSafeOutputs.forTask")(function* (taskId: string) {
      if (Option.isNone(sql)) return yield* Effect.fail("no automations database here");
      const row = yield* AutomationStore.readMeta(taskId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql.value),
        Effect.mapError((error) => error.message),
      );
      const read = readSafeOutputs(row.meta.safeOutputs);
      if (!read.ok) return yield* Effect.fail(read.error);
      return read.caps === undefined ? undefined : zmSafeOutputCaps(read.caps);
    }),
  })),
);
