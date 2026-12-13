#!/usr/bin/env node
// An eval script, not server code: it runs the Claude CLI on this machine's own sign-in.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { readDone, runPrompt } from "../../apps/server/src/zm/automations/runPrompt.ts";
import { cases } from "./cases.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "haiku" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    /** Send the bare prompt, as before the done conditions existed. */
    baseline: { type: "boolean", default: false },
  },
});
const samples = Number(values.samples);
if (!values.out || !Number.isSafeInteger(samples) || samples < 1) {
  throw new Error("Use --out <dir> [--model <id>] [--case <id>] [--samples <n>] [--baseline].");
}
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

// An empty folder and project-only settings: no user hooks, and none of this shell's agent identity.
const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-automation-done-"));
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !key.startsWith("ZM_") && !key.startsWith("CLAUDE_CODE_SESSION"),
  ),
);

const ask = (prompt: string) => {
  const result = NodeChildProcess.spawnSync(
    "claude",
    [
      "-p",
      "--model",
      values.model!,
      "--tools",
      "",
      "--no-session-persistence",
      "--output-format",
      "text",
      "--setting-sources",
      "project",
      // Tool-less in fact: no user MCP servers (zm's would let a case really write a bead).
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      "--disable-slash-commands",
      // Like a real run whose tools were declined (zm-eakh.16.33): it can only answer in text.
      "--append-system-prompt",
      "This session has no tools: you cannot run commands, read files or change anything.",
    ],
    { cwd, env, input: prompt, encoding: "utf8", maxBuffer: 1 << 24, timeout: 300_000 },
  );
  // A stalled or failed turn is a failed sample, not a crashed run.
  if (result.status !== 0)
    return `(claude failed: ${String(result.error ?? result.stderr).trim()})`;
  return result.stdout.trim();
};

const rows: Array<{
  readonly id: string;
  readonly sample: number;
  readonly expect: "yes" | "no";
  readonly pass: boolean;
  readonly verdict: ReturnType<typeof readDone>;
  readonly text: string;
}> = [];
for (const entry of selected) {
  const prompt = values.baseline ? entry.prompt : runPrompt(entry.prompt, entry);
  for (let sample = 1; sample <= samples; sample++) {
    const text = ask(prompt);
    const verdict = readDone(text);
    const answered = verdict.done || !verdict.reason.startsWith("The run's last message");
    const pass = answered && verdict.done === (entry.expect === "yes");
    rows.push({ id: entry.id, sample, expect: entry.expect, pass, verdict, text });
    console.log(`${entry.id} #${sample}: ${pass ? "pass" : "FAIL"}`);
  }
}

const summary = selected.map((entry) => {
  const mine = rows.filter((row) => row.id === entry.id);
  const passed = mine.filter((row) => row.pass).length;
  // A case fails when half or more of its samples fail (evals/README.md).
  return `| ${entry.id} | ${entry.expect} | ${passed}/${mine.length} | ${passed * 2 > mine.length ? "pass" : "FAIL"} |`;
});
NodeFS.mkdirSync(values.out, { recursive: true });
NodeFS.writeFileSync(NodePath.join(values.out, "results.json"), JSON.stringify(rows, null, 2));
NodeFS.writeFileSync(
  NodePath.join(values.out, "summary.md"),
  [
    `model ${values.model}${values.baseline ? " (baseline: bare prompt)" : ""}`,
    "",
    "| case | expect | samples passed | verdict |",
    "| --- | --- | --- | --- |",
    ...summary,
  ].join("\n") + "\n",
);
console.log(summary.join("\n"));
