import type { KeybindingCommand } from "@t3tools/contracts";

/**
 * Whether an issue opened over the chat covers `element` (the composer). ChatView marks the
 * covered canvas with `data-zm-issue-covered` beside `inert`. Keyed on that marker, not on
 * `[inert]`: upstream's own inert states (a maximized panel, a checkpoint revert) keep their
 * upstream behavior.
 */
export const zmIssueCovers = (element: Element | null | undefined): boolean =>
  element?.closest("[data-zm-issue-covered]") != null;

// Dictation guards itself: under an issue its chord may still finish a recording in flight.
const actsOnComposer = (command: KeybindingCommand) =>
  command === "modelPicker.toggle" ||
  command === "thread.steerQueuedMessage" ||
  (command.startsWith("composer.") && command !== "composer.dictation");

/**
 * Swallows a chord that acts on a composer an issue covers, so it neither reaches the hidden
 * composer nor falls through to the browser (Mod+Shift+A tab search, Mod+Shift+M profiles).
 */
export function zmIssueSwallowsChord(
  command: KeybindingCommand,
  composer: Element | null | undefined,
  event: KeyboardEvent,
): boolean {
  if (!actsOnComposer(command) || !zmIssueCovers(composer)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/**
 * Where a closing command palette returns focus while an issue covers the chat: where it came
 * from if that is not under the covered chat, else the issue. `undefined` when no issue is open.
 */
export function zmIssuePaletteFocus(
  returnFocus: HTMLElement | boolean,
): HTMLElement | false | undefined {
  const stage = document.querySelector<HTMLElement>("[data-zm-issue-stage]");
  // Settings and Usage draw over the chat and leave it mounted: theirs is the focus there.
  if (!stage || stage.closest("[inert]") || document.querySelector("[data-app-modal]")) {
    return undefined;
  }
  if (returnFocus instanceof HTMLElement && !returnFocus.closest("[inert]")) return returnFocus;
  stage.focus({ preventScroll: true });
  return false;
}
