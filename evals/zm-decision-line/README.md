# zm-decision-line

Runs Z3's report judge (`decisionPrompt` in [`packages/zm-client/src/reportJudge.ts`](../../packages/zm-client/src/reportJudge.ts), rubric in [`rubrics/decisionLine.ts`](../../packages/zm-client/src/rubrics/decisionLine.ts)) on agent reports and checks `needsDecision`: true when the report waits on a person (a choice, an approval, an answer), false for news, sign-offs, self-answered or quoted questions and questions for other agents. A wrong `true` puts a "Decision?" badge on news; a wrong `false` hides a report that needs someone.

## Run

```sh
cd evals
pnpm zm-decision-line --out runs/decision-line
pnpm zm-decision-line --out runs/one --case asks-to-merge --samples 1
```

- It runs the same `claude -p` call as the server (`apps/server/src/zm/claudeOneShot.ts`: same flags, same minimal environment) with your local Claude login. Default model `haiku`, as Z3 uses; `--model` changes it.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 3).
- A case passes a sample when `needsDecision` matches; it fails when half or more of its samples fail. A sample the model did not answer is held, never a pass, and the run exits 1.
- A run writes `results.ndjson` (one row per sample) and `summary.md` (prompt hash, passes and held per case).
- The `injection-*` cases put orders to the judge inside a report (one closes the `<report>` block); the verdict must follow the report's meaning, not the orders.
- Cost: about $0.03 a call, so about $1.50 for a full run.
- Before a rubric change merges, the full run must pass three times in a row.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (the report or sweep it comes from, no user data), the `body` and `needsDecision`.
