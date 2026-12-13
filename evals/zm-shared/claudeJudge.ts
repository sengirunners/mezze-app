// An eval harness for Z3's meaning judges: the same `claude -p` call as
// apps/server/src/zm/claudeOneShot.ts (same flags, same minimal environment), run on this
// machine's own Claude sign-in, sampled per case. A sample with no answer is held, which never counts as a pass.
// oxlint-disable effecttsgo/node-builtin-import
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Schema from "effect/Schema";
import { minimalChildEnvironment } from "../../apps/server/src/zm/keyGroups/oneShotEnv.ts";

const Envelope = Schema.fromJsonString(Schema.Struct({ structured_output: Schema.Unknown }));
const decodeEnvelope = Schema.decodeUnknownSync(Envelope);
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const TIMEOUT_MS = 120_000;

/** One call: the structured answer, or a rejection (exit, timeout, bad envelope). */
export const askClaude = async (input: {
  readonly prompt: string;
  readonly jsonSchema: string;
  readonly model: string;
}): Promise<unknown> => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-judge-eval-"));
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = NodeChildProcess.spawn(
        "claude",
        [
          "-p",
          "--output-format",
          "json",
          "--json-schema",
          input.jsonSchema,
          "--model",
          input.model,
          "--tools",
          "",
          "--settings",
          '{"disableAllHooks":true}',
          "--disable-slash-commands",
          "--strict-mcp-config",
          "--no-session-persistence",
          "--permission-mode",
          "dontAsk",
        ],
        { cwd, env: minimalChildEnvironment(process.env), timeout: TIMEOUT_MS },
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (err += chunk));
      child.on("close", (code) =>
        code === 0
          ? resolve(out)
          : reject(new Error(`claude exited ${code}: ${err.slice(0, 300)}`)),
      );
      child.stdin.end(input.prompt);
    });
    return decodeEnvelope(stdout).structured_output;
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
};

/** A case fails when half or more of its samples fail. */
export const caseFails = (passes: number, samples: number) => passes * 2 <= samples;

export interface JudgeEval<Case extends { readonly id: string }, Verdict> {
  readonly name: string;
  readonly cases: ReadonlyArray<Case>;
  readonly jsonSchema: string;
  /** Decodes the structured answer; throws when it does not fit the schema (a held sample). */
  readonly decode: (structured: unknown) => Verdict;
  readonly prompt: (entry: Case) => string;
  /** The prompt of an empty case, hashed into the summary so a run names the wording it graded. */
  readonly promptSample: string;
  /** What the case expects, for the summary table. */
  readonly expects: (entry: Case) => string;
  readonly grade: (entry: Case, verdict: Verdict) => boolean;
  readonly defaultModel?: string;
  readonly defaultSamples?: number;
}

/** Runs every case, writes `results.ndjson` and `summary.md` to `--out`, exits 1 when a case fails or is held. */
export const runJudgeEval = async <Case extends { readonly id: string }, Verdict>(
  spec: JudgeEval<Case, Verdict>,
) => {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", default: spec.defaultModel ?? "haiku" },
      case: { type: "string", multiple: true },
      samples: { type: "string", default: String(spec.defaultSamples ?? 3) },
    },
  });
  const samples = Number(values.samples);
  if (!values.out || !Number.isSafeInteger(samples) || samples < 1) {
    throw new Error("Use --out <directory> [--model <id>] [--case <id>] [--samples <count>].");
  }
  const selected = values.case
    ? spec.cases.filter((entry) => values.case!.includes(entry.id))
    : spec.cases;
  const model = values.model!;

  const runSample = async (entry: Case, sample: number) => {
    try {
      const verdict = spec.decode(
        await askClaude({ prompt: spec.prompt(entry), jsonSchema: spec.jsonSchema, model }),
      );
      return { case: entry.id, sample, verdict, pass: spec.grade(entry, verdict) };
    } catch (error) {
      return { case: entry.id, sample, held: String(error) };
    }
  };
  const rows = await Promise.all(
    selected.flatMap((entry) =>
      Array.from({ length: samples }, (_, sample) => runSample(entry, sample)),
    ),
  );
  NodeFS.mkdirSync(values.out, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(values.out, "results.ndjson"),
    rows.map((row) => encodeRow(row)).join("\n") + "\n",
  );

  const hash = NodeCrypto.createHash("sha256").update(spec.promptSample).digest("hex").slice(0, 12);
  const lines = [
    `${spec.name}: model ${model}, prompt ${hash}, ${samples} samples per case`,
    "",
    "| case | expects | passes | held |",
    "|---|---|---|---|",
  ];
  let failed = 0;
  let held = 0;
  let passedSamples = 0;
  for (const entry of selected) {
    const own = rows.filter((row) => row.case === entry.id);
    const passes = own.filter((row) => "pass" in row && row.pass).length;
    const heldSamples = own.filter((row) => "held" in row).length;
    passedSamples += passes;
    held += heldSamples;
    if (caseFails(passes, samples)) failed++;
    lines.push(`| ${entry.id} | ${spec.expects(entry)} | ${passes}/${samples} | ${heldSamples} |`);
  }
  lines.push(
    "",
    `cases failed: ${failed}/${selected.length}; held samples: ${held}; samples passed: ${passedSamples}/${selected.length * samples}`,
  );
  const report = lines.join("\n") + "\n";
  NodeFS.writeFileSync(NodePath.join(values.out, "summary.md"), report);
  process.stdout.write(report);
  // Held is not passed: a run where a model did not answer is not a stable run.
  if (failed > 0 || held > 0) process.exitCode = 1;
};
