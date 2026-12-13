import { ago, baseAnswers, type ZmFixtureScenario } from "../scenario.ts";

const issue = (
  id: string,
  title: string,
  status: string,
  extra: { project?: string; holder?: string; parent?: string; minutesAgo?: number } = {},
) => ({
  id,
  title,
  status,
  project: extra.project ?? "z3",
  priority: 2,
  ...(extra.holder === undefined ? {} : { holder: extra.holder }),
  ...(extra.parent === undefined ? {} : { parent: extra.parent }),
  updated_at: ago(extra.minutesAgo ?? 60),
});

const board = [
  issue("z3-a101", "Home page shows what needs you first", "in_progress", { holder: "claude" }),
  issue("z3-a102", "Settings fit on six pages", "open", { parent: "z3-a100" }),
  issue("z3-a103", "Phone gets one alert per card", "blocked", { parent: "z3-a100" }),
  issue("z3-a104", "Sign-in shows inline on the card", "closed", { minutesAgo: 30 }),
  issue("zm-b201", "Plain sentence when an action fails", "in_progress", {
    project: "zm",
    holder: "codex",
  }),
  issue("sengi-c301", "Weekly report shows the right totals", "open", { project: "sengi" }),
];

export const issues: ZmFixtureScenario = {
  name: "issues",
  about: "Work in play across three projects: running, blocked, done today, and one group.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.issues": board.map(({ project: _project, holder, ...rest }) => ({
          ...rest,
          ...(holder === undefined ? {} : { assignee: holder }),
        })),
        // Any issue opened shows this one: one answer per RPC.
        "zm.issue": {
          issue: {
            id: "z3-a101",
            title: "Home page shows what needs you first",
            status: "in_progress",
            priority: 2,
            assignee: "claude",
            description: "Lead with the cards waiting on you, then running work.",
            notes: "PR #41 open; review owner ivo.",
            acceptance_criteria: "Home opens on Needs you, and running work follows it.",
            updated_at: ago(60),
          },
          children: [],
          comments: [
            { id: "c1", text: "Started on the card order.", author: "claude", created_at: ago(50) },
          ],
          holder: "claude",
        },
        "zm.issueBoard": {
          today: "2026-11-16",
          closed: [
            0, 1, 0, 2, 3, 1, 0, 0, 4, 2, 1, 0, 0, 3, 5, 2, 1, 0, 0, 2, 3, 4, 1, 0, 0, 2, 3, 1, 2,
            1,
          ],
          issues: board.map(
            ({ id, title, status, project, priority, holder, parent, updated_at }) => ({
              id,
              title,
              status,
              project,
              priority,
              ...(holder === undefined ? {} : { holder }),
              ...(parent === undefined ? {} : { parent }),
              updated_at,
              ...(status === "closed" ? { closed_at: updated_at } : {}),
            }),
          ),
          groups: [
            {
              id: "z3-a100",
              title: "Calm cockpit",
              status: "open",
              project: "z3",
              total: 12,
              done: 4,
              month: 4,
              week: 3,
              today: 1,
              active_at: ago(30),
            },
          ],
          truncated: false,
        },
      },
    },
  ],
};
