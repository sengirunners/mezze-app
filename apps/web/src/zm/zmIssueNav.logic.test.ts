import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import {
  addPreparingComposerImages,
  removePreparingComposerImages,
} from "~/components/chat/preparingComposerImages";
import { closeThreadFind, openThreadFind } from "~/components/chat/threadFindStore";
import {
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { usePendingUserInputAnswers } from "~/questionAttachments";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { onShownIssueListKeyDown } from "./ZmIssueLine";
import {
  backToIssueList,
  closeIssueWhenComposerChanges,
  closeIssueWhenFindOpens,
  openIssueTab,
  recallIssueList,
  rememberIssueList,
  stagedIssue,
  toggleIssue,
  useStagedIssues,
} from "./zmIssueNav";

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const other = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

const panel = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);

beforeEach(() => {
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
  useStagedIssues.setState({ byThread: {} });
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  usePendingUserInputAnswers.setState({}, true);
  closeThreadFind();
});

describe("zmIssueNav", () => {
  it("Back drops the issue's tab and lands on the Issues list, whichever tab the issue came from", () => {
    const store = useRightPanelStore.getState();
    store.openExtension(ref, "zm-issues");
    openIssueTab(ref, "zm-1.2");
    openIssueTab(ref, "zm-1");
    expect(panel().activeSurfaceId).toBe("ext:zm-issue/zm-1");

    backToIssueList(ref, "zm-1");
    expect(panel().activeSurfaceId).toBe("ext:zm-issues");
    expect(panel().surfaces.map((surface) => surface.id)).toEqual([
      "ext:zm-issues",
      "ext:zm-issue/zm-1.2",
    ]);

    // An issue opened from Decisions, with no Issues tab yet.
    useRightPanelStore.setState({ byThreadKey: {} });
    openIssueTab(ref, "zm-9");
    backToIssueList(ref, "zm-9");
    expect(panel().surfaces.map((surface) => surface.id)).toEqual(["ext:zm-issues"]);
    expect(panel().activeSurfaceId).toBe("ext:zm-issues");
  });

  it("a row click shows its issue over the chat, a second click closes it, a hidden chat gets a tab", () => {
    toggleIssue(ref, "zm-1");
    expect(stagedIssue(ref)).toBe("zm-1");
    expect(panel().surfaces).toEqual([]);

    toggleIssue(ref, "zm-2");
    expect(stagedIssue(ref)).toBe("zm-2");
    expect(stagedIssue(other)).toBeUndefined();

    toggleIssue(ref, "zm-2");
    expect(stagedIssue(ref)).toBeUndefined();

    // A maximized panel hides the chat: the issue opens in a tab and the hidden one stays.
    toggleIssue(ref, "zm-3");
    useRightPanelStore.getState().openExtension(ref, "zm-issues");
    useRightPanelStore.getState().setMaximized(ref, true);
    toggleIssue(ref, "zm-3");
    expect(stagedIssue(ref)).toBe("zm-3");
    expect(panel().activeSurfaceId).toBe("ext:zm-issue/zm-3");

    // Escape in the list leaves the hidden issue alone and the key to the panel.
    let prevented = false;
    const escape = { key: "Escape", preventDefault: () => (prevented = true) };
    onShownIssueListKeyDown(ref, escape as unknown as React.KeyboardEvent<HTMLElement>);
    expect(stagedIssue(ref)).toBe("zm-3");
    expect(prevented).toBe(false);
  });

  it("remembers the list's place per thread", () => {
    rememberIssueList(ref, { scrollTop: 480, query: "#theme" });
    rememberIssueList(ref, { lens: "blocked" });
    expect(recallIssueList(ref)).toMatchObject({
      scrollTop: 480,
      query: "#theme",
      lens: "blocked",
    });
    expect(recallIssueList(other)).toMatchObject({ scrollTop: 0, query: "", lens: null });
  });

  it("closes the issue when a composer beneath changes as the reader sees it, and only then", async () => {
    const drafts = useComposerDraftStore.getState();
    const image = (id: string): ComposerImageAttachment => ({
      type: "image",
      id,
      name: `${id}.png`,
      mimeType: "image/png",
      sizeBytes: 5,
      file: new File(["image"], `${id}.png`, { type: "image/png" }),
      previewUrl: `blob:${id}`,
    });
    const file: ComposerFileAttachment = {
      type: "file",
      id: "file:report",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 6,
      file: new File(["report"], "report.pdf", { type: "application/pdf" }),
    };
    drafts.addImage(ref, image("image:shot"));
    drafts.addFiles(ref, [file]);
    addPreparingComposerImages(scopedThreadKey(ref), [
      { id: "image:late", name: "late.png", file: image("image:late").file, hidden: false },
    ]);
    using _preparing = {
      [Symbol.dispose]: () =>
        removePreparingComposerImages(scopedThreadKey(ref), new Set(["image:late"])),
    };
    const stop = closeIssueWhenComposerChanges(ref);
    toggleIssue(ref, "zm-1");

    // Bookkeeping the composer does not show, an image that was compressing, another thread.
    await drafts.syncPersistedAttachments(ref, [
      {
        id: "image:shot",
        name: "image:shot.png",
        mimeType: "image/png",
        sizeBytes: 5,
        dataUrl: "data:,",
      },
    ]);
    drafts.clearPersistedAttachments(ref);
    drafts.setFileUpload(ref, file.id, ref.environmentId, "upload:report");
    drafts.addImage(ref, image("image:late"));
    drafts.setPrompt(other, "elsewhere");
    expect(stagedIssue(ref)).toBe("zm-1");

    drafts.addImage(ref, image("image:added"));
    expect(stagedIssue(ref)).toBeUndefined();

    // "Add to chat" while a question is pending lands in its typed answer.
    toggleIssue(ref, "zm-2");
    usePendingUserInputAnswers.setState({
      [userInputDraftKey(ref.environmentId, ref.threadId, "request-1")]: {
        "question-1": { customAnswer: "src/app.ts" },
      },
    });
    expect(stagedIssue(ref)).toBeUndefined();

    stop();
    toggleIssue(ref, "zm-3");
    drafts.setPrompt(ref, "unwatched");
    expect(stagedIssue(ref)).toBe("zm-3");
  });

  it("find opening on a thread closes that thread's issue", () => {
    const stop = closeIssueWhenFindOpens();
    toggleIssue(ref, "zm-1");
    toggleIssue(other, "zm-2");

    openThreadFind(scopedThreadKey(other));
    expect(stagedIssue(other)).toBeUndefined();
    expect(stagedIssue(ref)).toBe("zm-1");

    openThreadFind(scopedThreadKey(ref));
    expect(stagedIssue(ref)).toBeUndefined();
    stop();
  });
});
