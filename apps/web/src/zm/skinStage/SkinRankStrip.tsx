import { useEffect, useSyncExternalStore, type CSSProperties } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useActiveProjectTarget } from "~/hooks/useActiveProjectTarget";
import { useEnvironmentQuery } from "~/state/query";

import { zmRank } from "../state";
import { skinBannerStyle, useSkinThemeId } from "./SkinBanner";
import { showSkinMoment } from "./skinOverlay";
import { skinMedal, skinMedalHeadline, skinRank, weekStreak } from "./skinRank";
import { playSkinSting } from "./skinSound";

const SEEN_KEY = "z3.skin-rank-seen";
const number = new Intl.NumberFormat();

interface Seen {
  readonly points: number;
  /** `repo#number` of the newest merge seen. */
  readonly latest: string | null;
  /** The Monday of the week last seen, and the medal tier it had then. */
  readonly week?: string;
  readonly medal?: number;
}

function readSeen(): Record<string, Seen> {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}") as Record<string, Seen>;
  } catch {
    return {};
  }
}

function writeSeen(seen: Record<string, Seen>): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // A private window has no storage; ceremonies just don't fire there.
  }
}

// The "+points" float for the newest merge: set from the effect below, cleared when it ends.
type Gain = { readonly project: string; readonly key: string; readonly points: number } | null;
let currentGain: Gain = null;
const gainListeners = new Set<() => void>();
const setGain = (gain: Gain) => {
  currentGain = gain;
  for (const listener of gainListeners) listener();
};
const subscribeGain = (listener: () => void) => {
  gainListeners.add(listener);
  return () => gainListeners.delete(listener);
};

const placeText = (standing: { place: number | null; of: number }) =>
  standing.place === null ? `unranked of ${standing.of}` : `#${standing.place} of ${standing.of}`;

/** The open project's rank while a skin plays; the strip and the account badge share one read. */
function useSkinRank() {
  const themeId = useSkinThemeId();
  const target = useActiveProjectTarget();
  const query = useEnvironmentQuery(
    themeId === null || target === null
      ? null
      : zmRank({ environmentId: target.environmentId, input: { cwd: target.cwd } }),
  );
  const data = query.data;
  return {
    themeId,
    target,
    query,
    data,
    rank: data ? skinRank(themeId, data.lifetime.points) : null,
  };
}

/** Beside the GitHub account chip: your rank title and all-time place. */
export function SkinRankBadge() {
  const { themeId, data, rank } = useSkinRank();
  const style = themeId === null ? null : skinBannerStyle(themeId);
  if (!data || !rank || !style || themeId === null) return null;
  const { place } = data.standing.lifetime;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-z3-skin="rank-badge"
            data-skin-rank={themeId}
            tabIndex={0}
            style={{ fontFamily: style.title.fontFamily, fontStyle: style.title.fontStyle }}
          >
            {rank.title}
            {place === null ? null : <span data-z3-skin="rank-badge-place">#{place}</span>}
          </span>
        }
      />
      <TooltipPopup side="top">
        {number.format(data.lifetime.points)} points · {placeText(data.standing.lifetime)} all time
        · {placeText(data.standing.week)} this week
      </TooltipPopup>
    </Tooltip>
  );
}

/** Under the poster: rank, place, this week's medal and streak, and the leaderboard on hover. */
export function SkinRankStrip() {
  const { themeId, target, query, data, rank } = useSkinRank();
  const style = themeId === null ? null : skinBannerStyle(themeId);
  const gain = useSyncExternalStore(
    subscribeGain,
    () => currentGain,
    () => null,
  );

  const reposKey = data ? `${data.login}|${data.repos.join(",")}` : null;
  const points = data?.lifetime.points;
  const latestKey = data?.latest ? `${data.latest.repo}#${data.latest.number}` : null;
  const latestPoints = data?.latest?.points ?? 0;
  const weekStart = data?.weeks.at(-1)?.start ?? null;
  const weekPoints = data?.week.points ?? 0;
  const lastWeekPoints = data?.lastWeek.points ?? 0;
  const lastWeekPlace = data ? placeText(data.standing.lastWeek) : "";
  // The streak as it stood when last week closed, for its recap.
  const streakAtClose = data ? weekStreak(data.weeks.slice(0, -1)) : 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- compares against what this browser saw last (localStorage) to fire each ceremony once: promotion, the week's recap, a medal, a "+points"
  useEffect(() => {
    if (themeId === null || reposKey === null || points === undefined || weekStart === null) return;
    const seen = readSeen();
    const before = seen[reposKey];
    const medal = skinMedal(themeId, weekPoints);
    // A first look, or one saved before weeks were tracked, only sets the baseline.
    if (before?.week !== undefined) {
      const was = skinRank(themeId, before.points);
      const now = skinRank(themeId, points);
      const lastMedal = skinMedal(themeId, lastWeekPoints);
      const rolledOver = before.week !== weekStart;
      if (rolledOver && lastWeekPoints > 0) {
        showSkinMoment(
          {
            kind: "intro",
            themeId,
            headline: "WEEK CLOSED",
            line: [
              lastMedal?.name ?? "No medal",
              `${lastWeekPlace} last week`,
              streakAtClose > 1 ? `${streakAtClose}-week streak` : null,
            ]
              .filter(Boolean)
              .join(" · "),
          },
          { queue: true },
        );
      }
      if (was && now && now.index > was.index) {
        showSkinMoment(
          { kind: "intro", themeId, headline: "PROMOTED", line: now.title },
          { queue: true },
        );
        playSkinSting(themeId);
      }
      const medalBefore = rolledOver ? -1 : (before.medal ?? -1);
      if (medal && medal.tier >= 0 && medal.tier > medalBefore) {
        showSkinMoment(
          { kind: "intro", themeId, headline: skinMedalHeadline(themeId), line: medal.name ?? "" },
          { queue: true },
        );
        playSkinSting(themeId);
      }
      if (latestKey !== null && latestKey !== before.latest) {
        setGain({ project: reposKey, key: latestKey, points: latestPoints });
      }
    }
    writeSeen({
      ...seen,
      [reposKey]: { points, latest: latestKey, week: weekStart, medal: medal?.tier ?? -1 },
    });
  }, [
    themeId,
    reposKey,
    points,
    latestKey,
    latestPoints,
    weekStart,
    weekPoints,
    lastWeekPoints,
    lastWeekPlace,
    streakAtClose,
  ]);

  const title = rank?.title;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts the rank on the message bubble's skin tag, a CSS variable outside React
  useEffect(() => {
    if (!title) return;
    const root = document.documentElement;
    root.style.setProperty("--z3m-rank", JSON.stringify(` · FROM ${title.toUpperCase()}`));
    return () => {
      root.style.removeProperty("--z3m-rank");
    };
  }, [title]);

  if (themeId === null || target === null) return null;
  if (!data) {
    // The first read of a long history takes GitHub a minute or more; later reads are cached.
    if (!query.isPending && query.error === null) return null;
    return (
      <div data-z3-skin="rank" data-skin-rank={themeId}>
        <span data-z3-skin="rank-note">
          {query.error === null ? "Counting merged PRs…" : `No rank: ${query.error}`}
        </span>
      </div>
    );
  }
  if (!rank || !style) return null;
  const { lifetime, week, standing, leaders } = data;
  const medal = skinMedal(themeId, week.points);
  const streak = weekStreak(data.weeks);
  // The poster's type, not its colours: those are for the poster's scene, not the sidebar.
  const { fontFamily, fontStyle, fontWeight, fontVariant, letterSpacing } = style.title;
  const titleFont = { fontFamily, fontStyle, fontWeight, fontVariant, letterSpacing };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            data-z3-skin="rank"
            data-skin-rank={themeId}
            role="group"
            tabIndex={0}
            aria-label={`${rank.title}: ${number.format(lifetime.points)} points, ${placeText(standing.lifetime)} all time`}
          >
            <span data-z3-skin="rank-head">
              <span data-z3-skin="rank-title" style={titleFont}>
                {rank.title}
              </span>
              <span data-z3-skin="rank-points">{number.format(lifetime.points)}</span>
              {gain && gain.project === reposKey ? (
                <span
                  aria-hidden
                  data-z3-skin="rank-gain"
                  key={gain.key}
                  onAnimationEnd={() => setGain(null)}
                >
                  +{gain.points}
                </span>
              ) : null}
            </span>
            <span aria-hidden data-z3-skin="rank-bar">
              <span style={{ "--z3-rank-progress": rank.progress } as CSSProperties} />
            </span>
            <span data-z3-skin="rank-note">
              {placeText(standing.lifetime)} all time
              {rank.next
                ? ` · ${number.format(rank.next.at - lifetime.points)} to ${rank.next.title}`
                : " · top rank"}
            </span>
            <span data-z3-skin="rank-note" data-z3-medal={medal?.tier ?? -1}>
              {medal?.name ?? "No medal yet"} · {placeText(standing.week)} this week
            </span>
            <span data-z3-skin="rank-note">
              {medal?.next
                ? `${number.format(medal.next.at - week.points)} to ${medal.next.name}`
                : "Top medal this week"}
              {streak > 1 ? ` · ${streak}-week streak` : null}
            </span>
          </div>
        }
      />
      <TooltipPopup side="right">
        <span data-z3-skin="leaderboard">
          <Leaders title="This week" login={data.login} leaders={leaders.week} />
          <Leaders title="All time" login={data.login} leaders={leaders.lifetime} />
          <span className="block text-muted-foreground">
            {number.format(lifetime.prs)} merged PRs by you, +{number.format(lifetime.additions)} /
            −{number.format(lifetime.deletions)} lines, in {data.repos.join(", ")}. 10 points a PR,
            plus 1 per 100 lines (up to 2,000). Bots don't count.
          </span>
        </span>
      </TooltipPopup>
    </Tooltip>
  );
}

function Leaders(props: {
  title: string;
  login: string;
  leaders: ReadonlyArray<{ login: string; prs: number; points: number }>;
}) {
  if (props.leaders.length === 0) return null;
  return (
    <span className="mb-2 block">
      <span className="block font-medium">{props.title}</span>
      {props.leaders.map((leader, index) => (
        <span
          key={leader.login}
          className="flex gap-2 tabular-nums"
          data-z3-you={leader.login === props.login ? "" : undefined}
        >
          <span className="w-4 text-muted-foreground">{index + 1}</span>
          <span className="flex-1">@{leader.login}</span>
          <span className="text-muted-foreground">{leader.prs} PRs</span>
          <span>{number.format(leader.points)}</span>
        </span>
      ))}
    </span>
  );
}
