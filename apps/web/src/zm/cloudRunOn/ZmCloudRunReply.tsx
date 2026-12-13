import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";

import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import { zmCloudRunSend } from "../state";
import { cloudRunSendFailureWords } from "@t3tools/zm-client/automations";

interface Reply {
  readonly text: string;
  readonly phase: "idle" | "sending" | "sent" | "failed";
  readonly failure: string | null;
}

const IDLE: Reply = { text: "", phase: "idle", failure: null };

// One per run, shared by the composer's status line and the Cloud runs list, so a message sent
// from one shows as sent in the other. For this session only.
const replyAtom = Atom.family((_runId: string) =>
  Atom.make<Reply>(IDLE).pipe(Atom.keepAlive, Atom.withLabel("zm:cloud-run-reply")),
);

// Runs whose reply box is open, in one place so a status line can add its box only then.
const openRunsAtom = Atom.make<ReadonlyArray<string>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:cloud-run-reply-open"),
);

const toggleReply = (runId: string) => {
  const open = appAtomRegistry.get(openRunsAtom);
  appAtomRegistry.set(
    openRunsAtom,
    open.includes(runId) ? open.filter((id) => id !== runId) : [...open, runId],
  );
};

const replyBoxId = (runId: string) => `zm-cloud-run-reply-${runId}`;

const update = (runId: string, change: (reply: Reply) => Partial<Reply>) => {
  const atom = replyAtom(runId);
  const current = appAtomRegistry.get(atom);
  appAtomRegistry.set(atom, { ...current, ...change(current) });
};

async function send(environmentId: EnvironmentId, runId: string) {
  const current = appAtomRegistry.get(replyAtom(runId));
  const message = current.text.trim();
  if (message === "" || current.phase === "sending") return;
  update(runId, () => ({ phase: "sending", failure: null }));
  const result = await runAtomCommand(
    appAtomRegistry,
    zmCloudRunSend,
    { environmentId, input: { runId, message } },
    { label: "zm cloud run send", reportFailure: false },
  );
  if (result._tag === "Success") {
    // The text goes with it; what stays is the mark that it was sent.
    update(runId, () => ({ text: "", phase: "sent", failure: null }));
    return;
  }
  const error = squashAtomCommandFailure(result);
  update(runId, () => ({
    phase: "failed",
    failure: cloudRunSendFailureWords(
      error instanceof Error ? error.message : String(error),
      isAtomCommandInterrupted(result),
    ),
  }));
}

/** Opens the run's reply box; absent for a session this person may not message. */
export function ZmCloudRunReplyButton(props: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const allowed = useAtomValue(zmCloudRunSend.permissionAtom(props.environmentId));
  const open = useAtomValue(openRunsAtom).includes(props.runId);
  if (!allowed) return null;
  return (
    // Styled as the Session and Pull request links it sits between.
    <button
      type="button"
      className="cursor-pointer text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      aria-expanded={open}
      aria-controls={replyBoxId(props.runId)}
      onClick={() => toggleReply(props.runId)}
    >
      Message
    </button>
  );
}

/** The runs whose reply box is open, for a status line that adds nothing while it is closed. */
export function useZmCloudRunRepliesOpen(): ReadonlyArray<string> {
  return useAtomValue(openRunsAtom);
}

/**
 * The small reply box: one more message to the run's session. Claude Code queues it and does
 * not wait, so what shows is that it was sent; the session's reply is read on claude.ai.
 */
export function ZmCloudRunReplyBox(props: {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}) {
  const { environmentId, runId } = props;
  const allowed = useAtomValue(zmCloudRunSend.permissionAtom(environmentId));
  const reply = useAtomValue(replyAtom(runId));
  const open = useAtomValue(openRunsAtom).includes(runId);
  if (!allowed || !open) return null;
  const sending = reply.phase === "sending";
  return (
    <div id={replyBoxId(runId)} className="flex min-w-0 flex-col gap-1.5 px-1 py-1.5">
      <div className="flex min-w-0 items-end gap-2">
        <Textarea
          autoFocus
          size="sm"
          rows={2}
          aria-label="Message to the cloud session"
          placeholder="A correction, or an answer to what it was stuck on"
          value={reply.text}
          readOnly={sending}
          onChange={(event) =>
            update(runId, () => ({ text: event.target.value, phase: "idle", failure: null }))
          }
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send(environmentId, runId);
            }
          }}
        />
        <Button
          size="xs"
          disabled={sending || reply.text.trim() === ""}
          onClick={() => void send(environmentId, runId)}
        >
          {sending ? "Sending…" : "Send"}
        </Button>
      </div>
      {reply.phase === "sent" ? (
        <p className="text-muted-foreground text-xs" role="status">
          Sent. Its reply is read on claude.ai, in the session.
        </p>
      ) : null}
      {reply.phase === "failed" && reply.failure !== null ? (
        <p className="text-destructive text-xs" role="alert">
          Not sent: {reply.failure}
        </p>
      ) : null}
    </div>
  );
}
