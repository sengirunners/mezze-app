import { ClaudeSettings, type EnvironmentId, type ProviderInstanceId } from "@t3tools/contracts";
import {
  ZM_COMPACTION_SUPPORT,
  type ZmOwnCompactionWindow,
  zmCompactionSetting,
} from "@t3tools/zm-client/compactionBudget";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useEnvironmentQuery } from "~/state/query";

import { zmCompactionStatus } from "./state";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const AFTER_CHANGE = "A change applies to sessions started after it; running ones keep theirs.";

const tokens = (count: number) => `${count.toLocaleString()} tokens`;

function ownWindowLine(own: ZmOwnCompactionWindow): string {
  if (own.source === "disabled") {
    return `Automatic compaction is off in your own ${own.where ?? "environment or Claude settings"}, so Mezze's budget does not apply.`;
  }
  const from =
    own.source === "serverEnvironment"
      ? "the server's CLAUDE_CODE_AUTO_COMPACT_WINDOW"
      : own.source === "instanceEnvironment"
        ? "this instance's CLAUDE_CODE_AUTO_COMPACT_WINDOW"
        : own.source === "launchArgs"
          ? `${own.where ?? "--settings"} in the launch arguments`
          : (own.where ?? "your Claude settings");
  if (own.models !== undefined) {
    return `Your own window for ${own.models.join(", ")} from ${from} is in force for those models; others use Mezze's budget.`;
  }
  const size = own.tokens === undefined ? "Your own window" : `Your own ${tokens(own.tokens)}`;
  return `${size} from ${from} is in force instead of Mezze's budget.`;
}

/**
 * What decides where a long session compacts on this instance (docs/zm/compaction-budget.md):
 * Claude's in-force window, or why another provider takes no budget.
 */
export function ZmCompactionSection(props: {
  readonly environmentId: EnvironmentId | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
  readonly config: unknown;
}) {
  const support = ZM_COMPACTION_SUPPORT[props.driver];
  const claudeSetting =
    support?.supported === true
      ? Option.getOrUndefined(decodeClaudeSettings(props.config ?? {}))?.autoCompactWindow
      : undefined;
  const setting = claudeSetting === undefined ? undefined : zmCompactionSetting(claudeSetting);
  const own = useEnvironmentQuery(
    setting?.kind === "budget" && props.environmentId !== undefined
      ? zmCompactionStatus({
          environmentId: props.environmentId,
          input: { instanceId: props.instanceId },
        })
      : null,
  );
  if (support === undefined) return null;

  const line =
    support.supported === false
      ? `Not supported: ${support.reason}`
      : setting === undefined
        ? null
        : setting.kind === "off"
          ? "Off: Claude decides when each model compacts."
          : setting.kind === "set"
            ? `New sessions compact as their context nears ${tokens(setting.tokens)}, set above; a model with a smaller window keeps its own.`
            : !own.isSuccess
              ? null
              : own.data === null
                ? `Mezze's budget: new sessions compact as their context nears ${tokens(setting.tokens)}; a model with a smaller window keeps its own. A project's own .claude settings can still set a window.`
                : ownWindowLine(own.data);
  if (line === null) return null;

  return (
    <SettingsSection title="Compaction budget">
      <SettingsRow
        title={support.supported ? "Where long chats are shortened" : "Long chats"}
        description={support.supported ? `${line} ${AFTER_CHANGE}` : line}
      />
    </SettingsSection>
  );
}
