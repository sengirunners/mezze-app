import {
  DEFAULT_KEY_GROUP,
  type ZmKeyGroupImportResult,
  type ZmKeyGroupList,
  type ZmKeyGroupView,
  type ZmKeyView,
} from "@t3tools/zm-client/keyGroups";

export interface ZmKeyState {
  readonly kind: "ready" | "cooling" | "failed" | "disabled";
  readonly label: string;
}

/** What a key row says it is doing: disabled beats failed, which beats cooling. */
export function zmKeyState(key: ZmKeyView, now: number): ZmKeyState {
  if (!key.enabled) return { kind: "disabled", label: "Disabled" };
  if (key.failed !== undefined) return { kind: "failed", label: `Failed: ${key.failed}` };
  if (key.coolingUntil !== undefined && key.coolingUntil > now) {
    const until = new Date(key.coolingUntil).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
    const why = key.lastError ? ` · ${key.lastError}` : "";
    return { kind: "cooling", label: `Cooling until ${until}${why}` };
  }
  return { kind: "ready", label: "Ready" };
}

/** The new fill order after moving the key at `index` by `delta`, or null at an end. */
export function zmMovedKeyIds(
  keys: ReadonlyArray<ZmKeyView>,
  index: number,
  delta: -1 | 1,
): ReadonlyArray<string> | null {
  const target = index + delta;
  if (index < 0 || index >= keys.length || target < 0 || target >= keys.length) return null;
  const ids = keys.map((key) => key.id);
  [ids[index], ids[target]] = [ids[target]!, ids[index]!];
  return ids;
}

/** The server's groups, with the default group listed first-and-empty when none exists yet. */
export function zmVisibleGroups(list: ZmKeyGroupList): ReadonlyArray<ZmKeyGroupView> {
  return list.groups.length > 0
    ? list.groups
    : [{ group: DEFAULT_KEY_GROUP, keys: [], oneShot: false }];
}

/** What consumers on the server's machine set as `ANTHROPIC_BASE_URL`. */
export const zmKeyGroupBaseUrl = (port: number, group: string) =>
  `http://127.0.0.1:${port}/api/zm/key-groups/${group}`;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function zmImportSummary(result: ZmKeyGroupImportResult): string {
  const parts = [`Added ${plural(result.addedCount, "key")}`];
  if (result.added.length > 0) parts.push(`(${result.added.join(", ")})`);
  parts.push(`· ${result.skippedCount} already in the group`);
  if (result.skipped.length > 0) parts.push(`(${result.skipped.join(", ")})`);
  if (result.invalidCount > 0) parts.push(`· ${result.invalidCount} not usable`);
  return parts.join(" ");
}
