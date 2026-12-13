// Moving an automation to another machine (zm-eakh.16.31): its file, saved there as a new task.
import * as Yaml from "yaml";

import { splitZone } from "./automationList.ts";
import { findAutomationPreset } from "./automationPresets.ts";

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const frontmatter = (text: string) => {
  const match = FRONTMATTER.exec(text);
  if (match === null) return null;
  const document = Yaml.parseDocument(match[1] as string);
  if (document.errors.length > 0 || !Yaml.isMap(document.contents)) return null;
  return { match, document, fields: document.toJS() as Record<string, unknown> };
};

/** What a move has to ask about or warn of, read from the file. */
export interface AutomationMoveFacts {
  /** The webhook checks a signature, its own or its preset's; the secret is never in the file. */
  readonly needsSecret: boolean;
  /** The provider instance it runs on, which the other machine may not have. */
  readonly engineId: string | null;
  /** It runs in one checkout's path on this machine. */
  readonly pinnedCheckout: string | null;
}

export const automationMoveFacts = (text: string): AutomationMoveFacts | null => {
  const read = frontmatter(text);
  if (read === null) return null;
  const { on, engine, workspace } = read.fields;
  const webhook = isRecord(on) ? on.webhook : undefined;
  let needsSecret = false;
  if (isRecord(webhook) && webhook.signature !== null) {
    const preset =
      typeof webhook.preset === "string" ? findAutomationPreset(webhook.preset) : undefined;
    needsSecret = webhook.signature !== undefined || (preset?.signature ?? null) !== null;
  }
  return {
    needsSecret,
    engineId: isRecord(engine) && typeof engine.id === "string" ? engine.id : null,
    pinnedCheckout:
      isRecord(workspace) &&
      workspace.type === "existing_worktree" &&
      typeof workspace.worktreePath === "string"
        ? workspace.worktreePath
        : null,
  };
};

/** A clock or cron schedule without a zone runs on the server's clock. */
const pinZone = (spec: string, zone: string) => {
  if (splitZone(spec).zone !== null) return spec;
  if (/^(every |hourly$|once )/i.test(spec.trim())) return spec;
  return `${spec.trim()} ${zone}`;
};

/**
 * The file for `projectId` on the other machine. Its `thread` is dropped (threads stay where
 * they ran), a zoneless time keeps `sourceZone`'s clock, and `dropEngine` falls back to the
 * other machine's default model. Null when the file has no frontmatter to rewrite.
 */
export const retargetAutomationFile = (
  text: string,
  options: {
    readonly projectId: string;
    readonly sourceZone?: string;
    readonly dropEngine?: boolean;
  },
): string | null => {
  const read = frontmatter(text);
  if (read === null) return null;
  const { match, document } = read;
  document.set("project", options.projectId);
  document.delete("thread");
  if (options.dropEngine === true) document.delete("engine");
  const zone = options.sourceZone;
  if (zone !== undefined) {
    const on = document.get("on");
    if (typeof on === "string") document.set("on", pinZone(on, zone));
    else if (Yaml.isMap(on)) {
      const schedule = on.get("schedule");
      if (typeof schedule === "string") on.set("schedule", pinZone(schedule, zone));
    }
  }
  const head = document.toString().trimEnd();
  return `---\n${head}\n---${match[2] ?? "\n"}${text.slice(match[0].length)}`;
};
