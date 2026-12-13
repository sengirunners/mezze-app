// Z3 shows Home (Needs you, Work and Team chat) in upstream's one-page tab slot, first and where the
// app opens (Z3 UX plan 6.2); Usage stays in Settings and the palette.
// Optional keys, so spreading them after upstream's entries type-checks as an override.
export const Z3_TAB_LABELS: { readonly usage?: string } = { usage: "Home" };
export const Z3_TAB_ICONS: { readonly usage?: "house" } = { usage: "house" };
export const Z3_TAB_ORDER = ["usage", "threads", "pullRequests", "issues"] as const;
export const Z3_FIRST_TAB = Z3_TAB_ORDER[0];
