import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmProject } from "@t3tools/zm-client/schema";
import {
  badgeCount,
  type Conversation,
  conversations,
  markProject,
  mergeMarks,
  ownMark,
  type SeenMarks,
  zmMarkable,
} from "@t3tools/zm-client/teamChat";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";

import { useAtomCommand } from "../state/use-atom-command";
import { zmMail, zmMailMarkRead, zmProjects } from "./state";

const NO_MARKS: SeenMarks = {};
const NO_PROJECTS: readonly ZmProject[] = [];

// Marks this session wrote, per Mac, so a dot clears at once and stays cleared while offline.
// zm is the only store: nothing here reaches the phone's storage, and a restart starts empty.
const overlayAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<SeenMarks>(NO_MARKS).pipe(
    Atom.keepAlive,
    Atom.withLabel(`environment-data:zm:team-chat-overlay:${environmentId}`),
  ),
);

/** zm's marks with this session's merged over them; without marks from zm (an older one) nothing counts as unread. */
const effectiveMarks = (server: SeenMarks | undefined, overlay: SeenMarks): SeenMarks =>
  server === undefined ? NO_MARKS : mergeMarks(server, overlay);

export function useTeamChatMarks(
  environmentId: EnvironmentId,
  server: SeenMarks | undefined,
): SeenMarks {
  const overlay = useAtomValue(overlayAtom(environmentId));
  return useMemo(() => effectiveMarks(server, overlay), [server, overlay]);
}

/**
 * Unread chats across the Macs in `environmentIdsKey` (a JSON array; `[]` while the screen is
 * hidden, so nothing polls): what the Chat segment counts.
 */
export const zmUnreadChatAcross = Atom.family((environmentIdsKey: string) =>
  Atom.make((get): number => {
    let total = 0;
    for (const environmentId of JSON.parse(environmentIdsKey) as ReadonlyArray<EnvironmentId>) {
      const mail = AsyncResult.getOrElse(get(zmMail({ environmentId, input: {} })), () => null);
      if (mail === null) continue;
      const projects = AsyncResult.getOrElse(
        get(zmProjects({ environmentId, input: {} })),
        () => NO_PROJECTS,
      );
      const marks = effectiveMarks(mail.marks, get(overlayAtom(environmentId)));
      total += badgeCount(
        conversations(mail.mail, {
          me: mail.me,
          projects,
          marks,
          updates: mail.updates ?? [],
        }),
      );
    }
    return total;
  }).pipe(Atom.withLabel(`environment-data:zm:unread-chat-across:${environmentIdsKey}`)),
);

/**
 * Marks `chat` read on zm, up to its newest mail, while it is on screen and the app is in front,
 * and again as mail arrives. `serverMarks` undefined (an older zm) marks nothing. A failed write
 * goes again on the next poll; the overlay holds meanwhile.
 */
export function useMarkChatRead(options: {
  readonly environmentId: EnvironmentId;
  readonly chat: Conversation;
  readonly projects: readonly ZmProject[];
  readonly serverMarks: SeenMarks | undefined;
  /** The settled answer from zm, new with each poll, so a failed write is retried; null until one. */
  readonly polled: object | null;
  readonly active: boolean;
}) {
  const { environmentId, chat, projects, serverMarks, polled, active } = options;
  const setOverlay = useAtomSet(overlayAtom(environmentId));
  const overlay = useAtomValue(overlayAtom(environmentId));
  const mayMark = useAtomValue(zmMailMarkRead.permissionAtom(environmentId));
  const markRead = useAtomCommand(zmMailMarkRead, {
    label: "mark chat read",
    reportFailure: false,
  });
  const sent = useRef<{ conv: string; at: number } | null>(null);

  const newest = chat.mail[0] === undefined ? Number.NaN : Date.parse(chat.mail[0].created);
  const slug = markProject(chat, projects);
  const conv = chat.id;

  const run = useEffectEvent((allowed: boolean, conv: string, newest: number, slug?: string) => {
    if (serverMarks === undefined || Number.isNaN(newest)) return;
    if (newest > (ownMark(overlay, conv) ?? 0)) {
      setOverlay((previous) => mergeMarks(previous, { [conv]: newest }));
    }
    if (!allowed || slug === undefined || !zmMarkable(conv)) return;
    if (newest <= (ownMark(serverMarks, conv) ?? 0)) return;
    if (sent.current?.conv === conv && sent.current.at >= newest) return;
    sent.current = { conv, at: newest };
    void markRead({
      environmentId,
      input: { project: slug, marks: [{ conv, upto_ms: newest }] },
    }).then((result) => {
      if (result._tag !== "Success" && sent.current?.conv === conv && sent.current.at === newest) {
        sent.current = null;
      }
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells zm what the person read once the chat is on screen and the app in front, so every device agrees.
  useEffect(() => {
    if (active && polled !== null) run(mayMark, conv, newest, slug);
  }, [active, conv, newest, slug, mayMark, polled]);
}
