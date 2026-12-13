import type { AutomationSummary, ZmAutomationList } from "@t3tools/zm-client/automations";
import type {
  ZmAgent,
  ZmAgentList,
  ZmDecision,
  ZmMail,
  ZmTeamRoom,
} from "@t3tools/zm-client/schema";
import { describe, expect, it } from "vite-plus/test";

import { askAlerts, AGENT_WAIT_MS, NOTHING_SEEN, zmAlertStep } from "./zmAlerts.logic";

const NOW = Date.parse("2026-11-05T12:00:00Z");

const ask = (id: string, extra: Partial<NonNullable<ZmDecision["ask"]>> = {}): ZmDecision => ({
  kind: "ask",
  ask: { id, status: "open", created: "2026-11-05T10:00:00Z", body: `question ${id}`, ...extra },
});
// A person's note to the reader (zm SPEC 9 "For you"); an agent's mail is a report, never alerted.
const mail = (id: string, forYou = true): ZmMail => ({
  id,
  from: "human:bea",
  body: id,
  created: `2026-11-05T10:00:0${id.at(-1)}Z`,
  ...(forYou ? { for_you: "know" } : {}),
});
const look = (
  decisions: ZmDecision[] | null,
  inbox: ZmMail[] | null = [],
  team: ZmTeamRoom | null = { mail: [] },
  automations: ZmAutomationList | null = { automations: [] },
  agents: ZmAgentList | null = { machine: "mac", agents: [] },
  now = NOW,
) => ({
  decisions: decisions === null ? null : { decisions, reader: ["ivo"] },
  mail: inbox,
  team,
  automations,
  agents,
  now,
});

describe("zmAlertStep", () => {
  it("alerts once per new ask and person's note; the first look only remembers", () => {
    const first = zmAlertStep(NOTHING_SEEN, look([ask("a1")], [mail("m1")]));
    expect(first.asks).toEqual([]);
    expect(first.mail).toEqual([]);
    // One card and one person's note.
    expect(first.badge).toBe(2);

    const second = zmAlertStep(
      first.seen,
      look(
        [ask("a1"), ask("a2")],
        [mail("m1"), mail("m2"), mail("m3", false), { ...mail("m4"), from: "mac/0e6681ab" }],
      ),
    );
    expect(second.asks.map((group) => group.primary.ask!.id)).toEqual(["a2"]);
    expect(second.mail.map((entry) => entry.id)).toEqual(["m2"]);
    expect(second.badge).toBe(4);

    const again = zmAlertStep(second.seen, look([ask("a1"), ask("a2")], [mail("m1"), mail("m2")]));
    expect(again.asks).toEqual([]);
    expect(again.mail).toEqual([]);
  });

  it("keeps a secondary burst on its own machine even with a primary alert", () => {
    const entries = ["primary", "one", "two", "three", "four"].map((id) => ask(id));
    const rows = entries.map((entry, index) => ({
      entry,
      from: index === 0 ? "home" : "studio",
      answerVia: "home",
    }));
    const step = zmAlertStep(zmAlertStep(NOTHING_SEEN, look([])).seen, look(entries));
    const alerts = askAlerts(step.asks, rows);
    expect(alerts.map(({ asks, route }) => [asks.length, route.params])).toEqual([
      [1, { environmentId: "home", askId: "primary" }],
      [4, { environmentId: "studio", askId: "one" }],
    ]);
  });

  it("does not alert for an ask joined to one already seen, and counts the group once", () => {
    const first = zmAlertStep(NOTHING_SEEN, look([ask("a1")]));
    const joined = zmAlertStep(first.seen, look([ask("a1"), ask("a2", { same_as: "a1" })]));
    expect(joined.asks).toEqual([]);
    expect(joined.badge).toBe(1);
  });

  it("folds an ask zm decided by default: no alert and no badge", () => {
    const applied = {
      by: "2026-11-05T12:00:00Z",
      apply_default: true,
      default_applied: "2026-11-05T12:00:05Z",
      card: { question: "Ship it?", choices: [{ key: "A", label: "Ship" }], recommend: "A" },
    };
    const first = zmAlertStep(NOTHING_SEEN, look([ask("a1")]));
    const step = zmAlertStep(first.seen, look([ask("a1", applied), ask("a2", applied)]));
    expect([step.asks, step.badge]).toEqual([[], 0]);
  });

  it("alerts once when an approved action failed and can run again, and badges it until confirmed", () => {
    const failed = (id: string, extra: object = {}) =>
      ask(id, {
        status: "answered",
        decision: { decision: "a", time: "2026-11-05T11:00:00Z", approver: "ivo" },
        action_state: {
          state: "failed",
          reason: "no machine took it",
          retryable: true,
          retry_until: "2026-11-05T12:30:00Z",
          ...extra,
        },
      });
    const first = zmAlertStep(NOTHING_SEEN, look([]));
    const step = zmAlertStep(first.seen, look([failed("f1")]));
    expect([step.failed.map((entry) => entry.id), step.badge]).toEqual([["f1"], 1]);
    const again = zmAlertStep(step.seen, look([failed("f1")]));
    expect([again.failed, again.badge]).toEqual([[], 1]);
    const seen = zmAlertStep(again.seen, look([failed("f1", { confirmed_at: "t" })]));
    expect(seen.badge).toBe(0);
    // A failure that cannot run again is the asker's (zm told it): no alert, no badge.
    const final = zmAlertStep(seen.seen, look([failed("f3", { retryable: false })]));
    expect([final.failed, final.badge]).toEqual([[], 0]);
    const expired = zmAlertStep(
      seen.seen,
      look([failed("f4", { retry_until: "2026-11-05T11:59:00Z" })]),
    );
    expect([expired.failed, expired.badge]).toEqual([[], 0]);
    // Someone else's approval that failed is theirs to see.
    const theirs = failed("f2");
    const other = {
      ...theirs,
      ask: { ...theirs.ask!, decision: { ...theirs.ask!.decision!, approver: "bea" } },
    };
    expect(zmAlertStep(seen.seen, look([other])).failed).toEqual([]);
  });

  it("badges the reader's own step until they say it is done, and never work in flight", () => {
    const approved = (id: string, extra: Partial<NonNullable<ZmDecision["ask"]>> = {}) =>
      ask(id, {
        status: "answered",
        owner: "ivo",
        decision: { decision: "a", time: "2026-11-05T11:00:00Z", approver: "ivo" },
        action_state: { state: "approved" },
        ...extra,
      });
    const ownerStep = {
      label: "Fill the form",
      steps: ["Fill it."],
      link: "https://example.com/form",
    };
    const card = { question: "Fill it?", choices: [], owner_step: ownerStep };
    const first = zmAlertStep(NOTHING_SEEN, look([]));
    const mine = zmAlertStep(first.seen, look([approved("s1", { card, your_step: true })]));
    expect(mine.badge).toBe(1);
    const said = approved("s1", {
      card,
      action_state: { state: "approved", step_done_at: "2026-11-05T11:30:00Z" },
    });
    const running = approved("r1", { action_state: { state: "running" } });
    const notDone = approved("n1");
    expect(zmAlertStep(mine.seen, look([said, running, notDone])).badge).toBe(0);
  });

  it("drops the badge when an ask is answered or withdrawn, and skips asks for someone else", () => {
    const first = zmAlertStep(NOTHING_SEEN, look([ask("a1"), ask("a2")]));
    expect(first.badge).toBe(2);
    const answered = zmAlertStep(
      first.seen,
      look([ask("a1", { status: "answered" }), { ...ask("a3"), owner_name: "bea" }]),
    );
    expect(answered.badge).toBe(0);
    expect(answered.asks).toEqual([]);
    expect(answered.taken).toEqual([]);
  });

  it("says once who took an ask that waited on the reader, and nothing for the reader's own answer", () => {
    const card = {
      card: {
        question: "Ship?",
        choices: [
          { key: "a", label: "Ship" },
          { key: "b", label: "Wait" },
        ],
      },
    };
    const decided = (approver: string) => ({
      ...card,
      status: "answered" as const,
      decision: { decision: "b", time: "2026-11-05T11:00:00Z", approver },
    });
    const first = zmAlertStep(NOTHING_SEEN, look([ask("a1", card), ask("a2", card)]));
    const step = zmAlertStep(
      first.seen,
      look([ask("a1", decided("bea")), ask("a2", decided("ivo"))]),
    );
    expect(step.taken).toEqual([{ by: "bea", choice: "Wait" }]);
    expect(zmAlertStep(step.seen, look([ask("a1", decided("bea"))])).taken).toEqual([]);
    // One answer to two asks of a group is one toast.
    const pair = zmAlertStep(NOTHING_SEEN, look([ask("g1", card), ask("g2", card)]));
    const both = look([ask("g1", decided("bea")), ask("g2", decided("bea"))]);
    expect(zmAlertStep(pair.seen, both).taken).toHaveLength(1);
    // With no reader identity it can't be someone else's answer.
    const anon = { ...both, decisions: { decisions: both.decisions!.decisions } };
    expect(zmAlertStep(pair.seen, anon).taken).toEqual([]);
  });

  it("counts an ask for any name of the reader's person, and by name only an ask with no person", () => {
    const forPerson = (id: string, owner_name: string, owner_person?: string): ZmDecision => ({
      ...ask(id, owner_person ? { owner_person } : {}),
      owner_name,
    });
    const step = zmAlertStep(NOTHING_SEEN, {
      ...look(null),
      decisions: {
        decisions: [
          forPerson("a1", "ivo-account", "gh:1"),
          forPerson("a2", "ivo", "gh:9"),
          forPerson("a3", "ivo"),
        ],
        reader: ["ivo"],
        readerPerson: ["gh:1"],
      },
    });
    // a1 by person, a3 by name; a2 is a different person who shares the name.
    expect(step.badge).toBe(2);
  });

  it("counts only asks: work labelled for the reader is a to-do, not a decision", () => {
    const work = (id: string, owner_name?: string): ZmDecision => ({
      kind: "work",
      work: { id, title: id },
      ...(owner_name ? { owner_name } : {}),
    });
    const step = zmAlertStep(
      NOTHING_SEEN,
      look([
        ask("a1", { subject: { work: "w1" } }),
        work("w1"),
        work("w2"),
        work("w3", "ivo"),
        work("w4", "bea"),
      ]),
    );
    expect(step.badge).toBe(1);
    expect(zmAlertStep(step.seen, look([])).badge).toBe(0);
  });

  it("keeps the last look when a list cannot be read, so it does not re-alert after", () => {
    const first = zmAlertStep(NOTHING_SEEN, look([ask("a1")]));
    const failed = zmAlertStep(first.seen, look(null, null, null, null));
    expect(failed.badge).toBeNull();
    expect(failed.seen).toEqual(first.seen);
    expect(zmAlertStep(failed.seen, look([ask("a1")])).asks).toEqual([]);
  });

  it("alerts once per teammate's note to the reader, not room chatter, their own, or one the inbox alerted", () => {
    const room = (...entries: ZmMail[]): ZmTeamRoom => ({ mail: entries, me: "human:ivo" });
    const note = (id: string, from = "human:bea") => ({ ...mail(id), from, to: "human:ivo" });
    // An agent's report to the reader is not a person's note.
    const report = (id: string) => ({ ...note(id, "mac/0e6681ab"), kind: "report" });
    const chatter = (id: string) => ({ ...note(id), to: "owners" });
    const first = zmAlertStep(NOTHING_SEEN, look([], [], room(note("t1"))));
    expect(first.team).toEqual([]);

    const nudge = mail("t4");
    const next = zmAlertStep(
      first.seen,
      look(
        [],
        [nudge],
        room(note("t1"), note("t2"), note("t3", "human:ivo"), chatter("t5"), report("t6"), nudge),
      ),
    );
    expect(next.mail.map((entry) => entry.id)).toEqual(["t4"]);
    expect(next.team.map((entry) => entry.id)).toEqual(["t2"]);
    expect(zmAlertStep(next.seen, look([], [nudge], room(note("t2"), nudge))).team).toEqual([]);
  });

  it("alerts once per failing automation per day", () => {
    const task = (taskId: string, incidentAt: string | null): AutomationSummary => ({
      taskId,
      title: taskId,
      description: null,
      labels: [],
      family: null,
      action: "agent",
      scheduleText: null,
      target: null,
      owner: null,
      health: incidentAt === null ? "healthy" : "degraded",
      failureStreak: incidentAt === null ? 0 : 1,
      autoPausedAt: null,
      incidentAt,
      digest: null,
      runs: [],
    });
    const tasks = (...automations: AutomationSummary[]) =>
      look([], [], { mail: [] }, { automations });
    const broken = (step: ReturnType<typeof zmAlertStep>) =>
      step.broken.map((entry) => entry.taskId);
    const [t0, t1, t2, t3] = [
      "2026-11-04T10:00:00Z",
      "2026-11-05T10:00:00Z",
      "2026-11-05T11:00:00Z",
      "2026-11-07T10:00:00Z",
    ];
    const first = zmAlertStep(NOTHING_SEEN, tasks(task("old", t0), task("triage", null)));
    expect(broken(first)).toEqual([]);
    const failing = zmAlertStep(first.seen, tasks(task("old", t0), task("triage", t1)));
    expect(broken(failing)).toEqual(["triage"]);
    expect(failing.badge).toBe(2);
    const paused = zmAlertStep(failing.seen, tasks(task("old", t0), task("triage", t1)));
    expect(broken(paused)).toEqual([]);
    // It recovered and failed again the same day: still once that day.
    const recovered = zmAlertStep(paused.seen, {
      ...tasks(task("triage", null)),
      now: Date.parse(t2),
    });
    const sameDay = zmAlertStep(recovered.seen, {
      ...tasks(task("triage", t2)),
      now: Date.parse(t2),
    });
    expect(broken(sameDay)).toEqual([]);
    // Still failing (same incident) on a later day: once that day too.
    expect(
      broken(zmAlertStep(sameDay.seen, { ...tasks(task("triage", t2)), now: Date.parse(t3) })),
    ).toEqual(["triage"]);
    expect(
      broken(zmAlertStep(sameDay.seen, { ...tasks(task("triage", t3)), now: Date.parse(t3) })),
    ).toEqual(["triage"]);
  });

  it("alerts once when an agent here stops at a prompt, not for asks, mail, pipes or other machines", () => {
    const agent = (address: string, extra: Partial<ZmAgent> = {}): ZmAgent => ({
      address,
      machine: "mac",
      agent: "claude",
      state: "needs_human",
      managed: true,
      work: [],
      ...extra,
    });
    const agents = (...list: ZmAgent[]): ZmAgentList => ({ machine: "mac", agents: list });
    const waiting = (step: ReturnType<typeof zmAlertStep>) =>
      step.waiting.map((entry) => entry.address);
    const first = zmAlertStep(
      NOTHING_SEEN,
      look([], [], undefined, undefined, agents(agent("mac/old"))),
    );
    expect(waiting(first)).toEqual([]);

    const next = zmAlertStep(
      first.seen,
      look(
        [ask("a1", { asked_by: "mac/asker" })],
        [{ ...mail("m1"), from: "mac/mailer" }],
        undefined,
        undefined,
        agents(
          agent("mac/old"),
          agent("mac/prompt"),
          agent("mac/asker"),
          agent("mac/mailer"),
          agent("mac/pipe", { pipe: true }),
          agent("dev-05/far", { machine: "dev-05" }),
          agent("mac/busy", { state: "running" }),
        ),
      ),
    );
    expect(waiting(next)).toEqual(["mac/prompt"]);

    // Answering the ask while zm still says it waits is not a new prompt.
    const answered = zmAlertStep(
      next.seen,
      look([], [], undefined, undefined, agents(agent("mac/prompt"), agent("mac/asker"))),
    );
    expect(waiting(answered)).toEqual([]);

    // An unreadable asks list could hide the ask behind a prompt.
    const unsure = zmAlertStep(
      answered.seen,
      look(null, [], undefined, undefined, agents(agent("mac/prompt"), agent("mac/unsure"))),
    );
    expect(waiting(unsure)).toEqual([]);

    // A list without its machine name is unreadable, not empty.
    const blind = zmAlertStep(
      unsure.seen,
      look([], [], undefined, undefined, { agents: [agent("mac/prompt")] }),
    );
    const sighted = zmAlertStep(
      blind.seen,
      look([], [], undefined, undefined, agents(agent("mac/prompt"))),
    );
    expect(waiting(sighted)).toEqual([]);

    const cleared = zmAlertStep(sighted.seen, look([], [], undefined, undefined, agents()));
    const again = zmAlertStep(
      cleared.seen,
      look(
        [],
        [],
        undefined,
        undefined,
        agents(
          agent("mac/prompt"),
          // A zm terminal running one agent is that agent's row.
          agent("mac/term", { agent: "shell" }),
          agent("mac/inner", { parent: "mac/term", state: "running" }),
        ),
      ),
    );
    expect(waiting(again)).toEqual(["mac/prompt", "mac/inner"]);
  });

  it("alerts for an agent at a prompt only after it has waited two minutes", () => {
    const stopped = new Date(NOW - 30_000).toISOString();
    const agents: ZmAgentList = {
      machine: "mac",
      agents: [
        {
          address: "mac/new",
          machine: "mac",
          agent: "claude",
          state: "needs_human",
          managed: true,
          work: [],
          activity_at: stopped,
        },
      ],
    };
    const first = zmAlertStep(
      NOTHING_SEEN,
      look([], [], undefined, undefined, { machine: "mac", agents: [] }),
    );
    const soon = zmAlertStep(first.seen, look([], [], undefined, undefined, agents));
    expect([soon.waiting, soon.badge]).toEqual([[], 0]);
    const later = zmAlertStep(
      soon.seen,
      look([], [], undefined, undefined, agents, NOW + AGENT_WAIT_MS),
    );
    expect([later.waiting.map((agent) => agent.address), later.badge]).toEqual([["mac/new"], 1]);
  });
});
