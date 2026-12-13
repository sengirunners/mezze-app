import type { BrandIdentity } from "@t3tools/zm-brand/identity";

/** The release tags `.github/workflows/zm-z3-nightly.yml` publishes. */
const NIGHTLY_TAG_PREFIX = "z3-nightly-";
export const NIGHTLY_MANIFEST = "z3-nightly.json";

/** `z3-nightly.json`, attached to each nightly release by the workflow. */
export interface NightlyManifest {
  readonly tag: string;
  readonly version: string;
  /** Full SHA of the main commit the release was built from. */
  readonly commit: string;
  readonly identity: BrandIdentity;
  readonly assets: Readonly<Record<string, { readonly name: string; readonly sha256: string }>>;
}

/** `owner/repo` of a GitHub clone URL (https or ssh), or null for any other host. */
export function githubSlug(url: string | null | undefined): string | null {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(
      url?.trim() ?? "",
    );
  return match ? `${match[1]}/${match[2]}` : null;
}

interface ReleaseRow {
  readonly tag_name?: unknown;
  readonly draft?: unknown;
  readonly assets?: unknown;
}

/**
 * The tags of the published nightlies in `gh api repos/<slug>/releases` output, newest first (as
 * GitHub lists them), that carry every file in `needs`: the manifest, and its signature when the
 * caller will check one.
 */
export function nightlyTags(
  releasesJson: string,
  needs: ReadonlyArray<string> = [NIGHTLY_MANIFEST],
): ReadonlyArray<string> {
  let rows: unknown;
  try {
    rows = JSON.parse(releasesJson);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const tags: Array<string> = [];
  for (const row of rows as ReadonlyArray<ReleaseRow>) {
    if (
      typeof row?.tag_name !== "string" ||
      !row.tag_name.startsWith(NIGHTLY_TAG_PREFIX) ||
      row.draft === true ||
      !Array.isArray(row.assets)
    ) {
      continue;
    }
    const names = new Set(row.assets.map((asset) => (asset as { name?: unknown } | null)?.name));
    if (needs.every((name) => names.has(name)) && !tags.includes(row.tag_name)) {
      tags.push(row.tag_name);
    }
  }
  return tags;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads a manifest; null for anything that is not one this updater understands. */
export function parseNightlyManifest(text: string): NightlyManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.schema !== "z3-nightly-v1") return null;
  const { tag, version, commit, identity, assets } = parsed;
  if (
    typeof tag !== "string" ||
    !tag.startsWith(NIGHTLY_TAG_PREFIX) ||
    typeof version !== "string" ||
    typeof commit !== "string" ||
    !/^[0-9a-f]{40}$/i.test(commit) ||
    !isRecord(identity) ||
    !Object.values(identity).every((value) => typeof value === "string") ||
    !isRecord(assets)
  ) {
    return null;
  }
  const checked: Record<string, { name: string; sha256: string }> = {};
  for (const [arch, asset] of Object.entries(assets)) {
    if (
      isRecord(asset) &&
      typeof asset.name === "string" &&
      /^\w[\w.-]*\.zip$/.test(asset.name) &&
      typeof asset.sha256 === "string" &&
      /^[0-9a-f]{64}$/i.test(asset.sha256)
    ) {
      checked[arch] = { name: asset.name, sha256: asset.sha256.toLowerCase() };
    }
  }
  return { tag, version, commit, identity: identity as unknown as BrandIdentity, assets: checked };
}

/**
 * What `gh api repos/<repo>/compare/<release commit>...<running commit>` says about the running
 * app: true when it is at or past the release, false when the release is ahead (or GitHub does not
 * know the running commit, a build from a branch never pushed: offered the release, as a source
 * build offers main's head). Any other failure throws: an update must not be decided blind.
 */
export function runningIsCurrent(compared: {
  readonly ok: boolean;
  readonly out: string;
}): boolean {
  if (compared.ok) return runningIsAtOrPastRelease(compared.out);
  if (/\(HTTP 404\)/.test(compared.out)) return false;
  throw new Error(`Could not compare this app with the newest nightly: ${compared.out}`);
}

/** Whether GitHub's compare status of `<release commit>...<running commit>` says main's head is not newer. */
const runningIsAtOrPastRelease = (status: string) => status === "identical" || status === "ahead";

/** Whether the nightly was built with the running app's identity, the only kind that may replace it. */
export function sameIdentity(a: BrandIdentity, b: BrandIdentity): boolean {
  const left = a as unknown as Record<string, string>;
  const right = b as unknown as Record<string, string>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}
