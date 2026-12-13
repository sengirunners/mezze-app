import { RegistryProvider } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import Sidebar from "../../components/Sidebar";
import { SidebarProvider } from "../../components/ui/sidebar";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "../../diffPanelStore";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import type { Project } from "../../types";

const state = vi.hoisted(() => ({ read: null as unknown, inputs: [] as unknown[] }));

vi.mock(import("../state"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const kept = Atom.make(() => state.read);
  return {
    ...actual,
    zmKeptWorktrees: ((key: { input: unknown }) => {
      state.inputs.push(key.input);
      return kept;
    }) as never,
  };
});
vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../../components/sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

import { ZmKeptWorktreeLine } from "./ZmKeptWorktreeLine";

const environmentId = EnvironmentId.make("local");
const thread = scopeThreadRef(environmentId, ThreadId.make("thread-1"));

function setup(files: Record<string, number> = {}) {
  state.inputs = [];
  state.read = {
    _tag: "Success",
    waiting: false,
    value: { threads: Object.entries(files).map(([threadId, n]) => ({ threadId, files: n })) },
  };
}

// The default thread list: an active thread, and a settled one in the Settled section's slim rows.
async function renderSidebar() {
  const project: Project = {
    id: ProjectId.make("project"),
    environmentId,
    title: "project",
    workspaceRoot: "/projects/project",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
  const active = makeThreadFixture({
    environmentId,
    projectId: project.id,
    id: ThreadId.make("thread-0"),
    title: "Active thread",
  });
  const settled = makeThreadFixture({
    environmentId,
    projectId: project.id,
    id: thread.threadId,
    title: "Settled thread",
    branch: "feature/kept",
    worktreePath: "/worktrees/kept",
    settledOverride: "settled",
    settledAt: "2026-01-01T00:00:00.000Z",
  });
  const activeRef = { environmentId, threadId: active.id };
  vi.mocked(useProjects).mockReturnValue([project]);
  vi.mocked(useQuietThreadShells).mockReturnValue([active, settled]);
  vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: activeRef });
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId, projectId: project.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: activeRef,
  });
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        environmentId,
        {
          scratchWorkspaceRoot: null,
          shellThreadFamilies: false,
        } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  return render(
    <RegistryProvider>
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </RegistryProvider>,
  );
}

async function rowOf(screen: Awaited<ReturnType<typeof renderSidebar>>, title: string) {
  const shelf = screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
  if (shelf?.getAttribute("aria-expanded") === "false") await userEvent.click(shelf);
  await expect.element(screen.getByText(title)).toBeVisible();
  return screen.getByText(title).element().closest<HTMLElement>("[data-sidebar-row]")!;
}

it("marks the settled thread's slim row and names the file count to screen readers", async () => {
  setup({ "thread-1": 4 });
  await using screen = await renderSidebar();
  const row = await rowOf(screen, "Settled thread");
  expect(row.dataset.testid).toBe("sidebar-row-slim");
  await expect.element(row).toHaveAccessibleDescription("Worktree kept · 4 uncommitted files");
  expect(row.querySelector("[data-slot=badge]")?.textContent).toBe(
    "Worktree kept · 4 uncommitted files",
  );
  // The active thread's row reads the same scan and shows nothing.
  expect((await rowOf(screen, "Active thread")).querySelector("[data-slot=badge]")).toBeNull();
});

it("leaves the slim row alone when cleanup does not keep its worktree", async () => {
  setup({ "thread-0": 2 });
  await using screen = await renderSidebar();
  expect((await rowOf(screen, "Settled thread")).querySelector("[data-slot=badge]")).toBeNull();
});

const line = (finished = true, onReviewChanges = vi.fn()) => (
  <RegistryProvider>
    <ZmKeptWorktreeLine threadRef={thread} finished={finished} onReviewChanges={onReviewChanges} />
  </RegistryProvider>
);

it("Review changes opens the panel on Uncommitted, the files the line counts", async () => {
  setup({ "thread-1": 4 });
  // The real opener picks the branch view, which also lists committed files.
  const onReviewChanges = vi.fn(() =>
    useDiffPanelStore.getState().selectGitScope(thread, "branch"),
  );
  await using screen = await render(line(true, onReviewChanges));
  await expect.element(screen.getByText("Worktree kept · 4 uncommitted files")).toBeVisible();
  expect(state.inputs).toContainEqual({ threadId: "thread-1" });
  await userEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(onReviewChanges).toHaveBeenCalledOnce();
  expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), thread)).toEqual({
    kind: "unstaged",
  });
});

it("does not promise the panel lists what keeps a tree with no uncommitted files", async () => {
  setup({ "thread-1": 0 });
  await using screen = await render(line());
  await expect
    .element(screen.getByText("Worktree kept · local changes the changes panel may not list"))
    .toBeVisible();
});

it("shows no line for another thread's worktree or an unfinished thread", async () => {
  setup({ "thread-2": 3 });
  await using screen = await render(line());
  expect(screen.container.querySelector("[data-kept-worktree-line]")).toBeNull();

  setup({ "thread-1": 3 });
  await screen.rerender(line(false));
  expect(screen.container.querySelector("[data-kept-worktree-line]")).toBeNull();
});

it("shows no line when the server cannot answer", async () => {
  setup();
  state.read = AsyncResult.fail(new Error("unsupported"));
  await using screen = await render(line());
  expect(screen.container.querySelector("[data-kept-worktree-line]")).toBeNull();
});
