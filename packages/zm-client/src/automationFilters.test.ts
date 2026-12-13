import { describe, expect, it } from "vite-plus/test";

import { readFileFilters, writeFileFilters } from "./automationFilters.ts";

const file = (on: string, body = "Handle {{body.subject}} from {{body.from}}.") =>
  `---\nname: mail\n# keep me\non:\n${on}\nproject: p1\n---\n\n${body}\n`;

describe("readFileFilters", () => {
  it("reads rows, the preset's locked rows and suggested fields", () => {
    const result = readFileFilters(
      file(
        "  webhook:\n    preset: email\n    filters: [{path: body.from, op: in, value: [a@x.com, b@x.com]}, {path: body.to, op: exists}]",
      ),
    );
    expect(result).toMatchObject({
      kind: "webhook",
      preset: { id: "email" },
      locked: [{ path: "body.messageId", op: "exists", values: [] }],
      rows: [
        { path: "body.from", op: "in", values: ["a@x.com", "b@x.com"] },
        { path: "body.to", op: "exists", values: [] },
      ],
    });
    expect(result.kind === "webhook" && result.fields).toEqual(
      expect.arrayContaining(["body.from", "body.subject", "body.thread", "body.messageId"]),
    );
  });

  it("tells a schedule, broken YAML and an unreadable filter apart", () => {
    expect(readFileFilters(file("  schedule: daily")).kind).toBe("none");
    expect(readFileFilters(`---\nname: r\naction: report\non: daily\n---\n`).kind).toBe("none");
    expect(readFileFilters(file("  webhook: [unclosed")).kind).toBe("unreadable");
    expect(readFileFilters(file("  webhook:\n    filters: [{path: body.a}]"))).toEqual({
      kind: "unreadable",
      reason: "Filter 1 needs a path, an op and a value; fix it in the text.",
    });
    expect(readFileFilters(file("  webhook: true"))).toMatchObject({ kind: "webhook", rows: [] });
  });
});

describe("writeFileFilters", () => {
  it("round-trips rows and keeps the rest of the file as written", () => {
    const text = file("  webhook: true");
    const rows = [
      { path: "body.from", op: "in" as const, values: ["a@x.com", "b@x.com"] },
      { path: "body.subject", op: "startsWith" as const, values: ["123"] },
      { path: "headers.x-id", op: "exists" as const, values: ["ignored"] },
    ];
    const written = writeFileFilters(text, rows);
    expect(written).toContain("# keep me");
    expect(written).toContain("project: p1\n---\n\nHandle {{body.subject}} from {{body.from}}.\n");
    expect(written).toContain("- {path: body.from, op: in, value: [a@x.com, b@x.com]}");
    expect(readFileFilters(written)).toMatchObject({
      rows: [rows[0], rows[1], { path: "headers.x-id", op: "exists", values: [] }],
    });
    const cleared = writeFileFilters(written, []);
    expect(readFileFilters(cleared)).toMatchObject({ kind: "webhook", rows: [] });
    expect(cleared).not.toContain("filters");
  });

  it("leaves text it can't edit unchanged", () => {
    const broken = file("  webhook: [unclosed");
    expect(writeFileFilters(broken, [])).toBe(broken);
    const scheduled = `---\nname: x\non: daily\naction: report\n---\n`;
    expect(writeFileFilters(scheduled, [])).toBe(scheduled);
  });
});
