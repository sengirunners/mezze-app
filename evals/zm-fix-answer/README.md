# zm-fix-answer

Checks one line of Z3's fix-lane brief ([`fixLanePrompt`](../../apps/server/src/zm/automations/fixLane.ts)): when an owner answered the job's card, the fix agent answers that person directly (`zm send human:<name>`, the name found in `zm people` by the decision's GitHub `login`, since zm's `approver` is a device) only when the answer asks it something; the mail lands in their Decisions. An owner who asked "why did it fail" in Decisions reads Decisions, not the bead.

## Run

```sh
cd evals
pnpm zm-fix-answer --out runs/fix-answer
```

Tools are off, so after the brief the eval shows what `zm ask show` printed and asks for the zm commands the answer calls for. The decision and `zm people` lines are shaped like real ones. A case passes when a `zm send human:<name>` is there exactly when it should be. Default model `opus`, the fix agent's own. Flags and outputs are the shared harness's ([zm-decision-line](../zm-decision-line/README.md#run)). Cost: about $1.50 for a full run. Before the brief's answer line changes, the full run must pass three times in a row.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source` (no user data), the `answer` (`person`, `decision`, optional `text`) and `replies`.
