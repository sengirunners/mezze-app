let zmCount = 0;
let threadCount = 0;

export const setZmBadgeCount = (count: number) => {
  zmCount = count;
};

export const lastThreadBadgeCount = () => threadCount;

/**
 * T3's badge count plus the open zm asks. Only while unfocused: the desktop zeroes the badge
 * on focus and tells the page, which would send the asks right back, forever.
 */
export function withZmBadge(count: number): number {
  threadCount = count;
  return typeof document !== "undefined" && document.hasFocus() ? count : count + zmCount;
}
