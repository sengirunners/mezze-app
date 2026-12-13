import { assert, it } from "@effect/vitest";

import { zmLimitedUntil } from "./accountSwitch.ts";

it("holds a zm agent five hours when its reset is unknown or already past, an account until its reset", () => {
  const now = 1_000_000_000;
  const fiveHours = 5 * 60 * 60 * 1000;
  assert.equal(zmLimitedUntil("zm#claude", Number.NaN, now, 60_000), now + fiveHours);
  assert.equal(zmLimitedUntil("zm#claude", now - 1, now, 60_000), now + fiveHours);
  assert.equal(zmLimitedUntil("zm#claude", now + 1000, now, 60_000), now + 1000);
  assert.equal(zmLimitedUntil("claude_work", Number.NaN, now, 60_000), now + 60_000);
  assert.equal(zmLimitedUntil("claude_work", now - 1, now, 60_000), now - 1);
});
