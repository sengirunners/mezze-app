import { describe, expect, it } from "vite-plus/test";

import { DROPPED, PRIVATE_ONLY, publishedFiles, publishPlan, REPLACED } from "./publish-paths.ts";

const tree = [
  ".github/workflows/ci.yml",
  ".github/workflows/zm-ci.yml",
  "apps/marketing/astro.config.mjs",
  "apps/web/src/main.tsx",
  ...DROPPED.map((entry) => (entry.path.endsWith("/") ? `${entry.path}x` : entry.path)),
  ...REPLACED.flatMap((entry) => (entry.adds ? [entry.from] : [entry.path, entry.from])),
  ...PRIVATE_ONLY.map((entry) => entry.path),
];

describe("publishPlan", () => {
  it("drops upstream-only paths and keeps the fork's workflows and the app", () => {
    const { dropped, lapsed, broken } = publishPlan(tree);
    expect(dropped).toContain(".github/workflows/ci.yml");
    expect(dropped).toContain("apps/marketing/astro.config.mjs");
    expect(dropped).not.toContain(".github/workflows/zm-ci.yml");
    expect(dropped).not.toContain("apps/web/src/main.tsx");
    expect({ lapsed, broken }).toEqual({ lapsed: [], broken: [] });
    expect(publishPlan(tree).lapsedPrivate).toEqual([]);
  });

  it("reports an entry upstream moved and a missing replacement", () => {
    const moved = tree.filter((file) => !file.startsWith("packaging/aur/"));
    const unsourced = moved.filter((file) => file !== "docs/zm/public/README.md");
    expect(
      publishPlan(tree.filter((file) => file !== PRIVATE_ONLY[1]!.path)).lapsedPrivate,
    ).toEqual([PRIVATE_ONLY[1]!.path]);
    expect(publishPlan(unsourced)).toMatchObject({
      lapsed: ["packaging/aur/"],
      broken: ["docs/zm/public/README.md"],
    });
  });
});

describe("publishedFiles", () => {
  it("leaves out private-only files and reads each replaced path from its replacement", () => {
    const files = publishedFiles(tree);
    expect(files.map((file) => file.path)).not.toContain(PRIVATE_ONLY[0]!.path);
    expect(files.find((file) => file.path === ".github/workflows/zm-ci.yml")).toEqual({
      path: ".github/workflows/zm-ci.yml",
      source: "packages/zm-fork/publish/zm-ci.yml",
    });
    // A replacement for a path private main lacks adds the file; the drafts themselves are dropped.
    expect(files.find((file) => file.path === "NOTICE")?.source).toBe("docs/zm/public/NOTICE");
    expect(files.some((file) => file.path.startsWith("docs/zm/public/"))).toBe(false);
    // Without the drafts (an already-public tree) a replaced file is read from itself.
    const published = publishedFiles(tree.filter((file) => !file.startsWith("docs/zm/public/")));
    expect(published.find((file) => file.path === "README.md")?.source).toBe("README.md");
    expect(published.some((file) => file.path === "NOTICE")).toBe(false);
    expect(files.find((file) => file.path === "apps/web/src/main.tsx")?.source).toBe(
      "apps/web/src/main.tsx",
    );
  });
});
