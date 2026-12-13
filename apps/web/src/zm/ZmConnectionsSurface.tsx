import type {
  ZmConnection,
  ZmConnectionMeter,
  ZmConnectionTone,
} from "@t3tools/zm-client/connections";
import type { EnvironmentId } from "@t3tools/contracts";
import { Cable, CircleCheck, CircleX, ExternalLink, TriangleAlert } from "lucide-react";

import { RelativeTime } from "~/components/RelativeTime";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { ScrollArea } from "~/components/ui/scroll-area";
import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";

import type { RightPanelExtension, RightPanelExtensionContentProps } from "./rightPanelExtensions";
import { zmConnections } from "./state";
import { ZmSurfaceStatus } from "./ZmSurfaceStatus";
import { meterParts } from "./zmConnections.logic";

const TONE_DOT: Record<ZmConnectionTone, string> = {
  ok: "bg-success",
  warn: "bg-warning",
  red: "bg-destructive",
};
const TONE_ICON = {
  ok: { Icon: CircleCheck, className: "text-success", label: "Fine" },
  warn: { Icon: TriangleAlert, className: "text-warning", label: "Needs a look" },
  red: { Icon: CircleX, className: "text-destructive", label: "Not working" },
} as const;

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function ZmConnectionsContent(props: RightPanelExtensionContentProps) {
  const query = useEnvironmentQuery(
    props.visible ? zmConnections({ environmentId: props.environmentId, input: {} }) : null,
  );
  if (!query.data) {
    return <ZmSurfaceStatus icon={Cable} title="Could not reach zm" error={query.error} />;
  }
  const list = query.data.connections;
  if (list.length === 0) {
    return (
      <Empty size="compact">
        <EmptyMedia variant="icon">
          <Cable />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>No connections yet</EmptyTitle>
          <EmptyDescription>
            A connection shows an outside system, such as CI or a build farm, from its own summary.
            Add one with <code>zm connection add</code>.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col gap-5 px-3.5 py-3">
        {list.map((connection) => (
          <ConnectionSection key={connection.id} connection={connection} />
        ))}
      </div>
    </ScrollArea>
  );
}

/** Compute's last section: each outside system, such as CI or a build farm; nothing when none. */
export function ZmConnectionsList(props: { environmentId: EnvironmentId; visible: boolean }) {
  const query = useEnvironmentQuery(
    props.visible ? zmConnections({ environmentId: props.environmentId, input: {} }) : null,
  );
  const list = query.data?.connections ?? [];
  if (list.length === 0) return null;
  return (
    <section aria-label="Connections" className="flex flex-col gap-5 px-3.5 pb-3">
      {list.map((connection) => (
        <ConnectionSection key={connection.id} connection={connection} />
      ))}
    </section>
  );
}

function ConnectionSection(props: { connection: ZmConnection }) {
  const { connection } = props;
  const many = connection.accounts.length > 1;
  const empty =
    connection.headline.length + connection.meters.length + connection.running.length === 0;
  return (
    <section className="flex flex-col gap-2" aria-label={connection.name}>
      <header className="flex min-w-0 items-center gap-2">
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            connection.freshness === "unavailable"
              ? "bg-muted-foreground/40"
              : TONE_DOT[connection.tone],
          )}
          aria-hidden
        />
        <h3 className="min-w-0 flex-1 truncate font-medium text-sm">{connection.name}</h3>
        <Freshness connection={connection} />
      </header>
      {connection.freshness !== "fresh" && connection.reason ? (
        <p
          className={cn(
            "text-xs",
            connection.freshness === "stale" ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {sentence(connection.reason)}.
        </p>
      ) : null}
      {connection.headline.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label={`${connection.name} status`}>
          {connection.headline.map((row) => {
            const tone = TONE_ICON[row.tone];
            return (
              <li key={row.key} className="flex min-w-0 items-center gap-2 text-sm">
                <tone.Icon
                  className={cn("size-3.5 shrink-0", tone.className)}
                  aria-label={tone.label}
                />
                <span className="min-w-0 flex-1 truncate">
                  {row.label}
                  {row.detail ? (
                    <span className="text-muted-foreground"> · {row.detail}</span>
                  ) : null}
                  {many ? <span className="text-muted-foreground"> · {row.account}</span> : null}
                </span>
                {row.count !== undefined ? (
                  <span className="shrink-0 tabular-nums">{number.format(row.count)}</span>
                ) : null}
                {row.since && row.tone !== "ok" ? (
                  <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                    for <Elapsed at={row.since} />
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {connection.meters.length > 0 ? (
        <ul className="flex flex-col gap-2" aria-label={`${connection.name} capacity`}>
          {connection.meters.map((meter) => (
            <MeterRow key={meter.key} meter={meter} account={many ? meter.account : undefined} />
          ))}
        </ul>
      ) : null}
      {connection.running.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <h4 className="text-muted-foreground text-xs">Running now</h4>
          <ul className="flex flex-col" aria-label={`Running on ${connection.name}`}>
            {connection.running.map((item) => (
              <li key={item.id} className="flex h-6 min-w-0 items-center gap-2 text-sm">
                <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                {item.owner || many ? (
                  <span className="max-w-32 shrink-0 truncate text-muted-foreground text-xs">
                    {[item.owner, many ? item.account : undefined].filter(Boolean).join(" · ")}
                  </span>
                ) : null}
                {item.started ? (
                  <span className="w-8 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
                    <Elapsed at={item.started} />
                  </span>
                ) : null}
                {item.links.map((link) => (
                  <a
                    key={link.url}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex shrink-0 items-center gap-0.5 text-muted-foreground text-xs hover:text-foreground hover:underline"
                  >
                    {link.label}
                    <ExternalLink className="size-3" />
                  </a>
                ))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {empty && connection.freshness !== "unavailable" ? (
        <p className="text-muted-foreground text-xs">Nothing to report.</p>
      ) : null}
    </section>
  );
}

function Freshness(props: { connection: ZmConnection }) {
  const { connection } = props;
  if (connection.freshness === "unavailable") {
    return <span className="shrink-0 text-muted-foreground text-xs">Not available</span>;
  }
  return (
    <span
      className={cn(
        "shrink-0 text-xs tabular-nums",
        connection.freshness === "stale" ? "text-warning-foreground" : "text-muted-foreground",
      )}
    >
      {connection.freshness === "stale" ? "Out of date · " : null}
      {connection.asOf ? (
        <>
          Updated <RelativeTime timestamp={connection.asOf} />
        </>
      ) : null}
    </span>
  );
}

function MeterRow(props: { meter: ZmConnectionMeter; account: string | undefined }) {
  const { meter } = props;
  const parts = meterParts(meter);
  return (
    <li className="flex flex-col gap-1">
      <div className="flex min-w-0 items-baseline gap-2 text-sm">
        <span className="min-w-0 flex-1 truncate">
          {meter.label}
          {props.account ? <span className="text-muted-foreground"> · {props.account}</span> : null}
        </span>
        <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
          <span className="text-foreground">{number.format(meter.used)}</span> of{" "}
          {number.format(meter.total)} {meter.unit}
          {meter.reserved > 0 ? `, ${number.format(meter.reserved)} reserved` : null}
        </span>
      </div>
      <div
        className="flex h-1.5 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-label={meter.label}
        aria-valuemin={0}
        aria-valuemax={meter.total}
        aria-valuenow={meter.used}
      >
        <span
          className={cn(parts.over ? "bg-destructive" : parts.high ? "bg-warning" : "bg-primary")}
          style={{ width: `${parts.used}%` }}
        />
        <span className="bg-primary/35" style={{ width: `${parts.reserved}%` }} />
      </div>
    </li>
  );
}

/** "12m", "3h": how long ago, without "ago". */
function Elapsed(props: { at: string }) {
  const relative = useRelativeTimeState(props.at);
  if (relative.status !== "relative") return null;
  return relative.suffix ? relative.value : "now";
}

export const zmConnectionsSurface: RightPanelExtension = {
  id: "zm-connections",
  label: "Connections",
  icon: Cable,
  Content: ZmConnectionsContent,
};
