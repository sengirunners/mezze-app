import { describe, expect, it } from "vite-plus/test";

import {
  applySettingEdits,
  changedSettingValues,
  draftedRows,
  draftOf,
  editSetting,
  parseSettingDraft,
  readFileSettings,
  settingsProblem,
  writeSettingValues,
} from "./automationSettings.ts";

const file = (settings: string) =>
  `---\nname: growth\n# keep me\naction: run\nsettings:\n${settings}\nenabled: true\n---\n\nBody stays.\n`;

const SETTINGS = [
  "  channel: {type: enum, value: x, options: [x, linkedin], help: Where it posts}",
  "  dry_run: {type: boolean, value: false}",
  "  max_posts: {type: number, value: 3}",
  "  note: {type: string, value: hello}",
  "  # a type zm does not know yet keeps its shape",
  "  tags: {type: list, value: [a, b], extra: kept}",
  "  window: {type: range, value: {from: 1, to: 9}}",
].join("\n");

const rowsOf = (text: string) => {
  const result = readFileSettings(text);
  if (result.kind !== "settings") throw new Error(result.reason);
  return result.rows;
};

const row = (key: string) => {
  const found = rowsOf(file(SETTINGS)).find((item) => item.key === key);
  if (found === undefined) throw new Error(key);
  return found;
};

describe("readFileSettings", () => {
  it("gives each setting the control its type takes, anything unknown as a list or JSON", () => {
    expect(
      rowsOf(file(SETTINGS)).map(({ key, control, value }) => ({ key, control, value })),
    ).toEqual([
      { key: "channel", control: "enum", value: "x" },
      { key: "dry_run", control: "boolean", value: false },
      { key: "max_posts", control: "number", value: 3 },
      { key: "note", control: "string", value: "hello" },
      { key: "tags", control: "list", value: ["a", "b"] },
      { key: "window", control: "json", value: { from: 1, to: 9 } },
    ]);
    expect(row("channel")).toMatchObject({ options: ["x", "linkedin"], help: "Where it posts" });
  });

  it("tells no settings, broken YAML and a malformed setting apart", () => {
    expect(readFileSettings("---\nname: a\n---\nbody\n")).toEqual({ kind: "settings", rows: [] });
    expect(readFileSettings("---\nname: [\n---\n").kind).toBe("unreadable");
    expect(readFileSettings(file("  bad: 3")).kind).toBe("unreadable");
    expect(readFileSettings("no frontmatter").kind).toBe("unreadable");
  });
});

describe("parseSettingDraft", () => {
  it("round-trips every control's draft to the value it started from", () => {
    for (const item of rowsOf(file(SETTINGS))) {
      expect(parseSettingDraft(item, draftOf(item))).toEqual({ ok: true, value: item.value });
    }
  });

  it.each<[string, string, boolean | string]>([
    ["max_posts", "2.5", true],
    ["max_posts", "-1e3", true],
    ["max_posts", "", false],
    ["max_posts", "3.", false],
    ["max_posts", "0x10", false],
    ["max_posts", "three", false],
    ["channel", "linkedin", true],
    ["channel", "facebook", false],
    ["window", '{"from": 2}', true],
    ["window", "{from: 2", false],
    ["window", "null", false],
  ])("%s accepts %j: %s", (key, draft, ok) => {
    expect(parseSettingDraft(row(key), draft).ok).toBe(ok);
  });

  it("reads a list as one value a line, blank lines dropped", () => {
    expect(parseSettingDraft(row("tags"), "a\n\n b \nc")).toEqual({
      ok: true,
      value: ["a", "b", "c"],
    });
  });
});

describe("writeSettingValues", () => {
  it("changes only the values named and keeps comments, the body and other settings", () => {
    const before = file(SETTINGS);
    const after = writeSettingValues(before, { max_posts: 5, dry_run: true });
    expect(after).toContain("max_posts: {type: number, value: 5}");
    expect(after).toContain("dry_run: {type: boolean, value: true}");
    expect(after).toContain("# keep me");
    expect(after).toContain("tags: {type: list, value: [a, b], extra: kept}");
    expect(after).toContain("window: {type: range, value: {from: 1, to: 9}}");
    expect(after.endsWith("---\n\nBody stays.\n")).toBe(true);
    expect(changedSettingValues(before, after)).toEqual({ max_posts: 5, dry_run: true });
  });

  it("keeps an unknown type's own keys when only its value changes", () => {
    const after = writeSettingValues(file(SETTINGS), { tags: ["c"] });
    expect(rowsOf(after).find((item) => item.key === "tags")).toMatchObject({
      type: "list",
      value: ["c"],
    });
    expect(after).toContain("extra: kept");
  });

  it("leaves the text as it was for a key the file has no setting for", () => {
    const before = file(SETTINGS);
    expect(writeSettingValues(before, { missing: 1 })).toBe(before);
  });

  it("carries changes onto a newer copy of the file without touching what else changed", () => {
    const loaded = file(SETTINGS);
    const edited = writeSettingValues(loaded, { note: "bye" });
    const newer = loaded.replace("name: growth", "name: growth daily");
    const saved = writeSettingValues(newer, changedSettingValues(loaded, edited));
    expect(saved).toContain("name: growth daily");
    expect(rowsOf(saved).find((item) => item.key === "note")?.value).toBe("bye");
  });
});

describe("writeSettingValues line endings, BOM and string values", () => {
  it("keeps a leading BOM", () => {
    const after = writeSettingValues(`\uFEFF${file(SETTINGS)}`, { max_posts: 5 });
    expect(after.startsWith("\uFEFF---\n")).toBe(true);
    expect(after).toContain("max_posts: {type: number, value: 5}");
  });

  it("keeps a CRLF file CRLF from the first line to the body", () => {
    const before = file(SETTINGS).replace(/\n/g, "\r\n");
    const after = writeSettingValues(before, { note: "bye" });
    expect(after.replace(/\r\n/g, "")).not.toContain("\n");
    expect(after.endsWith("---\r\n\r\nBody stays.\r\n")).toBe(true);
    expect(rowsOf(after).find((item) => item.key === "note")?.value).toBe("bye");
  });

  it.each(["true", "007", "null", "a: b", "line one\nline two"])(
    "writes the string %j back as a string",
    (value) => {
      const after = writeSettingValues(file(SETTINGS), { note: value });
      expect(rowsOf(after).find((item) => item.key === "note")?.value).toBe(value);
      expect(after).toContain("# keep me");
    },
  );
});

describe("applySettingEdits", () => {
  const loaded = file(SETTINGS);
  const edited = writeSettingValues(loaded, { note: "bye" });
  const changed = changedSettingValues(loaded, edited);

  it("applies the edits to the newer file", () => {
    const newer = loaded.replace("name: growth", "name: growth daily");
    const result = applySettingEdits(newer, loaded, changed);
    expect(result.ok && result.text).toContain("name: growth daily");
    expect(result.ok && rowsOf(result.text).find((item) => item.key === "note")?.value).toBe("bye");
  });

  it("refuses an edit to a setting removed meanwhile instead of saving the file unchanged", () => {
    const newer = loaded.replace("  note: {type: string, value: hello}\n", "");
    expect(applySettingEdits(newer, loaded, changed)).toMatchObject({
      ok: false,
      error: expect.stringContaining("`note` was removed"),
    });
  });

  it("refuses an edit to a setting retyped or narrowed meanwhile", () => {
    const retyped = loaded.replace(
      "note: {type: string, value: hello}",
      "note: {type: number, value: 1}",
    );
    expect(applySettingEdits(retyped, loaded, changed)).toMatchObject({
      ok: false,
      error: expect.stringContaining("changed type"),
    });
    const narrowed = loaded.replace("options: [x, linkedin]", "options: [x]");
    expect(
      applySettingEdits(
        narrowed,
        loaded,
        changedSettingValues(loaded, writeSettingValues(loaded, { channel: "linkedin" })),
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("no longer offers") });
  });

  it("refuses when the newer file's settings can't be read", () => {
    expect(applySettingEdits("---\nname: [\n---\n", loaded, changed).ok).toBe(false);
  });
});

describe("settingsProblem", () => {
  it("leaves a value the file already holds off the save, whatever its type", () => {
    const odd = file(
      ["  retries: {type: number, value: three}", "  odd: {type: widget}", SETTINGS].join("\n"),
    );
    expect(settingsProblem(odd, null)).toBeNull();
    expect(draftedRows(odd, null).filter((item) => !item.result.ok)).toHaveLength(2);
    // Editing another setting doesn't make the held ones count.
    const next = editSetting(
      odd,
      null,
      rowsOf(odd).find((item) => item.key === "note")!,
      "x",
    );
    expect(settingsProblem(next.text, next.drafts)).toBeNull();
  });

  it("keeps two edited drafts apart, each judged on its own", () => {
    const text = file(SETTINGS);
    const first = editSetting(text, null, row("max_posts"), "three");
    const second = editSetting(first.text, first.drafts, row("note"), "fine");
    expect(settingsProblem(second.text, second.drafts)).toMatch(/max_posts/);
    expect(rowsOf(second.text).find((item) => item.key === "note")?.value).toBe("fine");
    const fixed = editSetting(second.text, second.drafts, row("max_posts"), "4");
    expect(settingsProblem(fixed.text, fixed.drafts)).toBeNull();
  });

  it("holds an invalid draft out of the text and blocks the save until it is fixed", () => {
    const text = file(SETTINGS);
    const bad = editSetting(text, null, row("max_posts"), "3.");
    expect(bad.text).toBe(text);
    expect(settingsProblem(bad.text, bad.drafts)).toMatch(/max_posts/);
    const good = editSetting(bad.text, bad.drafts, row("max_posts"), "3.5");
    expect(settingsProblem(good.text, good.drafts)).toBeNull();
    expect(rowsOf(good.text).find((item) => item.key === "max_posts")?.value).toBe(3.5);
  });

  it("drops drafts made against other text, as when the file text is edited by hand", () => {
    const bad = editSetting(file(SETTINGS), null, row("max_posts"), "three");
    expect(settingsProblem(`${bad.text}\n`, bad.drafts)).toBeNull();
  });

  it("counts the values' bytes as Go writes them", () => {
    const sized = (value: string) => file(`  note: {type: string, value: "${value}"}`);
    const problem = (value: string) => {
      const text = sized(value);
      const next = editSetting(text, null, rowsOf(text)[0]!, `${value}!`);
      return settingsProblem(next.text, next.drafts);
    };
    expect(problem("x".repeat(3400))).toBeNull();
    // Each `<` is six bytes in Go's JSON, so 600 of them cross 3500.
    expect(problem("<".repeat(600))).toMatch(/at most 3500/);
  });
});
