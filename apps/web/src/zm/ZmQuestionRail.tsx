import type { ScopedThreadRef } from "@t3tools/contracts";
import { isClosingQuestionAsk } from "@t3tools/zm-client/closingQuestions";
import { askDefault, askHeadline } from "@t3tools/zm-client/decisions";
import { isLaneAsk } from "@t3tools/zm-client/lanes";
import type { ZmDecision } from "@t3tools/zm-client/schema";
import { useNavigate } from "@tanstack/react-router";
import { MessageCircleQuestion } from "lucide-react";
import { useEffect } from "react";

import { useRelativeTimeState } from "~/hooks/useRelativeTimeState";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";

import { ZmLaneAsks } from "./liveLanes/ZmLaneAsks";
import { ZmClosingQuestion } from "./ZmClosingQuestion";
import { zmDecisions } from "./state";
import { decisionRoute } from "./zmDecisionRoute";
import { threadAskGroups } from "./zmDecisions.logic";
import { ZmWithdrawAsk } from "./ZmWithdrawAsk";
import { pendingAnswers, usePendingAnswers } from "./zmPendingAnswers";

const SHOWN = 3;

function Age(props: { at: string }) {
  const relative = useRelativeTimeState(props.at);
  return relative.status === "relative" ? relative.value : null;
}

/**
 * Fork seam above the composer: work suggested while recording, the question the last run ended
 * on, then the thread's other open asks.
 */
export function ZmQuestionRail(props: { threadRef: ScopedThreadRef | null }) {
  const { threadRef } = props;
  const decisions = useEnvironmentQuery(
    threadRef ? zmDecisions({ environmentId: threadRef.environmentId, input: {} }) : null,
  );
  const environmentId = threadRef?.environmentId;
  const readAt = decisions.isSuccess ? decisions.dataUpdatedAt : 0;
  const readData = decisions.data;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the held-answer store what zm lists as open now
  useEffect(() => {
    if (readAt === 0 || !readData || !environmentId) return;
    pendingAnswers.read(environmentId, readAt, readData.decisions);
  }, [environmentId, readAt, readData]);
  if (!threadRef) return null;
  const mine = (decisions.data?.decisions ?? []).filter(
    (entry) => entry.thread_id === threadRef.threadId,
  );
  // The newest drafted card for a question the thread ended on; older ones list with the rest.
  const closing = mine.findLast(
    (entry) => entry.ask?.status === "open" && isClosingQuestionAsk(entry.ask),
  );
  return (
    <>
      <ZmLaneAsks
        threadRef={threadRef}
        entries={mine.filter((entry) => entry.ask?.status === "open" && isLaneAsk(entry.ask))}
      />
      {closing ? (
        <ZmClosingQuestion
          key={closing.ask!.id}
          threadRef={threadRef}
          entry={closing}
          onChanged={decisions.refresh}
        />
      ) : null}
      <ZmOpenAsks
        threadRef={threadRef}
        decisions={mine.filter((entry) => !isLaneAsk(entry.ask) && entry !== closing)}
        onWithdrawn={decisions.refresh}
      />
    </>
  );
}

function ZmOpenAsks(props: {
  threadRef: ScopedThreadRef;
  decisions: ReadonlyArray<ZmDecision>;
  onWithdrawn: () => void;
}) {
  const { threadRef } = props;
  const navigate = useNavigate();
  const pending = usePendingAnswers();
  const groups = threadAskGroups(props.decisions, threadRef.threadId);
  if (groups.length === 0) return null;
  // An answer on its way can't be withdrawn under it; Undo it in Decisions first.
  const busy = new Set(
    pending.flatMap((entry) =>
      entry.environmentId === threadRef.environmentId &&
      (entry.state.kind === "held" || entry.state.kind === "sending")
        ? [entry.id]
        : [],
    ),
  );

  const open = (askId: string) => void navigate(decisionRoute(threadRef.environmentId, askId));

  return (
    <section
      aria-label="Open questions"
      className="mb-2 flex flex-col rounded-lg border border-border bg-background py-1 text-xs"
    >
      <p className="flex items-center gap-1.5 px-2.5 py-0.5 text-muted-foreground">
        <MessageCircleQuestion className="size-3.5" />
        {groups.length === 1 ? "1 open question" : `${groups.length} open questions`}
      </p>
      <ul className="flex flex-col">
        {groups.slice(0, SHOWN).map((group) => {
          const ask = group.primary.ask!;
          const priority = group.primary.priority;
          return (
            <li key={ask.id} className="flex min-w-0 items-center pr-1">
              <button
                type="button"
                className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 px-2.5 text-left outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
                onClick={() => open(ask.id)}
              >
                <span
                  className={cn(
                    "w-5 shrink-0 tabular-nums",
                    priority !== undefined && priority <= 1
                      ? "font-medium text-warning"
                      : "text-muted-foreground",
                  )}
                >
                  {priority === undefined ? null : `P${priority}`}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm">{askHeadline(ask)}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {askDefault(ask)?.kind === "applied" ? "Default applied" : "Waiting"} ·{" "}
                  <Age at={ask.created} />
                </span>
              </button>
              {[group.primary, ...group.duplicates].some((entry) =>
                busy.has(entry.ask!.id),
              ) ? null : (
                <ZmWithdrawAsk
                  compact
                  environmentId={threadRef.environmentId}
                  asks={[group.primary, ...group.duplicates]}
                  onWithdrawn={props.onWithdrawn}
                  onRefresh={props.onWithdrawn}
                />
              )}
            </li>
          );
        })}
      </ul>
      {groups.length > SHOWN ? (
        <button
          type="button"
          className="cursor-pointer self-start px-2.5 py-0.5 text-muted-foreground hover:text-foreground"
          onClick={() => open(groups[SHOWN]!.primary.ask!.id)}
        >
          {groups.length - SHOWN} more in Decisions
        </button>
      ) : null}
    </section>
  );
}
