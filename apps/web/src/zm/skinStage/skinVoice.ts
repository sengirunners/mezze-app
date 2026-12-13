// A played skin renames the app's chrome in its own words. Upstream hard-codes that text, so this
// swaps whole text nodes and placeholders that exactly match a word list, and restores them when
// the skin stops. Transcript rows, code and editable text are never touched.

const SKIP =
  '[data-timeline-row-id], pre, code, textarea, [contenteditable="true"], [role="tree"], [data-z3-skin]';
// Detached renamed nodes are dropped once the books grow past this.
const PRUNE_AT = 64;
const PLACEHOLDER = "placeholder";

let words: ReadonlyMap<string, string> = new Map();
let longestWord = 0;
let observer: MutationObserver | null = null;
/** Each renamed node: the text React gave it, and what we wrote. */
const renamed = new Map<Text, { original: string; written: string }>();
const originalPlaceholders = new Map<HTMLInputElement, string>();

function rewriteText(node: Text): void {
  const raw = node.nodeValue ?? "";
  const mine = renamed.get(node);
  if (mine?.written === raw) return;
  // Anything else in a node we renamed is React's own write, so its old original is stale.
  if (mine) renamed.delete(node);
  // Streamed transcript text is long; skip it before trimming.
  if (raw.length > longestWord + 8) return;
  const next = words.get(raw.trim());
  if (next === undefined || node.parentElement?.closest(SKIP)) return;
  const written = raw.replace(raw.trim(), next);
  renamed.set(node, { original: raw, written });
  node.nodeValue = written;
}

function prune(): void {
  if (renamed.size > PRUNE_AT) {
    for (const node of renamed.keys()) if (!node.isConnected) renamed.delete(node);
  }
  if (originalPlaceholders.size > PRUNE_AT) {
    for (const input of originalPlaceholders.keys()) {
      if (!input.isConnected) originalPlaceholders.delete(input);
    }
  }
}

function rewritePlaceholder(input: HTMLInputElement): void {
  const current = input.getAttribute(PLACEHOLDER);
  const next = current === null ? undefined : words.get(current);
  if (next === undefined || current === null) return;
  if (!originalPlaceholders.has(input)) originalPlaceholders.set(input, current);
  input.setAttribute(PLACEHOLDER, next);
}

function rewriteTree(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    rewriteText(root as Text);
    return;
  }
  if (!(root instanceof Element) || root.closest(SKIP)) return;
  if (root instanceof HTMLInputElement) rewritePlaceholder(root);
  for (const input of root.querySelectorAll<HTMLInputElement>(`input[${PLACEHOLDER}]`)) {
    rewritePlaceholder(input);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) rewriteText(node as Text);
}

function onMutations(records: ReadonlyArray<MutationRecord>): void {
  for (const record of records) {
    if (record.type === "characterData") rewriteText(record.target as Text);
    else if (record.type === "attributes" && record.target instanceof HTMLInputElement) {
      rewritePlaceholder(record.target);
    } else for (const node of record.addedNodes) rewriteTree(node);
  }
  // Our own writes queue records too; none of them can match again, so drop them.
  observer?.takeRecords();
  prune();
}

function restore(): void {
  for (const [node, { original, written }] of renamed) {
    if (node.isConnected && node.nodeValue === written) node.nodeValue = original;
  }
  for (const [input, raw] of originalPlaceholders) input.setAttribute(PLACEHOLDER, raw);
  renamed.clear();
  originalPlaceholders.clear();
}

/** Null stops the voice and puts every renamed word back. */
export function applySkinVoice(next: Readonly<Record<string, string>> | null): void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  observer?.disconnect();
  observer = null;
  restore();
  if (next === null) {
    words = new Map();
    return;
  }
  words = new Map(Object.entries(next));
  longestWord = Math.max(0, ...[...words.keys()].map((word) => word.length));
  if (!document.body) {
    document.addEventListener("DOMContentLoaded", () => applySkinVoice(next), { once: true });
    return;
  }
  rewriteTree(document.body);
  observer = new MutationObserver(onMutations);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: [PLACEHOLDER],
  });
}
