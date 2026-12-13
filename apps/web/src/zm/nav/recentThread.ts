import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import type { Atom } from "effect/reactivity";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { environmentThreadShells } from "~/state/threads";

type Shells = Atom.Type<typeof environmentThreadShells.navigationThreadShellsAtom>;

/** The most recently updated thread the sidebar lists on `environmentId`. */
function recentThreadRef(threads: Shells, environmentId: EnvironmentId | null) {
  if (environmentId === null) return null;
  let recent: Shells[number] | undefined;
  for (const thread of threads) {
    if (thread.environmentId !== environmentId) continue;
    if (recent === undefined || (thread.updatedAt ?? "") > (recent.updatedAt ?? ""))
      recent = thread;
  }
  return recent ? scopeThreadRef(recent.environmentId, recent.id) : null;
}

const THREAD_ROUTE = "/_chat/$environmentId/$threadId";
const DRAFT_ROUTE = "/_chat/draft/$draftId";

/** The chat on screen, a draft included: the one whose right panel is showing. */
function shownThreadRef(router: AnyRouter): ScopedThreadRef | null {
  for (const match of router.state.matches) {
    const params = match.params as { environmentId?: string; threadId?: string; draftId?: string };
    if (match.routeId === THREAD_ROUTE && params.environmentId && params.threadId) {
      return scopeThreadRef(
        params.environmentId as EnvironmentId,
        params.threadId as ScopedThreadRef["threadId"],
      );
    }
    if (match.routeId === DRAFT_ROUTE && params.draftId) {
      const draft = useComposerDraftStore.getState().getDraftSession(DraftId.make(params.draftId));
      return draft ? { environmentId: draft.environmentId, threadId: draft.threadId } : null;
    }
  }
  return null;
}

/**
 * Opens a zm surface in the right panel (the left sidebar is for sessions; owner ruling
 * 2026-11-16): in the chat on screen when it is on the primary machine, whose zm the surfaces
 * and their counts read, else in that machine's most recent chat, which it navigates to.
 * False when there is no chat to open it in.
 */
export function openZmSurface(router: AnyRouter, extensionId: string): boolean {
  const primary = appAtomRegistry.get(primaryEnvironmentIdAtom);
  const onScreen = shownThreadRef(router);
  const shown = onScreen !== null && onScreen.environmentId === primary ? onScreen : null;
  const target =
    shown ??
    recentThreadRef(
      appAtomRegistry.get(environmentThreadShells.navigationThreadShellsAtom),
      primary,
    );
  if (target === null) return false;
  useRightPanelStore.getState().openExtension(target, extensionId);
  if (shown === null) {
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: target.environmentId, threadId: target.threadId },
    });
  }
  return true;
}

export function useOpenZmSurface() {
  const router = useRouter();
  return (extensionId: string) => openZmSurface(router, extensionId);
}
