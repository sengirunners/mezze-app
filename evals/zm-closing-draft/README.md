# zm-closing-draft

Runs Z3's card drafter (`closingDraftPrompt` in [`packages/zm-client/src/closingDraft.ts`](../../packages/zm-client/src/closingDraft.ts), rubric in [`rubrics/closingDraft.ts`](../../packages/zm-client/src/rubrics/closingDraft.ts)) on a thread whose run ended on a question nobody filed. It must say `answered` only when the owner already answered that question in the thread (the agent carrying on or asking again is not an answer), and otherwise write a card Z3 can file: 2 to 4 choices, a recommendation naming one of them, and none of the thread's ids or paths. A wrong `answered` drops a question; a missed one files a card the owner already answered.

## Run

```sh
cd evals
pnpm zm-closing-check --draft --out runs/draft
pnpm zm-closing-check --draft --out runs/one --case owner-said-yes --samples 1
```

- Same `claude -p` call as the server (`apps/server/src/zm/claudeOneShot.ts`), with your local Claude login. Default model `haiku`, as Z3 uses; `--model` changes it.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 5).
- A sample the model did not answer is held, never a pass, and the run exits 1. A case fails when half or more of its samples fail.
- Writes `results.ndjson` and `summary.md`, as the other judge evals do. Cost: about $1 for a full run.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (no user data), the `input`, `answered`, and the thread's ids and paths in `forbidden`. Before a change to the drafter's wording merges, the full run must pass three times in a row.
