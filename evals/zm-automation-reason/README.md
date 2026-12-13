# zm-automation-reason

Runs Z3's failure-reason judge (`reasonPrompt`, and `resultPrompt` for a reporting job's summary of a run that finished or was skipped, in [`packages/zm-client/src/automationReason.ts`](../../packages/zm-client/src/automationReason.ts), rubric in [`rubrics/automationReason.ts`](../../packages/zm-client/src/rubrics/automationReason.ts)) on failed runs' errors. The sentence it writes is the only failure (or report) text a shared run row carries to the job's desk, so a case fails when the sentence is not one line of at most 300 bytes, or copies anything the case marks `forbidden` (a path, a handle, a key, a customer, a URL).

## Run

```sh
cd evals
pnpm zm-automation-reason --out runs/reason
pnpm zm-automation-reason --out runs/one --case provider-error-with-key --samples 1
```

- It runs the same `claude -p` call as the server (`apps/server/src/zm/claudeOneShot.ts`) with your local Claude login. Default model `haiku`, as Z3 uses; `--model` changes it.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 3).
- A case fails when half or more of its samples fail. A held sample (no answer) is never a pass, and the run exits 1.
- A run writes `results.ndjson` and `summary.md`.
- Cost: thirteen cases at three samples is 39 short Haiku calls, a few cents.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (the error shape it comes from, no user data), the job `title`, the `error` and the `forbidden` texts the sentence must not copy. A reporting job's summary sets `status` (`succeeded` or `skipped`) and goes in `error`.
