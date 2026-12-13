import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts";
import { deskTitle } from "@t3tools/zm-client/automationList";
import {
  type DeskBlock,
  type DeskJob,
  deskNeeds,
  type DeskNeedKind,
  hasNoRunRecorded,
  isStale,
  ITEMS_SHOWN,
  jobsSummary,
  itemKey,
  newestItems,
  plotSeries,
  type SeriesPoint,
  type SharedRun,
  statChange,
} from "@t3tools/zm-client/deskBlocks";
import {
  buildDeskJobs,
  deskEmptyText,
  deskNotes,
  deskPageSections,
  isDeskSlug,
  jobLabel,
  NO_RUN_RECORDED,
  noRunJobsLabel,
  noRunsListedText,
  plainMarkdown,
  quietJobsLabel,
  splitJobsForFold,
} from "@t3tools/zm-client/deskPage";
import { sharedLink } from "@t3tools/zm-client/deskUrl";
import { useState, type ReactNode } from "react";
import { Linking, Pressable, ScrollView as HorizontalScroll, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../components/ui/AppActivityIndicator";
import { AppBar } from "../components/ui/AppBar";
import { AppText as Text } from "../components/ui/AppText";
import { ListSection } from "../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../components/ui/ScreenScrollView";
import { cn } from "../lib/cn";
import { useNowMinuteMs } from "../lib/clock";
import { useEnvironmentQuery } from "../state/query";
import { zmAutomationDesk } from "./state";
import { ZmPlainError } from "./ZmPlainError";
import { zmFailure } from "./zmPlainErrors";

const MAX_CONTENT_WIDTH = 640;

const NUMBER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const withUnit = (value: number, unit: string | undefined) =>
  unit === undefined ? NUMBER.format(value) : `${NUMBER.format(value)} ${unit}`;
/** Only a link the desk may show is ever a link: a shared value is another person's text. */
const safeHref = (url: string) => sharedLink(url) ?? undefined;
const openUrl = (url: string) => void Linking.openURL(url).catch(() => undefined);

/** Static colour per settled state: the ticks never animate. */
const TICK: Record<SharedRun["status"], string> = {
  succeeded: "bg-adaptive-emerald-600-400",
  failed: "bg-danger-foreground",
  expired: "bg-danger-foreground",
  lost: "bg-danger",
  skipped: "bg-subtle-strong",
};
const HEALTH_DOT: Record<DeskJob["health"], string> = {
  healthy: "bg-adaptive-emerald-600-400",
  degraded: "bg-warning",
  paused: "bg-subtle-strong",
};
const NEED_TONE: Record<DeskNeedKind, string> = {
  failing: "text-danger-foreground",
  paused: "text-foreground-muted",
  ask: "text-foreground",
  alert: "text-warning-foreground",
  stale: "text-foreground-muted",
};
const STATUS_WORD: Record<SharedRun["status"], string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  expired: "Expired",
  lost: "Lost",
  skipped: "Skipped",
};

/**
 * One desk (the desktop's desk page): what needs you first, then the blocks its jobs publish, then
 * its jobs, each folded to a tick strip. The page has no button that decides; an ask opens its card.
 */
export function ZmDeskRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly project: string;
  readonly slug: string;
}>) {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { environmentId, project, slug } = route.params;
  const valid = isDeskSlug(slug);
  const desk = useEnvironmentQuery(
    valid ? zmAutomationDesk({ environmentId, input: { project, desk: slug } }) : null,
  );
  const built = desk.data === null ? null : buildDeskJobs(desk.data);
  const nowMs = useNowMinuteMs();

  let body: ReactNode;
  if (!valid) {
    body = (
      <Text textRole="body" className="text-foreground-muted">
        That isn't a desk name.
      </Text>
    );
  } else if (desk.data === null || built === null) {
    if (desk.failure === null) {
      body = (
        <View className="items-center py-10">
          <AppActivityIndicator />
        </View>
      );
    } else {
      const failure = zmFailure(desk.failure);
      body = (
        <ZmPlainError
          sentence={
            failure.kind === "plain" ? failure.sentence : "This phone isn't connected to that Mac."
          }
          detail={failure.kind === "plain" ? failure.detail : null}
          actionLabel="Try again"
          onAction={desk.refresh}
        />
      );
    }
  } else if (built.jobs.length === 0) {
    body = (
      <Text textRole="body" className="text-foreground-muted">
        {deskEmptyText(project, slug)}
      </Text>
    );
  } else {
    const needs = deskNeeds(built.jobs, [], nowMs);
    const { header, blocks } = deskPageSections(built.jobs, nowMs);
    const { attention, quiet, noRun } = splitJobsForFold(built.jobs);
    body = (
      <View className="gap-5">
        {header.length === 0 ? null : (
          <View className="gap-2">
            <SectionTitle title="At a glance" />
            {header.map(({ key, block, stale, job }) => (
              <BlockCard
                key={`${job.id}/${key}`}
                block={block}
                stale={stale}
                job={job}
                nowMs={nowMs}
                prominent
              />
            ))}
          </View>
        )}
        <Section title="Needs you">
          {needs.length === 0 ? (
            <Text textRole="body" className="px-4 py-3 text-foreground-muted">
              Nothing needs you.
            </Text>
          ) : (
            needs.map((need, index) => (
              <Pressable
                key={need.id}
                accessibilityRole={need.askId === undefined ? undefined : "button"}
                accessibilityHint={need.askId === undefined ? undefined : "Opens the decision"}
                disabled={need.askId === undefined}
                onPress={() => {
                  if (need.askId === undefined) return;
                  navigation.dispatch(
                    StackActions.push("ZmDecision", { environmentId, askId: need.askId }),
                  );
                }}
                className={cn(
                  "gap-0.5 bg-card px-4 py-3 active:opacity-70",
                  index > 0 && "border-t border-border-subtle",
                )}
              >
                <Text textRole="body" className={NEED_TONE[need.kind]}>
                  {need.text}
                </Text>
                <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
                  {need.jobName}
                  {need.askId === undefined ? "" : " · Open decision"}
                </Text>
              </Pressable>
            ))
          )}
        </Section>
        {blocks.length === 0 ? null : (
          <View className="gap-2">
            <SectionTitle title="Blocks" />
            {blocks.map(({ key, block, stale, job }) => (
              <BlockCard
                key={`${job.id}/${key}`}
                block={block}
                stale={stale}
                job={job}
                nowMs={nowMs}
              />
            ))}
          </View>
        )}
        <Section title="Jobs" subtitle={jobsSummary(built.jobs)}>
          {attention.map((job, index) => (
            <JobRow key={job.id} job={job} nowMs={nowMs} first={index === 0} />
          ))}
          {quiet.length === 0 ? null : (
            <FoldedJobs
              label={quietJobsLabel(quiet.length)}
              jobs={quiet}
              nowMs={nowMs}
              first={attention.length === 0}
            />
          )}
          {noRun.length === 0 ? null : (
            <FoldedJobs
              label={noRunJobsLabel(noRun.length)}
              jobs={noRun}
              nowMs={nowMs}
              first={attention.length === 0 && quiet.length === 0}
            />
          )}
        </Section>
        {desk.data === null
          ? null
          : deskNotes(desk.data, built).map((note) => (
              <Text key={note} textRole="footnote" className="px-2 text-foreground-muted">
                {note}
              </Text>
            ))}
      </View>
    );
  }

  return (
    <View collapsable={false} className="flex-1">
      <AppBar title={deskTitle(slug)} onBack={() => navigation.goBack()} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="w-full gap-5 self-center" style={{ maxWidth: MAX_CONTENT_WIDTH }}>
          <Text textRole="footnote" className="px-2 text-foreground-muted">
            {project}
          </Text>
          {body}
        </View>
      </ScrollView>
    </View>
  );
}

function SectionTitle(props: { readonly title: string; readonly subtitle?: string }) {
  return (
    <View className="gap-0.5 px-2">
      <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
        {props.title}
      </Text>
      {props.subtitle === undefined ? null : (
        <Text textRole="footnote" className="text-foreground-muted">
          {props.subtitle}
        </Text>
      )}
    </View>
  );
}

function Section(props: {
  readonly title: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-2">
      <SectionTitle
        title={props.title}
        {...(props.subtitle === undefined ? {} : { subtitle: props.subtitle })}
      />
      <ListSection>{props.children}</ListSection>
    </View>
  );
}

/** A chart as plain bars: no script, no theme colours to carry, one look for line and bar series. */
function Bars(props: {
  readonly points: ReadonlyArray<SeriesPoint>;
  readonly label: string;
  readonly height: number;
  /** A bar series grows from zero, as on the desktop; otherwise bars span the lowest to the highest reading. */
  readonly fromZero?: boolean;
}) {
  if (props.points.length === 0) return null;
  const values = props.points.map((point) => point.v);
  const high = Math.max(...values);
  const zeroBased = props.fromZero === true && Math.min(...values) >= 0;
  const plotted = plotSeries(props.points, { width: 100, height: 100, pad: 0 });
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.label}
      className="flex-row items-end gap-px"
      style={{ height: props.height }}
    >
      {plotted.map((point, index) => {
        const percent = zeroBased
          ? high === 0
            ? 0
            : (values[index]! / high) * 100
          : 100 - point.y;
        return (
          <View
            // oxlint-disable-next-line react/no-array-index-key -- two readings may share a time
            key={index}
            className={cn(
              "flex-1 rounded-sm bg-adaptive-sky-600-400",
              index < plotted.length - 1 && "opacity-55",
            )}
            // The lowest reading keeps a sliver so every reading shows.
            style={{ height: `${Math.max(6, percent)}%` }}
          />
        );
      })}
    </View>
  );
}

function BlockBody(props: { readonly block: DeskBlock; readonly prominent: boolean }) {
  const { block } = props;
  if (block.type === "stat") {
    const change = statChange(block);
    return (
      <View className="gap-2">
        <Text
          textRole="title"
          className={cn("text-foreground", props.prominent && "text-[44px] leading-[48px]")}
        >
          {withUnit(block.value, block.unit)}
        </Text>
        <Text textRole="footnote" className="text-foreground-muted">
          {[
            change === null || change === 0
              ? null
              : `${change > 0 ? "+" : "−"}${NUMBER.format(Math.abs(change))} since last`,
            block.target === undefined ? null : `Target ${withUnit(block.target, block.unit)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
        <Bars
          points={block.points ?? []}
          label={`${block.title}, last ${block.points?.length ?? 0} readings`}
          height={28}
        />
      </View>
    );
  }
  if (block.type === "series") {
    const first = block.points[0];
    const last = block.points.at(-1);
    if (first === undefined || last === undefined) {
      return (
        <Text textRole="footnote" className="text-foreground-muted">
          No readings yet.
        </Text>
      );
    }
    const values = block.points.map((point) => point.v);
    return (
      <View className="gap-1">
        <Bars
          points={block.points}
          label={`${block.title}: ${block.points.length} readings from ${withUnit(first.v, block.unit)} to ${withUnit(last.v, block.unit)}`}
          height={72}
          fromZero={block.chart === "bar"}
        />
        <Text textRole="footnote" className="text-foreground-muted">
          {`${DAY.format(Date.parse(first.t))} to ${DAY.format(Date.parse(last.t))} · ${withUnit(
            Math.min(...values),
            block.unit,
          )} to ${withUnit(Math.max(...values), block.unit)}`}
        </Text>
      </View>
    );
  }
  if (block.type === "table") {
    const shown = (cell: string | number) =>
      typeof cell === "number" ? NUMBER.format(cell) : cell;
    // One width per column, so a number sits under its header in every row.
    const widths = block.columns.map((column, index) =>
      Math.min(
        192,
        Math.max(
          80,
          8 +
            7 * Math.max(column.length, ...block.rows.map((row) => shown(row[index] ?? "").length)),
        ),
      ),
    );
    return (
      <HorizontalScroll horizontal showsHorizontalScrollIndicator={false}>
        <View className="gap-1">
          {[block.columns, ...block.rows].map((row, rowIndex) => (
            <View
              // oxlint-disable-next-line react/no-array-index-key -- rows have no id
              key={rowIndex}
              className="flex-row gap-4"
            >
              {row.map((cell, cellIndex) => (
                <Text
                  // oxlint-disable-next-line react/no-array-index-key -- cells have no id
                  key={cellIndex}
                  textRole="footnote"
                  className={
                    rowIndex === 0 ? "font-t3-medium text-foreground-muted" : "text-foreground"
                  }
                  style={{ width: widths[cellIndex] }}
                  numberOfLines={2}
                >
                  {shown(cell)}
                </Text>
              ))}
            </View>
          ))}
        </View>
      </HorizontalScroll>
    );
  }
  if (block.type === "text") {
    return (
      <Text textRole="body" className="text-foreground">
        {plainMarkdown(block.markdown)}
      </Text>
    );
  }
  return <ItemList block={block} />;
}

function ItemList(props: { readonly block: Extract<DeskBlock, { type: "items" }> }) {
  const [all, setAll] = useState(false);
  const items = newestItems(props.block);
  const shown = all ? items : items.slice(0, ITEMS_SHOWN);
  return (
    <View className="gap-2">
      {shown.map((item) => {
        const href = safeHref(item.url);
        return (
          <Pressable
            key={itemKey(item)}
            accessibilityRole={href === undefined ? undefined : "link"}
            disabled={href === undefined}
            onPress={() => href !== undefined && openUrl(href)}
            className="gap-0.5 active:opacity-70"
          >
            <Text textRole="body" numberOfLines={1} className="text-foreground">
              {item.title}
            </Text>
            <Text textRole="footnote" numberOfLines={1} className="text-foreground-muted">
              {`${DAY.format(Date.parse(item.at))}${item.note === undefined ? "" : ` · ${item.note}`}`}
            </Text>
          </Pressable>
        );
      })}
      {items.length > ITEMS_SHOWN ? (
        <Pressable accessibilityRole="button" onPress={() => setAll(!all)} hitSlop={6}>
          <Text textRole="footnote" className="text-foreground-muted">
            {all ? "Show fewer" : `Show all ${items.length}`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function BlockCard(props: {
  readonly block: DeskBlock;
  readonly stale: boolean;
  readonly job: DeskJob;
  readonly nowMs: number;
  /** A header block: a stat shows its number larger. */
  readonly prominent?: boolean;
}) {
  const { block, job } = props;
  const label = jobLabel(job);
  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <Text textRole="body" numberOfLines={1} className="min-w-0 shrink font-t3-medium">
          {block.title}
        </Text>
        {props.stale || isStale(block, props.nowMs) ? (
          <Text textRole="footnote" className="text-warning-foreground">
            Out of date
          </Text>
        ) : null}
      </View>
      {block.alert === undefined ? null : (
        <Text textRole="footnote" className="text-warning-foreground">
          {block.alert.text}
        </Text>
      )}
      <BlockBody block={block} prominent={props.prominent === true} />
      <Text textRole="footnote" className="text-foreground-muted">
        {`From ${label.detail === null ? label.main : `${label.main} (${label.detail})`}, run by ${job.owner} on ${job.home}, as of ${DAY.format(Date.parse(block.as_of))}`}
      </Text>
    </View>
  );
}

function JobRow(props: { readonly job: DeskJob; readonly nowMs: number; readonly first: boolean }) {
  const { job } = props;
  const label = jobLabel(job);
  const [open, setOpen] = useState(false);
  // Hermes has no Array#toReversed.
  const ticks = [...job.runs].reverse();
  const noRun = hasNoRunRecorded(job);
  return (
    <View className={cn(!props.first && "border-t border-border-subtle")}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-12 flex-row items-center gap-3 bg-card px-4 py-3 active:opacity-70"
      >
        <View
          className={cn(
            "size-2.5 rounded-full",
            noRun && job.health === "healthy" ? "bg-subtle-strong" : HEALTH_DOT[job.health],
          )}
        />
        <Text textRole="body" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
          {label.main}
          {label.detail === null ? null : (
            <Text textRole="footnote" className="text-foreground-muted">{` ${label.detail}`}</Text>
          )}
        </Text>
        {job.sharing.state === "off" ? (
          <Text textRole="footnote" numberOfLines={1} className="shrink text-foreground-muted">
            Sharing off
          </Text>
        ) : noRun ? (
          <Text textRole="footnote" numberOfLines={1} className="shrink text-foreground-muted">
            {NO_RUN_RECORDED}
          </Text>
        ) : (
          <View className="flex-row items-center gap-0.5">
            {ticks.map((run) => (
              <View key={run.id} className={cn("h-3 w-1 rounded-sm", TICK[run.status])} />
            ))}
          </View>
        )}
      </Pressable>
      {open ? (
        <View className="gap-2 bg-card px-4 pb-3">
          {job.sharing.state === "off" ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {`Its runs and findings are not shared (turned off by ${job.sharing.by}). Health still shows.`}
            </Text>
          ) : job.runs.length === 0 ? (
            <Text textRole="footnote" className="text-foreground-muted">
              {noRunsListedText(job)}
            </Text>
          ) : (
            job.runs.map((run) => {
              const href = run.url === undefined ? undefined : safeHref(run.url);
              const sentence =
                run.status === "failed"
                  ? (run.reason ?? "Failed, reason not available")
                  : run.result;
              return (
                <View key={run.id} className="gap-0.5">
                  <Text textRole="footnote" className="text-foreground">
                    {`${STATUS_WORD[run.status]} · ${DAY.format(Date.parse(run.started_at))}`}
                  </Text>
                  {sentence === undefined ? null : (
                    <Text textRole="footnote" className="text-foreground-muted">
                      {sentence}
                    </Text>
                  )}
                  {href === undefined ? null : (
                    <Pressable accessibilityRole="link" onPress={() => openUrl(href)} hitSlop={6}>
                      <Text textRole="footnote" className="text-foreground underline">
                        Output
                      </Text>
                    </Pressable>
                  )}
                </View>
              );
            })
          )}
        </View>
      ) : null}
    </View>
  );
}

/** Jobs behind one closed row: "9 jobs, all healthy" or "3 jobs, no run recorded". */
function FoldedJobs(props: {
  readonly label: string;
  readonly jobs: ReadonlyArray<DeskJob>;
  readonly nowMs: number;
  readonly first: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View className={cn(!props.first && "border-t border-border-subtle")}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-12 justify-center bg-card px-4 py-3 active:opacity-70"
      >
        <Text textRole="body" className="text-foreground-muted">
          {props.label}
        </Text>
      </Pressable>
      {open
        ? props.jobs.map((job) => (
            <JobRow key={job.id} job={job} nowMs={props.nowMs} first={false} />
          ))
        : null}
    </View>
  );
}
