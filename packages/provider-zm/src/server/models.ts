import { ProviderDriverKind } from "@t3tools/contracts";

export const ZM_DRIVER_KIND = ProviderDriverKind.make("zm");

/**
 * A model slug names the agent zm runs and, after a colon, the model it passes on: `claude`
 * (the agent's default model), `claude:haiku`, `codex:gpt-5.5`. The agent is fixed for a zm
 * session; the model can change per turn.
 */
export interface ZmModelChoice {
  readonly agent: string;
  readonly model: string | undefined;
}

export function parseZmModel(slug: string): ZmModelChoice {
  const index = slug.indexOf(":");
  if (index === -1) return { agent: slug.trim(), model: undefined };
  const model = slug.slice(index + 1).trim();
  return { agent: slug.slice(0, index).trim(), model: model || undefined };
}

export const ZM_DEFAULT_MODEL = "claude";

/** The agents zm ships adapters for (`zm __zm-agent claude|codex`). */
export const ZM_BUILT_IN_MODELS: ReadonlyArray<{ readonly slug: string; readonly name: string }> = [
  { slug: "claude", name: "Claude (default model)" },
  { slug: "claude:opus", name: "Claude Opus" },
  { slug: "claude:sonnet", name: "Claude Sonnet" },
  { slug: "claude:haiku", name: "Claude Haiku" },
  { slug: "codex", name: "Codex (default model)" },
];
