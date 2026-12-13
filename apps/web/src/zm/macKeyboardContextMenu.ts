import type { KeyboardEvent } from "react";

import { isMacPlatform } from "~/lib/utils";

/**
 * Sends Shift+F10 and the menu key as a contextmenu event on a focused link, as Chromium does on
 * Linux and Windows. On macOS it sends none, and a link's menu has no other keyboard way in.
 */
export function openMacKeyboardContextMenu(event: KeyboardEvent<HTMLElement>): void {
  if (
    !isMacPlatform(navigator.platform) ||
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) ||
    !(event.target instanceof HTMLAnchorElement)
  )
    return;
  event.preventDefault();
  const rect = event.target.getBoundingClientRect();
  event.target.dispatchEvent(
    // A PointerEvent keeps button -1 (a MouseEvent clamps it to 0), which contextMenuSourceOf
    // reads as a keyboard-opened menu.
    new PointerEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: -1,
      clientX: rect.left,
      clientY: rect.bottom,
    }),
  );
}
