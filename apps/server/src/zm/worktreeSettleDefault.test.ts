import { ServerSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

const decode = Schema.decodeUnknownSync(ServerSettings);
const settledAfterDays = (storageCleanup?: unknown) =>
  decode(storageCleanup === undefined ? {} : { storageCleanup }).storageCleanup
    .worktreeSettledAfterDays;

describe("Remove worktree on settle default (zm-xbqs.4)", () => {
  it("is on when nothing is saved, including with other cleanup rules saved", () => {
    expect(settledAfterDays()).toBe(0);
    expect(settledAfterDays({ worktreeOnMerge: true })).toBe(0);
  });

  it("keeps a saved number of days and an explicit off", () => {
    expect(settledAfterDays({ worktreeSettledAfterDays: 5 })).toBe(5);
    expect(settledAfterDays({ worktreeSettledAfterDays: null })).toBeNull();
  });
});
