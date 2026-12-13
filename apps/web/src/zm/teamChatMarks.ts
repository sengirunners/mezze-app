import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmProject } from "@t3tools/zm-client/schema";
import {
  conversations,
  marksAheadOf,
  mergeMarks,
  type SeenMarks,
} from "@t3tools/zm-client/teamChat";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmMail, zmMailMarkRead, zmProjects } from "./state";

// Marks stored before zm kept them are the mail's own time text; new ones are milliseconds.
const StoredMarksSchema = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Number]),
);
const NO_MARKS: SeenMarks = {};
const NO_PROJECTS: readonly ZmProject[] = [];

// Each session hands zm the marks this browser holds once; zm keeps the later of two marks.
const migrated = new Set<EnvironmentId>();

/** Sends read marks to zm; a failure is not shown, the next open or session sends them again. */
export function useSendReadMarks(environmentId: EnvironmentId) {
  const command = useAtomCommand(zmMailMarkRead, { label: "mark chat read", reportFailure: false });
  const allowed = useAtomValue(zmMailMarkRead.permissionAtom(environmentId));
  const send = async (project: string, marks: readonly { conv: string; upto_ms: number }[]) => {
    const result = await command({ environmentId, input: { project, marks } });
    return result._tag === "Success";
  };
  return { allowed, send };
}

/**
 * What the reader has read in each conversation, shared with the panel shortcut's unread count:
 * zm's marks (the same on every device) merged with this browser's, which stay as a cache so a
 * dot clears at once and the list paints before the first poll. Setting writes the cache only.
 */
export function useTeamChatSeenMarks(environmentId: EnvironmentId) {
  const [local, setLocal] = useLocalStorage(
    `zm:team-chat:seen:${environmentId}`,
    NO_MARKS,
    StoredMarksSchema,
  );
  const mail = useEnvironmentQuery(zmMail({ environmentId, input: {} })).data;
  const projects =
    useEnvironmentQuery(zmProjects({ environmentId, input: {} })).data ?? NO_PROJECTS;
  const server = mail?.marks;
  const marks = mergeMarks(server ?? NO_MARKS, local);
  const { allowed, send } = useSendReadMarks(environmentId);

  const migrate = useEffectEvent(() => {
    if (mail === null || mail === undefined || server === undefined) return;
    migrated.add(environmentId);
    const list = conversations(mail.mail, {
      me: mail.me,
      projects,
      marks: NO_MARKS,
      updates: mail.updates ?? [],
    });
    for (const batch of marksAheadOf(local, server, list, projects)) {
      void send(batch.project, batch.marks);
    }
  });
  const ready = allowed && server !== undefined && projects.length > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands zm this browser's earlier marks, once per session, when zm's first marks arrive.
  useEffect(() => {
    if (ready && !migrated.has(environmentId)) migrate();
  }, [ready, environmentId]);

  return [marks, setLocal] as const;
}
