import { describe, expect, it } from "vite-plus/test";

import type { AutomationPublishItem, ZmAutomationPublishPlan } from "./automations.ts";
import {
  afterPublish,
  buildReview,
  initialSelection,
  publishCalls,
  settlePublish,
  TAKE_BACK_WARNING,
  takeBackWarning,
  withChoice,
} from "./automationReview.ts";

const item = (
  taskId: string,
  rest: Partial<AutomationPublishItem> = {},
): AutomationPublishItem => ({
  taskId,
  title: `Job ${taskId}`,
  status: "active",
  state: { kind: "local" },
  team: null,
  suggested: null,
  share: "on",
  why: `why ${taskId}`,
  exposed: [],
  ...rest,
});

const plan = (items: AutomationPublishItem[]): ZmAutomationPublishPlan => ({
  items,
  readers: [
    { project: "harbor", names: ["Ada", "Grace"] },
    { project: "sengi", names: null },
  ],
  runningProjects: ["harbor", "sengi"],
  fileProjects: ["harbor", "sengi"],
  fileUnreadable: false,
  envWins: false,
});

const items = [
  item("a", { suggested: "harbor" }),
  item("b", { suggested: "sengi" }),
  item("c", { suggested: "harbor", share: "off" }),
  item("off", {
    status: "disabled",
    team: "harbor",
    state: { kind: "published", project: "harbor" },
  }),
  item("done", { status: "finished" }),
  item("away", { suggested: "ghost" }),
  item("kept", {
    team: "ghost",
    state: {
      kind: "kept",
      reason: "Kept on this machine: zm project ghost is not on this install's list.",
    },
  }),
  item("soon", { team: "sengi", state: { kind: "publishing", project: "sengi" } }),
];

describe("buildReview", () => {
  const review = buildReview(plan(items));

  it("groups by target project with its readers named, or unknown when zm could not say", () => {
    expect(
      review.groups.map((group) => [group.project, group.readers, group.jobs.map((j) => j.taskId)]),
    ).toEqual([
      ["harbor", ["Ada", "Grace"], ["a", "c", "off"]],
      ["sengi", null, ["b", "soon"]],
    ]);
  });

  it("shows an unlisted project's job with its reason, and a job with no project as staying", () => {
    expect(review.unlisted.map((job) => [job.taskId, job.note])).toEqual([
      ["away", "Its folder belongs to zm project ghost, which is not on this server's list."],
      ["kept", "Kept on this machine: zm project ghost is not on this install's list."],
    ]);
    expect(review.stays.map((job) => job.taskId)).toEqual(["done"]);
  });

  it("preselects only active jobs a listed project would read, at the run-results level its file says", () => {
    expect([...initialSelection(review)]).toEqual([
      ["a", { team: "harbor", share: "on" }],
      ["c", { team: "harbor", share: "off" }],
      ["b", { team: "sengi", share: "on" }],
    ]);
    // A turned-off job that could be chosen is still not chosen for the person.
    const disabled = buildReview(plan([item("x", { status: "disabled", suggested: "harbor" })]));
    expect(disabled.groups[0]?.jobs[0]?.stage).toBe("choose");
    expect(initialSelection(disabled).size).toBe(0);
    // An older server sends no share: it reads as on, as the file does.
    const { share: _share, ...old } = item("o", { suggested: "harbor" });
    expect([...initialSelection(buildReview(plan([old])))]).toEqual([
      ["o", { team: "harbor", share: "on" }],
    ]);
  });
});

describe("publishing", () => {
  const review = buildReview(plan(items));

  it("makes one call per target project and level, always naming share, Only this machine last", () => {
    const selection = withChoice(initialSelection(review), "off", { team: null });
    expect(publishCalls(selection)).toEqual([
      { taskIds: ["c"], team: "harbor", share: "off" },
      { taskIds: ["a"], team: "harbor", share: "on" },
      { taskIds: ["b"], team: "sengi", share: "on" },
      { taskIds: ["off"], team: null },
    ]);
    // Turning run results off for a job its file shares sends share off, not the file's on.
    const quiet = withChoice(new Map(), "a", { team: "harbor", share: "off" });
    expect(publishCalls(quiet)).toEqual([{ taskIds: ["a"], team: "harbor", share: "off" }]);
    expect(publishCalls(new Map())).toEqual([]);
  });

  it("keeps only the jobs that failed chosen after a publish", () => {
    const selection = initialSelection(review);
    expect([
      ...afterPublish(selection, [{ taskId: "c", title: "Job c", error: "invalid" }]),
    ]).toEqual([["c", { team: "harbor", share: "off" }]]);
    expect(afterPublish(selection, []).size).toBe(0);
  });

  it("warns about taking back only when a job already on zm is chosen to come back", () => {
    expect(takeBackWarning(review, initialSelection(review))).toBeNull();
    expect(takeBackWarning(review, withChoice(new Map(), "off", { team: null }))).toBe(
      TAKE_BACK_WARNING,
    );
    expect(takeBackWarning(review, withChoice(new Map(), "a", { team: null }))).toBeNull();
    expect(TAKE_BACK_WARNING).toContain("30 days");
  });

  it("names each job that failed, from a result or from a call that failed whole", () => {
    const title = (id: string) => `Job ${id}`;
    const outcome = settlePublish(
      [
        {
          call: { taskIds: ["a", "c"], team: "harbor" },
          result: {
            results: [
              { taskId: "a", ok: true },
              { taskId: "c", ok: false, error: "The file is invalid." },
            ],
          },
        },
        { call: { taskIds: ["b"], team: "sengi" }, failed: "zm is unreachable." },
      ],
      title,
    );
    expect(outcome).toEqual({
      changed: 1,
      failures: [
        { taskId: "c", title: "Job c", error: "The file is invalid." },
        { taskId: "b", title: "Job b", error: "zm is unreachable." },
      ],
    });
  });
});
