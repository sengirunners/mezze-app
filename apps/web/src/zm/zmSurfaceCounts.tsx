import type { EnvironmentId } from "@t3tools/contracts";
import { personMail } from "@t3tools/zm-client/decisions";
import type { ZmProject } from "@t3tools/zm-client/schema";
import { channelBadgeCount, channelList } from "@t3tools/zm-client/teamChat";

import { useNowMinuteMs } from "./zmClock";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { useAllDecisions } from "./all/allDecisions";
import { zmInbox, zmMail, zmProjects } from "./state";
import { pendingDecisionCount } from "./zmAlerts.logic";
import { useTeamChatSeenMarks } from "./teamChatMarks";

const NO_PROJECTS: readonly ZmProject[] = [];

/**
 * Decisions' Needs you: the reader's turn on every machine of theirs, and people's notes waiting
 * on them here; `atLeast` when a zm cut its list.
 */
function usePendingDecisionCount(environmentId: EnvironmentId) {
  const { mine, atLeast } = useAllDecisions();
  const inbox = useEnvironmentQuery(zmInbox({ environmentId, input: {} })).data;
  const now = useNowMinuteMs();
  const people = inbox ? personMail(inbox.mail).filter((entry) => !entry.acked_at).length : 0;
  return { count: (mine ? pendingDecisionCount(mine, now) : 0) + people, atLeast };
}

function useUnreadTeamChatCount(environmentId: EnvironmentId) {
  const mail = useEnvironmentQuery(zmMail({ environmentId, input: {} })).data;
  const projects =
    useEnvironmentQuery(zmProjects({ environmentId, input: {} })).data ?? NO_PROJECTS;
  const [marks] = useTeamChatSeenMarks(environmentId);
  return mail
    ? channelBadgeCount(
        channelList(mail.mail, {
          me: mail.me,
          projects,
          marks,
          ...(mail.channels === undefined ? {} : { channels: mail.channels }),
        }),
      )
    : 0;
}

/** Inline count pill for a surface's menu row; nothing when there is nothing waiting. */
export function ZmSurfaceBadge(props: { readonly extensionId: string }) {
  const environmentId = usePrimaryEnvironmentId();
  if (!environmentId) return null;
  if (props.extensionId === "zm-decisions") return <DecisionsBadge environmentId={environmentId} />;
  if (props.extensionId === "zm-team-chat") return <TeamChatBadge environmentId={environmentId} />;
  return null;
}

function DecisionsBadge(props: { environmentId: EnvironmentId }) {
  const { count, atLeast } = usePendingDecisionCount(props.environmentId);
  return <CountPill count={count} atLeast={atLeast} noun="pending" />;
}

function TeamChatBadge(props: { environmentId: EnvironmentId }) {
  return <CountPill count={useUnreadTeamChatCount(props.environmentId)} noun="unread" />;
}

function CountPill(props: { count: number; atLeast?: boolean; noun: string }) {
  if (props.count === 0) return null;
  return (
    <>
      <span className="sr-only">
        , {props.atLeast ? "at least " : ""}
        {props.count} {props.noun}
      </span>
      <span
        aria-hidden
        className="grid h-3.5 min-w-3.5 shrink-0 place-items-center rounded-full bg-warning px-0.5 text-4xs leading-none font-semibold text-white tabular-nums"
      >
        {props.count > 9 ? "9+" : props.atLeast ? `${props.count}+` : props.count}
      </span>
    </>
  );
}
