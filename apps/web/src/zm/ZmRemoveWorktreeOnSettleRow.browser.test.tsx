import { RegistryProvider } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type StorageCleanupReport,
  type ThreadId,
} from "@t3tools/contracts";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, type Screen } from "../../test/render";

const state = vi.hoisted(() => ({
  settings: {} as typeof DEFAULT_SERVER_SETTINGS,
  targetCount: 1,
  update: vi.fn(),
  report: null as StorageCleanupReport | null,
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const report = Atom.make(() => ({ _tag: "Success", value: state.report, waiting: false }));
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      storageCleanupReport: (() => report) as never,
    },
  };
});
vi.mock(import("~/components/settings/SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environments = Array.from({ length: state.targetCount }, (_, index) => ({
      environmentId: `env-${index}`,
      serverConfig: {
        settings: state.settings,
        environment: {
          capabilities: { storageCleanupRun: true, settledWorktreeCleanup: true },
        },
      },
    }));
    return {
      scope: { kind: "all" },
      environments,
      connectedEnvironments: environments,
      targets: environments.map(({ environmentId }) => ({
        environmentId,
        settings: state.settings,
      })),
    };
  }) as never,
}));
vi.mock(import("~/components/settings/useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() => state.settings) as never,
  useUpdateScopedSettings: () => state.update,
}));
vi.mock(import("~/components/settings/settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsRow: ({ title, control }: { title: ReactNode; control?: ReactNode }) => (
    <div>
      <h3>{title}</h3>
      {control}
    </div>
  ),
}));

import { ZmRemoveWorktreeOnSettleRow } from "./ZmRemoveWorktreeOnSettleRow";

function setup(worktreeSettledAfterDays: number | null = null) {
  state.settings = {
    ...DEFAULT_SERVER_SETTINGS,
    storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeSettledAfterDays },
  };
  state.targetCount = 1;
  state.report = null;
  state.update.mockReset();
}

const row = () => (
  <RegistryProvider>
    <ZmRemoveWorktreeOnSettleRow />
  </RegistryProvider>
);
const toggle = (screen: Screen) =>
  screen.getByRole("switch", { name: "Remove worktree on settle" });
const saves = () => state.update.mock.calls.map(([patch]) => patch.storageCleanup);

it("writes 0 when switched on and null when switched off", async () => {
  setup();
  await using screen = await render(row());
  await expect.element(toggle(screen)).not.toBeChecked();
  await userEvent.click(toggle(screen));
  expect(saves()).toEqual([{ worktreeSettledAfterDays: 0 }]);

  setup(0);
  await screen.rerender(row());
  await expect.element(toggle(screen)).toBeChecked();
  await userEvent.click(toggle(screen));
  expect(saves()).toEqual([{ worktreeSettledAfterDays: null }]);
});

it("shows a stored number of days as on and does not rewrite it", async () => {
  setup(3);
  await using screen = await render(row());
  await expect.element(toggle(screen)).toBeChecked();
  expect(state.update).not.toHaveBeenCalled();
});

const reportEntry = (
  outcome: "kept" | "removed",
  options: { kind?: "worktree" | "logs"; thread?: string; settled?: boolean } = {},
) => ({
  kind: options.kind ?? "worktree",
  outcome,
  reason: "Has uncommitted changes",
  path: "/tmp/wt",
  projectPath: null,
  threadId: (options.thread ?? "settled-1") as ThreadId,
  threadTitle: null,
  bytes: null,
  files: null,
  threadSettled: options.settled ?? true,
});
const report = (...entries: StorageCleanupReport["entries"][number][]): StorageCleanupReport => ({
  trigger: "automatic",
  startedAt: "2026-01-01T00:00:00.000Z",
  finishedAt: "2026-01-01T00:00:01.000Z",
  entries,
  counts: { removed: 0, kept: entries.length, failed: 0 },
  omittedCount: 0,
  bytesFreed: 0,
});

it("shows no Kept worktrees link when the report kept no worktree", async () => {
  setup(0);
  state.report = report(reportEntry("removed"), reportEntry("kept", { kind: "logs" }));
  await using screen = await render(row());
  await expect.element(toggle(screen)).toBeVisible();
  await expect.element(screen.getByText(/Kept worktrees/)).not.toBeInTheDocument();
});

it("counts kept worktrees the server marked settled, with no thread list to look them up in", async () => {
  setup(0);
  state.report = report(
    reportEntry("kept", { thread: "archived-1" }),
    reportEntry("kept", { thread: "subagent-1" }),
    reportEntry("kept", { thread: "deleted-1" }),
    reportEntry("kept", { thread: "active-1", settled: false }),
    reportEntry("kept", { thread: "running-1", settled: false }),
    reportEntry("removed", { thread: "settled-1" }),
  );
  await using screen = await render(row());
  const link = screen.getByRole("link", { name: "Kept worktrees · 3" });
  await expect.element(link).toBeVisible();
  await expect.element(link).toHaveAttribute("href", "/settings/maintenance");
});

it("hides the link when only unsettled worktrees were kept", async () => {
  setup(0);
  state.report = report(reportEntry("kept", { thread: "active-1", settled: false }));
  await using screen = await render(row());
  await expect.element(toggle(screen)).toBeVisible();
  await expect.element(screen.getByText(/Kept worktrees/)).not.toBeInTheDocument();
});

it("shows the link only while the toggle is on", async () => {
  setup(null);
  state.report = report(reportEntry("kept"));
  await using screen = await render(row());
  await expect.element(toggle(screen)).not.toBeChecked();
  await expect.element(screen.getByText(/Kept worktrees/)).not.toBeInTheDocument();

  setup(3);
  state.report = report(reportEntry("kept"));
  await screen.rerender(row());
  await expect.element(screen.getByRole("link", { name: "Kept worktrees · 1" })).toBeVisible();
});
