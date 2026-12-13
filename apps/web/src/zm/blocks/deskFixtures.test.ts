import { assert, describe, it } from "@effect/vitest";
import { validateBlock, validateRun } from "@t3tools/zm-client/deskBlocks";
import { splitJobsForFold } from "@t3tools/zm-client/deskPage";

import { DESK_FIXTURE_JOBS } from "./deskFixtures";

// The preview must show what a real desk can hold, so the fixtures obey zm's limits too.
describe("desk fixtures", () => {
  const blocks = DESK_FIXTURE_JOBS.flatMap((job) =>
    Object.entries(job.blocks).map(([key, block]) => [`${job.id}/${key}`, block] as const),
  );
  const runs = DESK_FIXTURE_JOBS.flatMap((job) =>
    job.runs.map((run) => [`${job.id}/${run.id}`, run] as const),
  );

  it.each(blocks)("block %s is valid", (_name, block) => {
    assert.deepStrictEqual(validateBlock(block), { ok: true, value: block });
  });

  it.each(runs)("run %s is valid", (_name, run) => {
    assert.isTrue(validateRun(run).ok);
  });

  it("shows every fold: jobs that need a look, healthy ones, and ones with no run recorded", () => {
    const { attention, quiet, noRun } = splitJobsForFold(DESK_FIXTURE_JOBS);
    assert.isAbove(attention.length, 0);
    assert.isAbove(quiet.length, 0);
    assert.deepStrictEqual(
      noRun.map((job) => job.id),
      ["signup-webhook", "quarterly-report"],
    );
  });
});
