import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  answerRoute,
  closingRoute,
  isNotChecked,
  settledRefusal,
  signedProblem,
} from "@t3tools/zm-client/decisions";
import type { PendingOutcome } from "@t3tools/zm-client/pendingAnswers";
import type { ZmDecision } from "@t3tools/zm-client/schema";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { MessageCircleQuestion, Undo2 } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmApprover, zmAskWithdraw, zmChoose, zmDecide } from "./state";
import { useAnswerRouting } from "./useAnswerRouting";
import { decisionRoute } from "./zmDecisionRoute";
import { pendingAnswers, usePendingAnswer } from "./zmPendingAnswers";

/**
 * The question this thread's last run ended on, which Z3 raised as a Decision so the thread did
 * not settle out of sight. Answer it here, steer by writing below, or clear it.
 */
export function ZmClosingQuestion(props: {
  threadRef: ScopedThreadRef;
  entry: ZmDecision;
  onChanged: () => void;
}) {
  const { threadRef, entry } = props;
  const navigate = useNavigate();
  const ask = entry.ask!;
  const project = entry.project_slug;
  const choose = useAtomCommand(zmChoose, { label: "answer question" });
  const decide = useAtomCommand(zmDecide, { label: "answer question signed" });
  const withdraw = useAtomCommand(zmAskWithdraw, { label: "clear question" });
  // The thread's environment raised it; the owner's own environment answers it, as in Decisions.
  const routing = useAnswerRouting({
    environmentId: threadRef.environmentId,
    projects: project ? [project] : [],
    visible: true,
    refused: [],
  });
  const via = routing.routeOf(project)?.via.environmentId ?? threadRef.environmentId;
  const canAnswer = useAtomValue(zmChoose.permissionAtom(via));
  // Z3's key at the ask's authority: a choice is signed with it exactly as in Decisions.
  const approver = useEnvironmentQuery(zmApprover({ environmentId: via, input: {} }));
  const canClear = useAtomValue(zmAskWithdraw.permissionAtom(threadRef.environmentId));
  const [sending, setSending] = useState<string | null>(null);
  // Cleared here, hidden until the next read drops it.
  const [done, setDone] = useState(false);
  // An answer waits 5 s for Undo in the same store as Decisions, so either place shows it.
  const pending = usePendingAnswer(threadRef.environmentId, ask.id);
  if (done || pending?.state.kind === "done") return null;

  const run = async (key: string, send: () => Promise<boolean>) => {
    setSending(key);
    const ok = await send();
    setSending(null);
    if (!ok) return;
    setDone(true);
    props.onChanged();
  };
  // Runs when the hold ends, maybe after this question unmounted: no state of its own here.
  const commit = async (
    choice: string,
    label: string,
    route: NonNullable<ReturnType<typeof closingRoute>>,
  ): Promise<PendingOutcome> => {
    if (route.kind === "decide") {
      const signed = await decide({ environmentId: via, input: route.input });
      if (signed._tag === "Success") return { kind: "done", line: label };
      approver.refresh();
      const failure = squashAtomCommandFailure(signed);
      const problem = signedProblem(
        typeof failure === "object" && failure !== null && "message" in failure
          ? String(failure.message)
          : String(failure),
      );
      const line = settledRefusal(problem);
      return line ? { kind: "terminal", line } : { kind: "failed", problem };
    }
    const result = await choose({ environmentId: via, input: route.input });
    if (result._tag !== "Success") {
      return {
        kind: "failed",
        problem: { message: "Mezze couldn't reach zm. Try again.", action: "retry" },
      };
    }
    if (result.value._tag === "decided") return { kind: "done", line: label };
    const line = settledRefusal(result.value.problem);
    return line ? { kind: "terminal", line } : { kind: "failed", problem: result.value.problem };
  };
  // Signed like Decisions when Z3's key is active; while it is still read, or a sign-in is needed,
  // the card opens in Decisions instead.
  const answer = (choice: string, label: string) => {
    if (!project) return;
    const route = closingRoute(
      ask,
      choice,
      answerRoute(ask, { project, decision: choice }, approver.data ?? undefined),
      approver.data !== null || approver.error !== null,
    );
    if (!route) {
      open();
      return;
    }
    pendingAnswers.hold(ask, {
      project,
      environmentId: threadRef.environmentId,
      label,
      snapshot: { choice },
      commit: () => commit(choice, label, route),
    });
  };
  const clear = () =>
    project
      ? run("clear", async () => {
          const result = await withdraw({
            environmentId: threadRef.environmentId,
            input: { id: ask.id, project },
          });
          if (result._tag === "Success") pendingAnswers.dismiss(threadRef.environmentId, ask.id);
          return result._tag === "Success";
        })
      : undefined;
  const open = () => void navigate(decisionRoute(threadRef.environmentId, ask.id));

  // First in both layouts, so React keeps the node and the announcement is read out.
  const status = (
    <p role="status" className="sr-only">
      {pending?.state.kind === "held" ? `Sending ${pending.label} in 5 seconds, Undo` : ""}
    </p>
  );
  if (pending?.state.kind === "held" || pending?.state.kind === "sending") {
    return (
      <section
        aria-label="The agent is waiting on you"
        className="mb-2 flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
      >
        {status}
        <MessageCircleQuestion aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm">Sending: {pending.label}</span>
        {/* A hold from Decisions is undone there, where its note goes back into the composer. */}
        {pending.state.kind === "held" && !pending.snapshot.row ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={`Undo ${pending.label}`}
            onClick={() => pendingAnswers.undo(threadRef.environmentId, ask.id)}
          >
            <Undo2 />
            Undo
          </Button>
        ) : null}
      </section>
    );
  }
  const failed = pending?.state.kind === "failed" ? pending.state.problem : undefined;

  return (
    <section
      aria-label="The agent is waiting on you"
      className="mb-2 flex flex-col gap-1.5 rounded-lg border border-border bg-background px-2.5 py-2 text-xs"
    >
      {status}
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <MessageCircleQuestion aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">The agent is waiting on you</span>
        {sending !== null ? <Spinner /> : null}
        <Button size="xs" variant="ghost-muted" onClick={open}>
          Open
        </Button>
        {canClear && project ? (
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={sending !== null}
            onClick={() => void clear()}
          >
            Clear
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-foreground">{ask.card?.question ?? ask.body}</p>
      {/* Held by zm's card judge: no choice takes until it is released, in Decisions. */}
      {isNotChecked(ask) ? (
        <p className="text-muted-foreground">
          zm's card checker could not read this card, so it is held. Open it in Decisions to release
          it.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {canAnswer && project && !isNotChecked(ask)
          ? (ask.card?.choices ?? []).map((choice) => (
              <Button
                key={choice.key}
                size="xs"
                variant="outline"
                disabled={sending !== null}
                onClick={() => answer(choice.key, choice.label)}
              >
                {choice.label}
              </Button>
            ))
          : null}
        <span className="text-muted-foreground">or reply below to steer it</span>
      </div>
      {failed ? (
        <div className="flex items-center gap-1.5">
          <p className="min-w-0 flex-1 text-destructive">{failed.message}</p>
          {failed.action === "retry" ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => pendingAnswers.retry(threadRef.environmentId, ask.id)}
            >
              Try again
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
