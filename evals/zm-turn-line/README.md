# zm-turn-line

Runs Z3's turn judge (`turnPrompt` in [`packages/zm-client/src/turnJudge.ts`](../../packages/zm-client/src/turnJudge.ts), rubric in [`rubrics/turnLine.ts`](../../packages/zm-client/src/rubrics/turnLine.ts)) on asks a person approved that are still not done, and checks `yourTurn`: true when finishing needs that person (a step only they can do, or one they said they would do), false when an agent or a machine finishes it. A wrong `true` tells the person to act on an agent's work; a wrong `false` hides a step only they can take.

## Run

```sh
cd evals
pnpm zm-turn-line --out runs/turn-line
pnpm zm-turn-line --out runs/one --case ghcr-public --samples 1
```

Flags, grading, outputs and the held rule are the shared harness's ([zm-decision-line](../zm-decision-line/README.md#run)). Default model `haiku`, as Z3 uses. Cost: about $1 for a full run. Before a rubric change merges, the full run must pass three times in a row.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (no user data), the `ask` and `yourTurn`.
