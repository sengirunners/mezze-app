import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { getPreparingComposerImages } from "~/components/chat/preparingComposerImages";
import { useThreadFindStore } from "~/components/chat/threadFindStore";
import {
  type ComposerThreadDraftState,
  resolveComposerDraftKey,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { questionAttachmentDraftPrefix, usePendingUserInputAnswers } from "~/questionAttachments";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "~/rightPanelLayout";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { extensionSurface, keyedExtensionId } from "./extensionSurface";
import type { IssueLens, IssueSort } from "./zmIssueBoard.logic";

export const ZM_ISSUES_TAB_ID = "zm-issues";
export const ZM_ISSUE_TAB_ID = "zm-issue";

export const openIssueTab = (threadRef: ScopedThreadRef, id: string) =>
  useRightPanelStore.getState().openExtension(threadRef, keyedExtensionId(ZM_ISSUE_TAB_ID, id));

/** Back from an issue page: the Issues list is active again and this issue's tab is gone. */
export function backToIssueList(threadRef: ScopedThreadRef, id: string) {
  const store = useRightPanelStore.getState();
  store.openExtension(threadRef, ZM_ISSUES_TAB_ID);
  store.closeSurface(threadRef, extensionSurface(keyedExtensionId(ZM_ISSUE_TAB_ID, id)).id);
}

/**
 * The Issues list unmounts while an issue's tab is active (only the active tab renders), so the
 * view the reader left is kept here, per thread, and put back when the list returns.
 */
export interface IssueListView {
  readonly query: string;
  readonly lens: IssueLens | null;
  readonly sort: IssueSort | null;
  /** Showing zm's themes instead of the board. */
  readonly themes: boolean;
  readonly collapsed: ReadonlySet<string>;
  readonly expanded: ReadonlySet<string>;
  readonly scrollTop: number;
}

const EMPTY_VIEW: IssueListView = {
  query: "",
  lens: null,
  sort: null,
  themes: false,
  collapsed: new Set(),
  expanded: new Set(),
  scrollTop: 0,
};

const views = new Map<string, IssueListView>();

export const recallIssueList = (threadRef: ScopedThreadRef): IssueListView =>
  views.get(scopedThreadKey(threadRef)) ?? EMPTY_VIEW;

export function rememberIssueList(threadRef: ScopedThreadRef, patch: Partial<IssueListView>) {
  views.set(scopedThreadKey(threadRef), { ...recallIssueList(threadRef), ...patch });
}

/**
 * The issue a thread shows in its middle area (over the chat), opened from an issue list.
 * Kept per thread and in memory only: the chat is what a reload returns to.
 */
export const useStagedIssues = create<{ readonly byThread: Readonly<Record<string, string>> }>()(
  () => ({ byThread: {} }),
);

const setStagedIssue = (threadRef: ScopedThreadRef, id: string | null) =>
  useStagedIssues.setState((state) => {
    const { [scopedThreadKey(threadRef)]: _current, ...rest } = state.byThread;
    return { byThread: id === null ? rest : { ...rest, [scopedThreadKey(threadRef)]: id } };
  });

export const useStagedIssue = (threadRef: ScopedThreadRef): string | undefined =>
  useStagedIssues((state) => state.byThread[scopedThreadKey(threadRef)]);

/** Whether `id` is the issue over `threadRef`'s chat; a row re-renders only when that flips. */
export const useIsStagedIssue = (threadRef: ScopedThreadRef | undefined, id: string) =>
  useStagedIssues(
    (state) => threadRef !== undefined && state.byThread[scopedThreadKey(threadRef)] === id,
  );

/**
 * Whether an issue covers the chat. ChatView makes its canvas inert by it; a boolean, so
 * stepping through issues does not re-render the chat.
 */
export const useIssueCoversChat = (threadRef: ScopedThreadRef | null): boolean =>
  useStagedIssues((state) => threadRef !== null && scopedThreadKey(threadRef) in state.byThread);

export const stagedIssue = (threadRef: ScopedThreadRef): string | undefined =>
  useStagedIssues.getState().byThread[scopedThreadKey(threadRef)];

export const stageIssue = (threadRef: ScopedThreadRef, id: string) => setStagedIssue(threadRef, id);

export const closeStagedIssue = (threadRef: ScopedThreadRef) => setStagedIssue(threadRef, null);

type DraftStoreState = ReturnType<typeof useComposerDraftStore.getState>;
type AnswerStoreState = ReturnType<typeof usePendingUserInputAnswers.getState>;

/** What a composer shows of a draft; persistence and upload bookkeeping are left out. */
const shownDraft = (
  draft: ComposerThreadDraftState | undefined,
  preparingImageIds: ReadonlyArray<string>,
): readonly unknown[] => [
  draft?.prompt ?? "",
  // An image still compressing when the issue opened was already on show as its placeholder.
  [...new Set([...(draft?.images.map((image) => image.id) ?? []), ...preparingImageIds])]
    .toSorted()
    .join("\n"),
  draft?.files.map((file) => file.id).join("\n") ?? "",
  draft?.terminalContexts ?? [],
  draft?.previewAnnotations ?? [],
  draft?.reviewComments ?? [],
  draft?.threadContexts ?? [],
  draft?.environmentContexts ?? [],
  draft?.replyTo ?? null,
  draft?.activeProvider ?? null,
  // By value: the server confirming a pick writes an equal selection.
  JSON.stringify(
    (draft?.activeProvider && draft.modelSelectionByProvider[draft.activeProvider]) ?? null,
  ),
  draft?.runtimeMode ?? null,
  draft?.interactionMode ?? null,
];

const NO_ANSWERS = ["[]"];

const shownAnswers = (answers: AnswerStoreState[string]): readonly unknown[] => [
  JSON.stringify(
    Object.entries(answers)
      .map(([question, answer]) => [
        question,
        answer.customAnswer ?? "",
        answer.selectedOptionValues ?? [],
      ])
      .toSorted(),
  ),
];

/**
 * What the chat beneath an issue shows of its composers: the thread's draft, its open questions'
 * drafts and their typed answers (where "Add to chat" lands while a question is pending).
 */
function shownComposers(
  drafts: DraftStoreState,
  answers: AnswerStoreState,
  threadRef: ScopedThreadRef,
): Map<string, readonly unknown[]> {
  const own = resolveComposerDraftKey(drafts, threadRef) ?? "";
  const questions = questionAttachmentDraftPrefix(threadRef.environmentId, threadRef.threadId);
  const shown = new Map<string, readonly unknown[]>();
  for (const key of new Set([own, ...Object.keys(drafts.draftsByThreadKey)])) {
    if (key !== own && !key.startsWith(questions)) continue;
    const preparing = getPreparingComposerImages(key).map((image) => image.id);
    shown.set(`draft:${key}`, shownDraft(drafts.draftsByThreadKey[key], preparing));
  }
  const requests = userInputDraftKey(threadRef.environmentId, threadRef.threadId, "").slice(0, -3);
  for (const [key, value] of Object.entries(answers)) {
    if (key.startsWith(requests)) shown.set(`answer:${key}`, shownAnswers(value));
  }
  return shown;
}

const sameShown = (a: readonly unknown[], b: readonly unknown[]) =>
  a.every((value, index) => {
    const other = b[index];
    return (
      Object.is(value, other) ||
      (Array.isArray(value) && Array.isArray(other) && value.length + other.length === 0)
    );
  });

const unshown = (key: string) =>
  key.startsWith("answer:") ? NO_ANSWERS : shownDraft(undefined, []);

const sameComposers = (a: Map<string, readonly unknown[]>, b: Map<string, readonly unknown[]>) =>
  [...new Set([...a.keys(), ...b.keys()])].every((key) =>
    sameShown(a.get(key) ?? unshown(key), b.get(key) ?? unshown(key)),
  );

/**
 * Closes the issue over `threadRef`'s chat when its composers change the way the reader would see
 * them ("Add to chat", a dictation, a restored answer). `beforeClose` runs just before it closes.
 * Returns the unsubscribe.
 */
export function closeIssueWhenComposerChanges(
  threadRef: ScopedThreadRef,
  beforeClose?: () => void,
): () => void {
  const read = () =>
    shownComposers(
      useComposerDraftStore.getState(),
      usePendingUserInputAnswers.getState(),
      threadRef,
    );
  let seen = read();
  const check = () => {
    const next = read();
    if (sameComposers(seen, next)) return;
    seen = next;
    beforeClose?.();
    closeStagedIssue(threadRef);
  };
  const stopDrafts = useComposerDraftStore.subscribe(check);
  const stopAnswers = usePendingUserInputAnswers.subscribe(check);
  return () => {
    stopDrafts();
    stopAnswers();
  };
}

/**
 * Find opening on a thread (Cmd-F, the palette, a search hit in another thread) closes that
 * thread's issue, so find never opens under one. Returns the unsubscribe.
 */
export const closeIssueWhenFindOpens = () =>
  useThreadFindStore.subscribe((state, previous) => {
    const key = state.threadKey;
    if (key === null || state.focusRequestId === previous.focusRequestId) return;
    useStagedIssues.setState((staged) => {
      if (!(key in staged.byThread)) return staged;
      const { [key]: _closed, ...rest } = staged.byThread;
      return { byThread: rest };
    });
  });

/**
 * The window narrowing to the sheet layout closes every staged issue: the chat is behind the
 * sheet by then, and the issue would show in the strip beside it. Returns the unsubscribe.
 */
export function closeIssuesWhenSheetLayoutStarts(): () => void {
  const query = window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const onChange = (event: { readonly matches: boolean }) => {
    if (event.matches) useStagedIssues.setState({ byThread: {} });
  };
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** The chat is hidden behind the panel when the panel is a sheet or fills the window. */
export const middleHidden = (threadRef: ScopedThreadRef) =>
  (typeof window !== "undefined" &&
    window.matchMedia(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY).matches) ||
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).maximized ===
    true;

/**
 * A list row's click: shows its issue over the chat, and closes it when it is the one shown.
 * While the chat is hidden the issue opens in a tab, and the hidden one is left alone.
 */
export function toggleIssue(threadRef: ScopedThreadRef, id: string) {
  if (middleHidden(threadRef)) openIssueTab(threadRef, id);
  else if (stagedIssue(threadRef) === id) closeStagedIssue(threadRef);
  else stageIssue(threadRef, id);
}
