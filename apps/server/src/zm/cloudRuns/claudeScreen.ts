/**
 * What Claude Code's terminal screens say. This is terminal text, not a contract: a release can
 * reword it, so every reading of it lives here, and one that fails is an error carrying the
 * screen, never a guess.
 */

/** Claude Code's first start in an untrusted folder; its highlighted answer exits. */
export const isTrustPrompt = (text: string) =>
  /\btrust\b[^\n]*\bfolder\b/i.test(text) && text.includes("No, exit");

export interface OfferedEnvironment {
  /** What the picker names it. */
  readonly name: string;
  /** The vendor's id, the line under the name. */
  readonly id: string;
}

export type Picker =
  /** `/remote-env` is not on screen (yet). */
  | { readonly kind: "absent" }
  | { readonly kind: "loading" }
  /** "No remote environments yet": the account has none. */
  | { readonly kind: "empty" }
  | { readonly kind: "list"; readonly environments: ReadonlyArray<OfferedEnvironment> }
  /** The picker is up, but its lines are not the name-then-id pairs read here. */
  | { readonly kind: "unreadable" };

/** The picker's key hints; the title above them is decoration and has changed between releases. */
const FOOTER = /Enter to select|Esc to cancel/i;
const NO_DEFAULT = /None of these is your default/i;
/** A whole word, so an id with `-` or `.` in it is never cut short. */
const ID = /(?<=^|\s)(?:env|ccpool)_[A-Za-z0-9][A-Za-z0-9_.:-]*(?=\s|$)/;
/** A frame or rule line: box-drawing and block characters only. */
const RULE = /^[\s\u2500-\u259f]*$/u;
/** The cursor mark, a list number or a bullet in front of a name. */
const LEADING = /^(?:[\s❯>›▶▸●○◉◯✔✓*·•-]+|\d+[.)]\s+)+/u;
/** The default's mark after a name. */
const TRAILING = /(?:\s+[✔✓●]|\s*[([](?:default|current|selected)[)\]])+\s*$/iu;

/** A box's side bars, when a release draws the picker inside a frame. */
const BARS = /^[\s\u2502\u2503]+|[\s\u2502\u2503]+$/gu;

const nameOf = (line: string) =>
  line.replace(BARS, "").replace(LEADING, "").replace(TRAILING, "").replace(BARS, "");

/**
 * Reads the `/remote-env` picker off a screen's lines by what it holds, not by its title: the
 * cancel hint, then name lines each followed by an id line, or "No remote environments yet".
 */
export const readPicker = (lines: ReadonlyArray<string>): Picker => {
  // The newest hint: older ones may be scrolled-up history.
  let footer = -1;
  lines.forEach((line, index) => {
    if (FOOTER.test(line)) footer = index;
  });
  // Without its hint the picker is not up, or still being painted.
  if (footer === -1) {
    return /Loading environments/i.test(lines.join("\n"))
      ? { kind: "loading" }
      : { kind: "absent" };
  }
  const body = lines.slice(0, footer);
  if (/No remote environments yet/i.test(body.join("\n"))) return { kind: "empty" };

  const environments: Array<OfferedEnvironment> = [];
  let name: string | null = null;
  for (const line of body) {
    const trimmed = line.trim();
    if (trimmed === "" || RULE.test(trimmed) || NO_DEFAULT.test(trimmed)) continue;
    const id = ID.exec(trimmed);
    if (id === null) {
      name = nameOf(trimmed);
      continue;
    }
    // A name and its id on one line also reads.
    const named = nameOf(trimmed.slice(0, id.index)) || name;
    // An id with no name above it is some other text that mentions one.
    if (named) environments.push({ name: named, id: id[0] });
    name = null;
  }
  if (environments.length > 0) return { kind: "list", environments };
  return /Loading environments/i.test(body.join("\n"))
    ? { kind: "loading" }
    : { kind: "unreadable" };
};
