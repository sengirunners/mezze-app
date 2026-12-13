import type { DeskBlock, DeskJob } from "@t3tools/zm-client/deskBlocks";
import { jobLabel } from "@t3tools/zm-client/deskPage";
import { TriangleAlertIcon } from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { DataTable } from "./DataTable";
import { formatDateTime } from "./format";
import { ItemFeed } from "./ItemFeed";
import { SeriesChart } from "./SeriesChart";
import { StatTile } from "./StatTile";
import { TextBlock } from "./TextBlock";

export type BlockSource = Pick<DeskJob, "name" | "title" | "owner" | "home">;

function BlockBody(props: { block: DeskBlock; prominent: boolean }) {
  const { block } = props;
  switch (block.type) {
    case "stat":
      return <StatTile block={block} prominent={props.prominent} />;
    case "series":
      return <SeriesChart block={block} />;
    case "table":
      return <DataTable block={block} />;
    case "text":
      return <TextBlock block={block} />;
    case "items":
      return <ItemFeed block={block} />;
  }
}

/** One block, captioned "from <job>, run by <owner> on <home>, as of <time>". */
export function BlockCard(props: {
  block: DeskBlock;
  source: BlockSource;
  stale: boolean;
  nowMs: number;
  /** A header block: a stat shows its number larger. */
  prominent?: boolean;
}) {
  const { block, source } = props;
  const label = jobLabel(source);
  const asOf = formatRelativeTimeLabel(block.as_of, props.nowMs);
  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground">
      <header className="flex items-center justify-between gap-2">
        <h3 className="min-w-0 truncate font-medium text-sm">{block.title}</h3>
        {props.stale ? <Badge variant="warning">Out of date</Badge> : null}
      </header>
      {block.alert === undefined ? null : (
        <p
          role="status"
          className="flex items-start gap-1.5 rounded-md bg-warning-surface px-2 py-1.5 text-warning-foreground text-xs"
        >
          <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
          <span>{block.alert.text}</span>
        </p>
      )}
      <BlockBody block={block} prominent={props.prominent === true} />
      <footer className="text-muted-foreground text-xs">
        From {label.main}
        {label.detail === null ? null : <span> ({label.detail})</span>}, run by {source.owner} on{" "}
        {source.home}, as of{" "}
        <time dateTime={block.as_of}>{asOf === "" ? formatDateTime(block.as_of) : asOf}</time>
      </footer>
    </section>
  );
}
