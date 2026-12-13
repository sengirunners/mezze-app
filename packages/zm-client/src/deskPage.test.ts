import { describe, expect, it } from "vite-plus/test";

import { deskNeeds } from "./deskBlocks.ts";
import {
  buildDeskJobs,
  deskEmptyText,
  deskNotes,
  deskPageBlocks,
  deskPageSections,
  isDeskSlug,
  jobLabel,
  noRunJobsLabel,
  noRunsListedText,
  plainMarkdown,
  quietJobsLabel,
  splitJobsForFold,
  type ZmDesk,
  type ZmDeskJobRecord,
} from "./deskPage.ts";

const NOW = Date.parse("2026-11-18T12:00:00Z");

const run = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  trigger: "scheduled",
  status,
  started_at: "2026-11-18T06:00:00Z",
  ended_at: "2026-11-18T06:01:00Z",
  ...extra,
});

const stat = (order: number, extra: Record<string, unknown> = {}) => ({
  type: "stat",
  title: `Stat ${order}`,
  as_of: "2026-11-18T06:00:00Z",
  order,
  value: 7,
  ...extra,
});

const job = (name: string, extra: Partial<ZmDeskJobRecord> = {}): ZmDeskJobRecord => ({
  id: name,
  name,
  owner: "Dana",
  home: "office-mac",
  taskId: name,
  enabled: true,
  health: { state: "healthy" },
  sharing: { state: "on", by: null, at: null },
  runs: [],
  blocks: {},
  ...extra,
});

const desk = (jobs: ReadonlyArray<ZmDeskJobRecord>, truncated = false): ZmDesk => ({
  project: "zm",
  desk: "sengi-marketing",
  jobs,
  truncated,
});

describe("buildDeskJobs", () => {
  it("maps health, takes a failing job's reason from its newest run, and sorts by name", () => {
    const built = buildDeskJobs(
      desk([
        job("zeta", {
          health: { state: "degraded" },
          runs: [run("a", "failed", { reason: "Login expired." })],
        }),
        job("alpha", { enabled: false }),
        job("mid", { health: null }),
        job("beta", { health: { state: "conflict" }, runs: [run("b", "succeeded")] }),
      ]),
    );
    expect(built.jobs.map((entry) => [entry.name, entry.health, entry.failureReason])).toEqual([
      ["alpha", "paused", null],
      ["beta", "degraded", "Changed in two places; its machine is holding it"],
      ["mid", "healthy", null],
      ["zeta", "degraded", "Login expired."],
    ]);
  });

  it("drops runs and blocks it cannot read and counts them", () => {
    const built = buildDeskJobs(
      desk([
        job("a", {
          runs: [run("ok", "succeeded"), run("bad", "running"), { id: "x", thread_id: "t" }],
          blocks: { good: stat(1), bad: { type: "stat", title: "no value" } },
        }),
      ]),
    );
    expect(built.jobs[0]?.runs.map((entry) => entry.id)).toEqual(["ok"]);
    expect(Object.keys(built.jobs[0]?.blocks ?? {})).toEqual(["good"]);
    expect(built.unreadable).toBe(3);
    expect(deskNotes(desk([]), built)).toEqual([
      "3 runs or blocks were left out: this version of Mezze can't read them.",
    ]);
  });

  it("does not borrow an older run's reason when the newest run is unreadable", () => {
    const built = buildDeskJobs(
      desk([
        job("a", {
          health: { state: "degraded" },
          runs: [{ id: "x", thread_id: "t" }, run("old", "failed", { reason: "Old trouble." })],
        }),
      ]),
    );
    expect(built.jobs[0]?.failureReason).toBeNull();
  });

  it("shows nothing a job shared once zm says sharing is off", () => {
    const built = buildDeskJobs(
      desk([
        job("quiet", {
          health: { state: "degraded" },
          sharing: { state: "off", by: "Dana", at: "2026-11-17T10:00:00Z" },
          runs: [run("a", "failed", { reason: "Login expired." })],
          blocks: { rank: stat(1, { alert: { level: "warn", text: "Down" } }) },
        }),
      ]),
    );
    const [only] = built.jobs;
    expect(only?.sharing).toEqual({ state: "off", by: "Dana", at: "2026-11-17T10:00:00Z" });
    expect([only?.runs, only?.blocks, only?.failureReason]).toEqual([[], {}, null]);
    expect(deskNeeds(built.jobs, [], NOW).map((need) => need.text)).toEqual([
      "Failing, reason not available",
    ]);
  });
});

describe("deskPageBlocks", () => {
  it("orders blocks across jobs by order, then job, then key", () => {
    const built = buildDeskJobs(
      desk([
        job("b-job", { blocks: { one: stat(1), none: { ...stat(0), order: undefined } } }),
        job("a-job", { blocks: { two: stat(2), one: stat(1) } }),
      ]),
    );
    expect(
      deskPageBlocks(built.jobs, NOW).map((entry) => `${entry.job.name}/${entry.key}`),
    ).toEqual(["a-job/one", "b-job/one", "a-job/two", "b-job/none"]);
  });
});

describe("deskPage text", () => {
  it("says why an empty desk is empty", () => {
    expect(deskEmptyText("zm", "sengi-marketing")).toContain(
      "zm holds no jobs on the Sengi marketing desk",
    );
  });

  it("accepts only a desk slug", () => {
    expect([
      isDeskSlug("sengi-marketing"),
      isDeskSlug("Sengi"),
      isDeskSlug(""),
      isDeskSlug("a/b"),
    ]).toEqual([true, false, false, false]);
  });

  it("turns a note's Markdown into plain lines", () => {
    expect(
      plainMarkdown(
        "## Found\n\nThree pages moved **up**.\n\n- `/pricing` gained\n- see [notes](https://x.test)",
      ),
    ).toBe("Found\n\nThree pages moved up.\n\n• /pricing gained\n• see notes");
  });
});

describe("desk header and titles", () => {
  const built = (jobs: ReadonlyArray<ZmDeskJobRecord>) => buildDeskJobs(desk(jobs)).jobs;

  it("reads title and header when zm sends them and defaults when an older zm does not", () => {
    const jobs = built([
      job("summary", { title: "  Desk summary ", header: true }),
      job("blank", { title: " ", header: false }),
      job("old"),
    ]);
    expect(jobs.map((entry) => [entry.name, entry.title, entry.header])).toEqual([
      ["blank", null, false],
      ["old", null, false],
      ["summary", "Desk summary", true],
    ]);
  });

  it("puts header jobs' blocks in their own group, in order, and not in the other", () => {
    const jobs = built([
      job("summary", { header: true, blocks: { b: stat(2), a: stat(1) } }),
      job("rank", { blocks: { r: stat(0) } }),
    ]);
    const { header, blocks } = deskPageSections(jobs, NOW);
    expect(header.map((entry) => `${entry.job.name}/${entry.key}`)).toEqual([
      "summary/a",
      "summary/b",
    ]);
    expect(blocks.map((entry) => `${entry.job.name}/${entry.key}`)).toEqual(["rank/r"]);
  });

  it("leaves the page as it was with no header job", () => {
    const jobs = built([
      job("a", { blocks: { x: stat(1) } }),
      job("b", { blocks: { y: stat(2) } }),
    ]);
    const { header, blocks } = deskPageSections(jobs, NOW);
    expect(header).toEqual([]);
    expect(blocks).toEqual(deskPageBlocks(jobs, NOW));
  });

  it("leads with the title and keeps the internal name as detail, else the name alone", () => {
    expect(jobLabel({ name: "sengi-answer-rank", title: "Answer-engine rank" })).toEqual({
      main: "Answer-engine rank",
      detail: "sengi-answer-rank",
    });
    expect(jobLabel({ name: "sengi-answer-rank", title: null })).toEqual({
      main: "sengi-answer-rank",
      detail: null,
    });
    expect(jobLabel({ name: "same", title: "same" })).toEqual({ main: "same", detail: null });
  });

  it("folds only healthy, shared jobs with no failed, expired or lost run", () => {
    const jobs = built([
      job("fine", { runs: [run("a", "succeeded"), run("b", "skipped")] }),
      job("never-ran"),
      job("failed-once", { runs: [run("c", "succeeded"), run("d", "failed")] }),
      job("expired", { runs: [run("e", "expired")] }),
      job("lost", { runs: [run("f", "lost")] }),
      job("degraded", { health: { state: "unapplied" } }),
      job("paused", { enabled: false }),
      job("unshared", { sharing: { state: "off", by: "Dana", at: "2026-11-17T10:00:00Z" } }),
      job("unreadable", { runs: [run("g", "succeeded"), { id: "bad", status: "failed" }] }),
    ]);
    const { attention, quiet, noRun } = splitJobsForFold(jobs);
    expect(quiet.map((entry) => entry.name)).toEqual(["fine"]);
    expect(noRun.map((entry) => entry.name)).toEqual(["never-ran"]);
    expect(attention.map((entry) => entry.name)).toEqual([
      "degraded",
      "expired",
      "failed-once",
      "lost",
      "paused",
      "unreadable",
      "unshared",
    ]);
  });

  it("names a job by its title in what needs you", () => {
    const jobs = built([job("a", { title: "Answer rank", health: { state: "unapplied" } })]);
    expect(deskNeeds(jobs, [], NOW).map((need) => need.jobName)).toEqual(["Answer rank"]);
  });

  it("puts a job with no run recorded in its own fold, neutral and with no need raised", () => {
    const jobs = built([
      job("ran", { runs: [run("a", "succeeded")] }),
      job("event-driven"),
      job("not-due", { health: null }),
      job("failing", { health: { state: "degraded" } }),
      job("paused", { enabled: false }),
      job("unshared", { sharing: { state: "off", by: "Dana", at: "2026-11-17T10:00:00Z" } }),
    ]);
    const { attention, quiet, noRun } = splitJobsForFold(jobs);
    expect(noRun.map((entry) => entry.name)).toEqual(["event-driven", "not-due"]);
    expect(quiet.map((entry) => entry.name)).toEqual(["ran"]);
    expect(attention.map((entry) => entry.name)).toEqual(["failing", "paused", "unshared"]);
    expect(deskNeeds(noRun, [], NOW)).toEqual([]);
    expect(noRunJobsLabel(1)).toBe("1 job, no run recorded");
    expect(noRunJobsLabel(3)).toBe("3 jobs, no run recorded");
  });

  it("counts a run in its machine's health post as a run, as well as the runs list", () => {
    const jobs = built([
      job("posted", { health: { state: "healthy", lastRunAt: "2026-11-17T09:00:00Z" } }),
      job("no-post-time", { health: { state: "healthy" } }),
      job("null-time", { health: { state: "healthy", lastRunAt: null } }),
    ]);
    expect(jobs.map((entry) => [entry.name, entry.lastRunAt])).toEqual([
      ["no-post-time", null],
      ["null-time", null],
      ["posted", "2026-11-17T09:00:00Z"],
    ]);
    const { quiet, noRun } = splitJobsForFold(jobs);
    expect(quiet.map((entry) => entry.name)).toEqual(["posted"]);
    expect(noRun.map((entry) => entry.name)).toEqual(["no-post-time", "null-time"]);
  });

  it("keeps a job whose runs this Mezze could not read out of the no-run fold", () => {
    const jobs = built([job("unreadable", { runs: [{ id: "bad", status: "failed" }] })]);
    const { attention, noRun } = splitJobsForFold(jobs);
    expect(noRun).toEqual([]);
    expect(attention.map((entry) => entry.name)).toEqual(["unreadable"]);
  });

  it("treats an empty last-run time as none, and says why an opened job lists no runs", () => {
    const [blank] = built([job("blank", { health: { state: "healthy", lastRunAt: "  " } })]);
    if (blank === undefined) throw new Error("the desk lost its job");
    expect(blank.lastRunAt).toBeNull();
    expect(noRunsListedText(blank)).toBe("No run recorded.");
    expect(noRunsListedText({ ...blank, unreadableRuns: 1 })).toBe(
      "Runs were sent that this Mezze can't read.",
    );
    expect(noRunsListedText({ ...blank, lastRunAt: "2026-11-17T09:00:00Z" })).toBe(
      "Its machine reports a run; none is listed here.",
    );
  });

  it("has nothing to fold when every job needs a look, and counts the folded in words", () => {
    const folds = splitJobsForFold(built([job("p", { enabled: false })]));
    expect(folds.quiet).toEqual([]);
    expect(folds.noRun).toEqual([]);
    expect(quietJobsLabel(1)).toBe("1 job, all healthy");
    expect(quietJobsLabel(9)).toBe("9 jobs, all healthy");
  });
});
