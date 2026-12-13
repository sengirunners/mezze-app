import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { handOf, handState, handThreadId } from "@t3tools/zm-client/hand";
import type { ZmAsk } from "@t3tools/zm-client/schema";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { Bot, MessageSquare } from "lucide-react";

import { Button } from "~/components/ui/button";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";

import { zmApprover, zmAskHandStart } from "../state";
import { useHandStart, useStartHand } from "./handStarts";

/**
 * A hand card's part (zm `--hand`): before the answer, what the person's agent will do; after a
 * yes signed here, its thread or Start my agent; signed on another device, where to start it.
 */
export function ZmHandAction(props: {
  ask: ZmAsk;
  /** The environment whose key answers for the ask's project: the hand starts there. */
  via: { readonly environmentId: EnvironmentId; readonly label: string };
  project: string | undefined;
}) {
  if (!handOf(props.ask)) return null;
  return <HandPart {...props} />;
}

function HandPart(props: {
  ask: ZmAsk;
  via: { readonly environmentId: EnvironmentId; readonly label: string };
  project: string | undefined;
}) {
  const { ask, project } = props;
  const via = props.via.environmentId;
  const hand = handOf(ask)!;
  const approver = useEnvironmentQuery(zmApprover({ environmentId: via, input: {} }));
  const state = handState(ask, approver.data ?? undefined);
  const threadId = ThreadId.make(handThreadId(ask.id));
  const thread = useThreadShell(state === "startable" ? scopeThreadRef(via, threadId) : null);
  const start = useHandStart(via, ask.id);
  const startHand = useStartHand();
  const allowed = useAtomValue(zmAskHandStart.permissionAtom(via));
  const navigate = useNavigate();

  const brief = (
    <details className="text-muted-foreground text-xs">
      <summary className="cursor-pointer select-none">What your agent will do</summary>
      <p className="mt-1">
        Your own agent ({hand.agent}) on {props.via.label} works from this brief, as you, with full
        access.
      </p>
      <pre className="mt-1 whitespace-pre-wrap break-words font-sans">{hand.brief}</pre>
      {ask.card?.verify ? (
        <p className="mt-1 whitespace-pre-wrap break-words">
          <span className="font-medium text-foreground">Its check: </span>
          <code className="font-mono [overflow-wrap:anywhere]">{ask.card.verify.command}</code>
        </p>
      ) : null}
    </details>
  );
  if (state === "offer") return brief;
  // Until Z3's key is read, "elsewhere" only means unknown: say nothing yet.
  if (state === "elsewhere" && !approver.data) return null;
  if (state === "elsewhere") {
    return (
      <p className="text-muted-foreground text-xs">
        Answered on another device ({ask.decision?.approver ?? "another key"}); start it in Mezze
        there.
      </p>
    );
  }
  if (state !== "startable") return null;

  if (thread || start?.kind === "started") {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="flex min-w-0 items-center gap-1.5 text-sm">
          <Bot aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">Your agent's thread: {thread?.title ?? ask.card?.title}</span>
        </p>
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId: via, threadId },
            })
          }
        >
          <MessageSquare />
          Open thread
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      {brief}
      {start?.kind === "failed" ? (
        <p className="text-sm">Your agent didn't start: {start.message}</p>
      ) : null}
      {allowed && project ? (
        <Button
          size="xs"
          variant="outline"
          className="self-start"
          disabled={start?.kind === "starting"}
          onClick={() => void startHand(via, ask.id, project)}
        >
          <Bot />
          {start?.kind === "starting" ? "Starting your agent…" : "Start my agent"}
        </Button>
      ) : null}
    </div>
  );
}
