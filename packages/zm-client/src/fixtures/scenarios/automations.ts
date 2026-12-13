import { ago, baseAnswers, type ZmFixtureScenario } from "../scenario.ts";

const run = (
  taskId: string,
  index: number,
  status: "succeeded" | "failed" | "running",
  extra: { result?: string; error?: string; outcome?: "acted" | "noop" } = {},
) => ({
  id: `${taskId}-run-${index}`,
  taskId,
  trigger: "scheduled" as const,
  status,
  startedAt: ago(60 * 24 * index + 30),
  endedAt: status === "running" ? null : ago(60 * 24 * index + 25),
  threadId: null,
  result: extra.result ?? null,
  error: extra.error ?? null,
  url: null,
  createdBy: "ivo",
  outcome: extra.outcome ?? null,
});

const summary = (
  taskId: string,
  title: string,
  health: "healthy" | "degraded" | "paused",
  runs: ReadonlyArray<ReturnType<typeof run>>,
  extra: { failureStreak?: number; autoPausedAt?: string; incidentAt?: string } = {},
) => ({
  taskId,
  title,
  description: null,
  labels: [],
  family: null,
  action: "agent" as const,
  scheduleText: "daily around 05:00 America/Los_Angeles",
  target: null,
  owner: "ivo",
  health,
  failureStreak: extra.failureStreak ?? 0,
  autoPausedAt: extra.autoPausedAt ?? null,
  incidentAt: extra.incidentAt ?? null,
  digest: null,
  runs,
});

export const automations: ZmFixtureScenario = {
  name: "automations",
  about: "Three jobs: one healthy, one failing, one paused by its failures.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.automations": {
          timeZone: "America/Los_Angeles",
          automations: [
            summary("tidy-downloads", "Tidy the downloads folder", "healthy", [
              run("tidy-downloads", 0, "succeeded", {
                result: "Moved 14 files.",
                outcome: "acted",
              }),
              run("tidy-downloads", 1, "succeeded", {
                result: "Nothing to move.",
                outcome: "noop",
              }),
            ]),
            summary(
              "weekly-report",
              "Send the weekly report",
              "degraded",
              [
                run("weekly-report", 0, "failed", { error: "The report page did not load." }),
                run("weekly-report", 1, "succeeded", { result: "Sent to 3 people." }),
              ],
              { failureStreak: 1, incidentAt: ago(25) },
            ),
            summary(
              "price-watch",
              "Watch prices for the new laptop",
              "paused",
              [0, 1, 2].map((index) =>
                run("price-watch", index, "failed", { error: "The store blocked the visit." }),
              ),
              { failureStreak: 3, autoPausedAt: ago(20), incidentAt: ago(60 * 48) },
            ),
          ],
        },
      },
    },
  ],
};
