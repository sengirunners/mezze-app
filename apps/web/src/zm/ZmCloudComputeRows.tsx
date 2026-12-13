import type { EnvironmentId } from "@t3tools/contracts";
import { cloudProductLabel } from "@t3tools/zm-client/automations";

import { Badge } from "~/components/ui/badge";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useEnvironmentQuery } from "~/state/query";

import { cloudComputeRows, type CloudComputeTone } from "./ZmCloudComputeRows.logic";
import { zmCloudEnvironments, zmCloudReach } from "./state";

const DOT: Readonly<Record<CloudComputeTone, string>> = {
  ok: "size-2 shrink-0 rounded-full bg-success",
  warn: "size-2 shrink-0 rounded-full bg-warning",
  unknown: "size-2 shrink-0 rounded-full bg-muted-foreground/40",
};

/**
 * Compute's cloud computers: the cloud environments this server's Claude and Codex logins can
 * reach, saved or not, with whether each still works. Nothing when there are none to show.
 */
export function ZmCloudComputeRows(props: { environmentId: EnvironmentId; visible: boolean }) {
  const list = useEnvironmentQuery(
    props.visible ? zmCloudEnvironments({ environmentId: props.environmentId, input: {} }) : null,
  ).data;
  const reach = useEnvironmentQuery(
    props.visible ? zmCloudReach({ environmentId: props.environmentId, input: {} }) : null,
  ).data;
  const rows = cloudComputeRows(list, reach);
  if (rows.length === 0) return null;
  return (
    <section aria-label="Cloud environments" className="pb-3">
      <h3 className="px-3.5 pt-1 pb-1 font-medium text-muted-foreground text-xs">
        Cloud environments
      </h3>
      <ul className="flex flex-col px-2">
        {rows.map((row) => (
          <li key={row.key} className="flex h-7 min-w-0 items-center gap-2 px-1.5">
            <span className={DOT[row.tone]} aria-hidden />
            <Badge size="sm" variant="outline">
              {cloudProductLabel(row.adapter)}
            </Badge>
            {row.title === undefined ? (
              <span className="min-w-0 flex-1 truncate text-sm">{row.label}</span>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={<span className="min-w-0 flex-1 truncate text-sm" tabIndex={0} />}
                >
                  {row.label}
                </TooltipTrigger>
                <TooltipPopup side="bottom" className="max-w-80">
                  {row.title}
                </TooltipPopup>
              </Tooltip>
            )}
            <span className="max-w-48 shrink-0 truncate text-muted-foreground text-xs">
              {row.detail}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
