// A played skin's ranks: merged PRs (see zm-client rank.ts for the points) climb the ladder.

/** Points where each rank starts; the ladders below name them per skin. */
const THRESHOLDS = [0, 100, 1_000, 5_000, 25_000, 100_000] as const;

const LADDERS: Readonly<Record<string, ReadonlyArray<string>>> = {
  commune: [
    "Comrade",
    "Brigade Leader",
    "Commissar",
    "Hero of Socialist Labour",
    "Politburo",
    "General Secretary",
  ],
  coop: ["Shopper", "Member", "Volunteer", "Board Member", "Treasurer", "Founding Grower"],
  chicago: [
    "Intern",
    "Analyst",
    "Associate",
    "Vice President",
    "Managing Director",
    "Nobel Laureate",
  ],
  desert: [
    "Water Carrier",
    "Scout",
    "Harvester Crew",
    "Rig Captain",
    "Spice Baron",
    "Lord of the Deep Sand",
  ],
  presbyterian: [
    "Congregant",
    "Deacon",
    "Elder",
    "Clerk of Session",
    "Moderator",
    "Moderator of the General Assembly",
  ],
};

export interface SkinRank {
  readonly index: number;
  readonly title: string;
  readonly next: { readonly title: string; readonly at: number } | null;
  /** 0 to 1 of the way from this rank's start to the next's; 1 at the top. */
  readonly progress: number;
}

export function skinRank(themeId: string | null, points: number): SkinRank | null {
  const ladder = themeId === null ? undefined : LADDERS[themeId];
  if (!ladder) return null;
  let index = 0;
  while (index + 1 < THRESHOLDS.length && points >= THRESHOLDS[index + 1]!) index += 1;
  const start = THRESHOLDS[index]!;
  const nextAt = THRESHOLDS[index + 1];
  return {
    index,
    title: ladder[index]!,
    next: nextAt === undefined ? null : { title: ladder[index + 1]!, at: nextAt },
    progress: nextAt === undefined ? 1 : (points - start) / (nextAt - start),
  };
}

/** Weekly medal tiers: bronze is one merged PR, gold about a dozen. */
const MEDAL_POINTS = [10, 50, 150] as const;

const MEDALS: Readonly<Record<string, readonly [string, string, string]>> = {
  commune: ["Quota met", "Overfulfilled", "Stakhanovite"],
  coop: ["Good harvest", "Bumper crop", "Blue ribbon"],
  chicago: ["Met estimates", "Beat estimates", "Record quarter"],
  desert: ["Water ration", "Spice haul", "Mother lode"],
  presbyterian: ["Present", "Faithful", "Blessed"],
};

/** The ceremony's headline when a week's medal is earned. */
const MEDAL_HEADLINES: Readonly<Record<string, string>> = {
  commune: "QUOTA REPORT",
  coop: "MARKET DAY",
  chicago: "EARNINGS CALL",
  desert: "HARVEST TALLY",
  presbyterian: "SUNDAY BULLETIN",
};

export interface SkinMedal {
  /** -1 with no medal yet; 0 bronze, 1 silver, 2 gold. */
  readonly tier: number;
  readonly name: string | null;
  readonly next: { readonly name: string; readonly at: number } | null;
}

export function skinMedal(themeId: string | null, points: number): SkinMedal | null {
  const names = themeId === null ? undefined : MEDALS[themeId];
  if (!names) return null;
  let tier = -1;
  while (tier + 1 < MEDAL_POINTS.length && points >= MEDAL_POINTS[tier + 1]!) tier += 1;
  const nextAt = MEDAL_POINTS[tier + 1];
  return {
    tier,
    name: tier < 0 ? null : names[tier]!,
    next: nextAt === undefined ? null : { name: names[tier + 1]!, at: nextAt },
  };
}

export const skinMedalHeadline = (themeId: string) => MEDAL_HEADLINES[themeId] ?? "THIS WEEK";

/** Weeks in a row with a medal, ending last week; this week counts once it has one. */
export function weekStreak(weeks: ReadonlyArray<{ readonly points: number }>): number {
  const earned = (week: { readonly points: number }) => week.points >= MEDAL_POINTS[0];
  let streak = 0;
  let index = weeks.length - 1;
  if (index >= 0 && !earned(weeks[index]!)) index -= 1;
  while (index >= 0 && earned(weeks[index]!)) {
    streak += 1;
    index -= 1;
  }
  return streak;
}
