# zm-automation-outcome

Runs Z3's automation outcome judge (`outcomePrompt` in [`packages/zm-client/src/automationOutcome.ts`](../../packages/zm-client/src/automationOutcome.ts), rubric in [`rubrics/automationOutcome.ts`](../../packages/zm-client/src/rubrics/automationOutcome.ts)) on agent runs' final replies and checks `outcome`: `acted` when the run changed something or reported something new, `noop` when it found nothing or only restated a known state. The `reason` is shared on the job's desk, so a case also fails when it is not one line of at most 300 bytes or copies anything the case marks `forbidden`. A wrong `noop` can make Z3 ask the owner about a job that works; a wrong `acted` hides a job that wakes for nothing.

## Run

```sh
cd evals
pnpm zm-automation-outcome --out runs/outcome
pnpm zm-automation-outcome --out runs/one --case supervisor-waiting --samples 1
```

- It runs the same `claude -p` call as the server (`apps/server/src/zm/claudeOneShot.ts`) with your local Claude login. Default model `haiku`, as Z3 uses; `--model` changes it.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 3).
- A case fails when half or more of its samples fail. A held sample (no answer) is never a pass, and the run exits 1.
- A run writes `results.ndjson` and `summary.md`.
- Cost: nine cases at three samples is 27 short Haiku calls, a few cents.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (the run it comes from, no user data), the job `title`, the `reply`, the expected `outcome` and any `forbidden` texts the reason must not copy.
