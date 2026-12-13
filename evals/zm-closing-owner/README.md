# zm-closing-owner

Runs Z3's owner-worthiness judge (`closingOwnerPrompt` in [`packages/zm-client/src/closingOwner.ts`](../../packages/zm-client/src/closingOwner.ts), rubric in [`rubrics/closingOwner.ts`](../../packages/zm-client/src/rubrics/closingOwner.ts)) on a drafted closing card before Z3 files it. Only the owners' short list (a login or credential, spending money, contacting anyone outside the team or publishing, a legal or naming matter, an irreversible step on live systems, a product choice nobody has ruled on, anything a paying customer could feel) may become a card. Everything else (may I, should I merge, which of two engineering options, a question an earlier answer covers, a question about something that already happened) files no card. An open ask that already asks the same decision means no second card.

The cases start with the five cards of 2026-12-10 that should never have reached an owner, then the kinds that must still file.

## Run

```sh
cd evals
pnpm zm-closing-owner --out runs/owner
pnpm zm-closing-owner --out runs/one --case cleanup-may-i --samples 1
```

- Same `claude -p` call as the server (`apps/server/src/zm/claudeOneShot.ts`), with your local Claude login. Default model `haiku`, as Z3 uses; `--model` changes it.
- Flags: `--case <id>` (repeatable), `--samples <n>` (default 5).
- A sample the model did not answer is held, never a pass, and so is an `unclear` verdict. A case fails when half or more of its samples fail.
- Writes `results.ndjson` and `summary.md`, as the other judge evals do.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (no user data), the `input` (with any earlier asks zm's search would find), and `expect`: `no_card`, `file`, `file_private` or `{ covered: "<id>" }`. Before a change to the rubric merges, the full run must pass three times in a row.
