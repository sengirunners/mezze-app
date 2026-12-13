# zm-closing-check

Runs Z3's closing check (`closingPrompt` in [`packages/zm-client/src/closingQuestions.ts`](../../packages/zm-client/src/closingQuestions.ts)) on an agent's last message and checks both answers. `asksOwner` must be true exactly when the message ends waiting on the owner (a question or an offer, even one with no question words); a wrong true files a needless card, a missed one buries the question. `waitsOn` must name a wait the agent promised to come back to ("waiting on CI, then I'll merge"), and stay empty when the work is done, handed to someone by name, or waiting only on the owner's answer. A wrong `waitsOn` keeps a finished thread from settling; a missed one lets a thread settle mid-wait.

## Run

```sh
cd evals
pnpm zm-closing-check --out runs/closing
pnpm zm-closing-check --out runs/one --case handed-off-by-name --samples 1
```

- It runs the same `claude -p` call as the server (`apps/server/src/zm/claudeOneShot.ts`: same flags, same minimal environment), with your local Claude login. Default model `haiku`, as Z3 uses; `--model` changes it.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 5).
- A sample the model did not answer is held, never a pass, and the run exits 1.
- A sample passes when `asksOwner` matches the case and `waitsOn` has words in it exactly when the case promises a wait. A case fails when half or more of its samples fail.
- A run writes `results.ndjson` (one row per sample) and `summary.md` (prompt hash, passes and held per case).
- Cost: about $0.03 a call, so about $1.50 for a full run (10 cases, 5 samples).

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (the thread or sweep it comes from, no user data), the `input` (title, user message, agent's last message), `waits` and `asks`.

Before a change to the closing wording (`rubrics/closing.ts`) merges, the full run must pass three times in a row.
