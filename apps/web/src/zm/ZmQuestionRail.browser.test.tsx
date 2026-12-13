import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ZmAsk } from "@t3tools/zm-client/schema";
import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  RouterProvider,
} from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { zmDecisions } from "./state";
import { fakeTimers, render } from "../../test/render";
import { ZmQuestionRail } from "./ZmQuestionRail";
import { Route as decisionPage } from "../routes/_chat.decisions_.$environmentId.$askId";
import { pendingAnswers } from "./zmPendingAnswers";

const ask = {
  id: "target",
  status: "open",
  created: "2026-12-10T10:00:00Z",
  card: { question: "Use blue?", choices: [{ key: "blue", label: "Blue" }], recommend: "blue" },
  apply_default: true,
  by: "2026-12-10T11:00:00Z",
} satisfies ZmAsk;

const environmentId = EnvironmentId.make("secondary");
const initialValues = [
  [
    zmDecisions({ environmentId, input: {} }),
    AsyncResult.success({
      decisions: [
        {
          kind: "ask",
          thread_id: "other",
          project_slug: "another",
          ask: { id: "other", status: "open", created: ask.created, body: "Other" },
        },
        { kind: "ask", thread_id: "thread", project_slug: "garden", ask },
        {
          kind: "ask",
          project_slug: "garden",
          ask: {
            ...ask,
            id: "approved",
            status: "answered",
            decision: { decision: "blue", time: ask.by },
          },
        },
        {
          kind: "ask",
          thread_id: "thread",
          project_slug: "garden",
          ask: {
            ...ask,
            id: "applied",
            card: { ...ask.card, question: "Already applied?" },
            default_applied: ask.by,
          },
        },
      ],
    }),
    { skipInitialRun: true },
  ],
] as const;

it("opens the exact secondary card across projects without visiting the draft landing page", async () => {
  const root = createRootRoute();
  const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
  const rail = createRoute({
    getParentRoute: () => chat,
    path: "/primary/other",
    component: () => (
      <ZmQuestionRail threadRef={{ environmentId, threadId: ThreadId.make("thread") }} />
    ),
  });
  const decision = decisionPage.update({
    getParentRoute: () => chat,
    id: "/decisions_/$environmentId/$askId",
    path: "/decisions/$environmentId/$askId",
  } as never);
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren([rail, decision])]),
    history: createMemoryHistory({ initialEntries: ["/primary/other"] }),
  });
  await using screen = await render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider router={router} />
    </RegistryProvider>,
    { router: false },
  );
  const target = screen.getByRole("button", { name: /Use blue.*Waiting/ });
  await expect
    .element(screen.getByRole("button", { name: /Already applied.*Default applied/ }))
    .toBeVisible();
  await userEvent.click(target);
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe("/decisions/secondary/target"),
  );
  // The decision page loads lazily; beside the rest of the zm suite that takes over a second.
  await vi.waitFor(
    () => expect(document.activeElement?.getAttribute("data-zm-row")).toBe("ask:target"),
    { timeout: 8000 },
  );
  await router.navigate({
    to: "/decisions/$environmentId/$askId",
    params: { environmentId, askId: "approved" },
  });
  await vi.waitFor(() =>
    expect(document.activeElement?.getAttribute("data-zm-row")).toBe("ask:approved"),
  );
  expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");
});

it("keeps Undo available after hiding one second into the five-second hold", async () => {
  using _timers = fakeTimers();
  using _hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const commit = vi.fn(async () => ({ kind: "done" as const, line: "Sent" }));
  pendingAnswers.hold(ask, {
    environmentId: "secondary",
    project: "garden",
    label: "Blue",
    snapshot: { choice: "blue" },
    commit,
  });
  await vi.advanceTimersByTimeAsync(1000);
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("pagehide"));
  await vi.advanceTimersByTimeAsync(3999);
  expect(pendingAnswers.undo("secondary", ask.id)).toBeDefined();
  await vi.advanceTimersByTimeAsync(1);
  expect(commit).not.toHaveBeenCalled();
});
