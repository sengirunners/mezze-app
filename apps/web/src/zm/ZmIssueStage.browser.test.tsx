import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";

import { stageIssue, stagedIssue, useIssueCoversChat, useStagedIssues } from "./zmIssueNav";
import { ZmIssueStage } from "./ZmIssueStage";

vi.mock(import("./ZmIssueTab"), () => ({
  ZmIssueContent: (() => <p>Issue page</p>) as never,
}));

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));

// ChatView's wiring: the canvas takes `inert` from useIssueCoversChat, the stage sits beside it.
function Chat(props: { list?: "shown" | "hidden"; focusComposer: () => void }) {
  const covered = useIssueCoversChat(ref);
  return (
    <div className="relative h-96">
      <div inert={covered}>
        <textarea aria-label="Message" />
      </div>
      <ZmIssueStage threadRef={ref} focusComposer={props.focusComposer} />
      {props.list ? (
        <ul hidden={props.list === "hidden"}>
          <li>
            <button type="button" data-issue-row data-issue-id="zm-1">
              Row zm-1
            </button>
          </li>
        </ul>
      ) : null}
    </div>
  );
}

it("covers the chat: its composer cannot take focus until the issue closes", async () => {
  useStagedIssues.setState({ byThread: {} });
  stageIssue(ref, "zm-1");
  const composerFocus = vi.fn();
  await using screen = await render(<Chat focusComposer={composerFocus} />);
  const composer = screen.container.querySelector("textarea");
  if (!composer) throw new Error("no composer");

  composer.focus();
  expect(document.activeElement).not.toBe(composer);

  await userEvent.click(screen.getByRole("button", { name: "Close issue" }));
  expect(stagedIssue(ref)).toBeUndefined();
  composer.focus();
  expect(document.activeElement).toBe(composer);
});

it.each([
  { list: "shown", row: true },
  { list: "hidden", row: false },
  { list: undefined, row: false },
] as const)("closing focuses the issue's row only when it is visible ($list)", async (c) => {
  useStagedIssues.setState({ byThread: {} });
  stageIssue(ref, "zm-1");
  const composerFocus = vi.fn();
  await using screen = await render(
    <Chat focusComposer={composerFocus} {...(c.list ? { list: c.list } : {})} />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Close issue" }));

  expect(document.activeElement?.textContent === "Row zm-1").toBe(c.row);
  expect(composerFocus).toHaveBeenCalledTimes(c.row ? 0 : 1);
});

it("closes the issue when the window narrows to the sheet layout", async () => {
  useStagedIssues.setState({ byThread: {} });
  stageIssue(ref, "zm-1");
  const listeners: Array<(event: { matches: boolean }) => void> = [];
  using _media = vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: false,
    addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) =>
      listeners.push(listener),
    removeEventListener: () => undefined,
  } as never);
  await using screen = await render(<Chat focusComposer={vi.fn()} />);

  listeners.forEach((listener) => listener({ matches: false }));
  expect(stagedIssue(ref)).toBe("zm-1");
  listeners.forEach((listener) => listener({ matches: true }));
  await expect.element(screen.getByRole("button", { name: "Close issue" })).not.toBeInTheDocument();
  expect(stagedIssue(ref)).toBeUndefined();
});
