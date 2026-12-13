# zm-lane-suggest

Runs Z3's live lane suggestions (`laneSuggestPrompt` in [`packages/zm-client/src/lanes.ts`](../../packages/zm-client/src/lanes.ts), rubric in [`rubrics/laneSuggest.ts`](../../packages/zm-client/src/rubrics/laneSuggest.ts)) on what a person says while recording. It must suggest work when they ask for a fix, a change or a check, and return nothing for thinking aloud, descriptions, questions to themselves and work already suggested. A wrong suggestion puts a card in front of the owner; a missed one loses the thought.

## Run

```sh
cd evals
pnpm zm-lane-suggest --out runs/lanes
```

- It runs the same `claude -p` call as the server (`apps/server/src/zm/claudeOneShot.ts`: same flags, same minimal environment) with your local Claude login. Default model `haiku`, as Z3 uses; `--model` changes it.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 3).
- A work case passes a sample with at least one suggestion; a control passes with none. A case fails when half or more of its samples fail. A sample the model did not answer is held, never a pass, and the run exits 1.
- A run writes `results.ndjson` and `summary.md`.
- Cost: about $0.03 a call, so about $0.65 for a full run (7 cases, 3 samples).
- Before a rubric change merges, the full run must pass three times in a row.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source`, the `topic`, the `input` (what was said, no user data) and whether it is `work`.
