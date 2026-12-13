/**
 * `target: zm:<machine>` on an agent automation (zm-eakh.5.4): the run's thread goes through the
 * enabled provider-zm instance whose machine is that one, so zm starts it there (SPEC 8 "Sessions on
 * other machines"). The file's engine names the agent and model; zm takes no effort or other options.
 */
import {
  type ModelSelection,
  type ProjectId,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts";

const ZM_DRIVER = "zm";

/** The machine a `zm:<machine>` target names, else null. */
export const zmTargetMachine = (target: string | null | undefined): string | null =>
  /^zm:(\S+)$/.exec(target ?? "")?.[1] ?? null;

/**
 * `target: cloud:<name>`: the agent runs as a cloud run there (docs/zm/cloud-runs.md), else null.
 * The name is a built-in target or a cloud environment's; saving the file checks it is known.
 */
export const zmCloudTarget = (target: string | null | undefined): string | null =>
  /^cloud:(\S+)$/.exec(target ?? "")?.[1] ?? null;

const agentOf = (driver: string): string | null =>
  driver === "claudeAgent" ? "claude" : driver === "codex" ? "codex" : null;

const configMachine = (config: unknown): string => {
  if (typeof config !== "object" || config === null) return "";
  const machine = (config as { readonly machine?: unknown }).machine;
  return typeof machine === "string" ? machine.trim() : "";
};

/** The selection to launch with, or why the run cannot start. */
export const zmSelectionFor = (input: {
  readonly selection: ModelSelection;
  readonly machine: string;
  readonly projectId: ProjectId | null;
  readonly settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
}):
  | { readonly ok: true; readonly selection: ModelSelection }
  | { readonly ok: false; readonly error: string } => {
  const { selection, machine, settings } = input;
  const instances = Object.entries(settings.providerInstances);
  const matches = instances.filter(
    ([id, config]) =>
      config.driver === ZM_DRIVER &&
      configMachine(config.config) === machine &&
      resolveProjectProviderInstanceEnabled(settings, input.projectId, ProviderInstanceId.make(id)),
  );
  if (matches.length > 1) {
    return {
      ok: false,
      error: `target zm:${machine} matches ${matches.length} enabled zm providers (${matches.map(([id]) => id).join(", ")}); keep one.`,
    };
  }
  const zm = matches[0];
  if (zm === undefined) {
    return {
      ok: false,
      error:
        `target zm:${machine} needs an enabled zm provider whose machine is ${machine} ` +
        "(Settings > Providers > Add zm, Machine).",
    };
  }
  const from = Object.hasOwn(settings.providerInstances, selection.instanceId)
    ? settings.providerInstances[selection.instanceId]!.driver
    : selection.instanceId;
  let model: string;
  if (from === ZM_DRIVER) {
    model = selection.model;
  } else {
    const agent = agentOf(from);
    if (agent === null) {
      return {
        ok: false,
        error: `target zm:${machine} runs claude or codex; the engine ${selection.instanceId} is neither.`,
      };
    }
    model = selection.model.trim() === "" ? agent : `${agent}:${selection.model.trim()}`;
  }
  return { ok: true, selection: { instanceId: ProviderInstanceId.make(zm[0]), model } };
};
