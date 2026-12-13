import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Footprints } from "lucide-react";
import { useEffect, useState } from "react";

import { useActiveBrowserRecordingTabIds } from "~/browser/browserRecording";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Kbd } from "~/components/ui/kbd";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { composerTargetKey } from "~/composerDraftStore";
import { newMessageId, newThreadId } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { sendWalkToComposer } from "../composerPlugins/walk/walkSends";
import {
  addWalkChapter,
  addWalkNote,
  closeWalk,
  discardWalk,
  saveWalkNoteText,
  startWalk,
  stopWalk,
  useWalkState,
  walkBridge,
  walkErrorMessage,
  type WalkState,
} from "./walkSession";

const isWalkShortcut = (event: KeyboardEvent) =>
  event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey;

export function Elapsed(props: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks the walk's elapsed-time label once a second
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);
  const seconds = Math.max(0, Math.floor((now - props.since) / 1000));
  return (
    <span className="tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

/** Walk in the browser toolbar: record the tab with narration, notes and the page's evidence. */
export function WalkButton(props: {
  threadRef: ScopedThreadRef;
  tabId: string | null;
  runtimeTabId: string | null;
}) {
  const { threadRef, tabId, runtimeTabId } = props;
  const walk = useWalkState(runtimeTabId);
  const activeRecordings = useActiveBrowserRecordingTabIds();
  const [open, setOpen] = useState(false);
  const recording = walk?.phase === "recording" ? walk : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shared browser recording can end outside the walk (camera button, closed tab); finish the walk from what it has
  useEffect(() => {
    if (recording && runtimeTabId && !activeRecordings.has(runtimeTabId)) {
      void stopWalk(runtimeTabId);
    }
  }, [recording, runtimeTabId, activeRecordings]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window-level walk shortcuts while Z3 itself has focus; the page script handles them inside the page
  useEffect(() => {
    if (!recording || !runtimeTabId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isWalkShortcut(event)) return;
      if (event.code === "KeyM") {
        event.preventDefault();
        void addWalkNote(runtimeTabId);
      } else if (event.code === "KeyN") {
        event.preventDefault();
        void addWalkChapter(runtimeTabId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [recording, runtimeTabId]);

  if (!walkBridge || !tabId || !runtimeTabId) return null;

  if (walk === null) {
    return (
      <Button
        variant="ghost"
        size="compact"
        type="button"
        title="Record a narrated walk with notes for an agent"
        onClick={() => void startWalk({ runtimeTabId, tabId, threadRef })}
      >
        <Footprints />
        Walk
      </Button>
    );
  }
  if (walk.phase === "starting" || walk.phase === "stopping") {
    return (
      <Button variant="ghost" size="compact" type="button" disabled>
        <Spinner />
        {walk.phase === "starting" ? "Starting" : "Saving"}
      </Button>
    );
  }

  const popoverOpen = open || (recording?.openNote ?? null) !== null;
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next && recording?.openNote != null)
      saveWalkNoteText(runtimeTabId, recording.openNote, "");
  };
  return (
    <Popover open={popoverOpen} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <Button
            variant={walk.phase === "recording" ? "secondary" : "ghost"}
            size="compact"
            type="button"
          />
        }
      >
        {walk.phase === "recording" ? (
          <>
            <span className="size-1.5 rounded-full bg-destructive" />
            <Elapsed since={walk.startedAt} />
          </>
        ) : walk.phase === "preparing" ? (
          <>
            <Spinner />
            Preparing
          </>
        ) : (
          <>
            <Footprints />
            Walk ready
          </>
        )}
      </PopoverTrigger>
      <PopoverPopup width="md" align="start">
        {walk.phase === "recording" ? (
          <RecordingPanel walk={walk} runtimeTabId={runtimeTabId} onDone={() => setOpen(false)} />
        ) : (
          <FinishedPanel
            walk={walk}
            threadRef={threadRef}
            onClose={() => {
              setOpen(false);
              closeWalk(runtimeTabId);
            }}
          />
        )}
      </PopoverPopup>
    </Popover>
  );
}

function RecordingPanel(props: {
  walk: Extract<WalkState, { phase: "recording" }>;
  runtimeTabId: string;
  onDone: () => void;
}) {
  const { walk, runtimeTabId } = props;
  const [text, setText] = useState("");
  const saveNote = () => {
    if (walk.openNote === null) return;
    saveWalkNoteText(runtimeTabId, walk.openNote, text);
    setText("");
  };
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-muted-foreground">
        Walking · chapter {walk.chapter} · {walk.notes} {walk.notes === 1 ? "note" : "notes"}
      </p>
      {walk.openNote !== null ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            saveNote();
          }}
        >
          <label className="text-xs text-muted-foreground" htmlFor="z3-walk-note">
            Note {walk.openNote} saved with a screenshot. Add words if you like.
          </label>
          <Input
            id="z3-walk-note"
            autoFocus
            value={text}
            placeholder="What did you see?"
            onChange={(event) => setText(event.target.value)}
          />
          <Button size="xs" type="submit">
            Save note
          </Button>
        </form>
      ) : (
        <div className="flex flex-col gap-1">
          <Button variant="outline" size="sm" onClick={() => void addWalkNote(runtimeTabId)}>
            Add a note <Kbd>⌥⇧M</Kbd>
          </Button>
          <Button variant="outline" size="sm" onClick={() => void addWalkChapter(runtimeTabId)}>
            New chapter <Kbd>⌥⇧N</Kbd>
          </Button>
          <p className="text-xs text-muted-foreground">
            Option-Shift-click on the page pins a note to what you click.
          </p>
        </div>
      )}
      {!walk.narration ? (
        <p className="text-xs text-muted-foreground">Your voice isn't being recorded.</p>
      ) : null}
      {!walk.evidence ? (
        <p className="text-xs text-muted-foreground">
          This tab's console and requests aren't being captured.
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() => {
            props.onDone();
            void stopWalk(runtimeTabId);
          }}
        >
          Stop walk
        </Button>
        <Button
          size="sm"
          variant="ghost-destructive"
          onClick={() => {
            props.onDone();
            void discardWalk(runtimeTabId);
          }}
        >
          Discard
        </Button>
      </div>
    </div>
  );
}

function FinishedPanel(props: {
  walk: Extract<WalkState, { phase: "preparing" | "done" }>;
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const { walk, threadRef } = props;
  const [ask, setAsk] = useState("");
  const [handing, setHanding] = useState(false);
  const navigate = useNavigate();
  const thread = useThreadShell(threadRef);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const prompt = ask.trim() ? `${walk.prompt} ${ask.replace(/\s+/g, " ").trim()}` : walk.prompt;
  // The walk folder is on this computer; only a thread here can read it.
  const canHandOff = thread !== null && threadRef.environmentId === primaryEnvironmentId;
  const ready = walk.phase === "done";

  const open = (what: "report" | "folder") =>
    void walkBridge?.open(walk.dir, what).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn't open the walk",
        description: walkErrorMessage(error),
      }),
    );

  const sendHere = () => {
    sendWalkToComposer(composerTargetKey(threadRef), { dir: walk.dir, ask });
    props.onClose();
  };

  const handOff = async () => {
    if (!thread || handing) return;
    setHanding(true);
    const threadId = newThreadId();
    const createdAt = new Date().toISOString();
    const title = `Walk ${walk.dir.split("/").at(-1) ?? ""}`.trim();
    const result = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text: prompt, attachments: [] },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        bootstrap: {
          createThread: {
            projectId: thread.projectId,
            title,
            modelSelection: thread.modelSelection,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            branch: null,
            worktreePath: null,
            createdAt,
          },
        },
        createdAt,
      },
    });
    setHanding(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: "Couldn't start the agent",
        description: walkErrorMessage(squashAtomCommandFailure(result)),
      });
      return;
    }
    props.onClose();
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(threadRef.environmentId, threadId)),
    });
  };

  return (
    <div className="flex flex-col gap-3 text-sm">
      {walk.phase === "preparing" ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Spinner />
          {walk.step}…
        </p>
      ) : (
        <p className="text-muted-foreground">
          {walk.message ?? "Transcript, timeline and brief are ready."}
        </p>
      )}
      <Textarea
        value={ask}
        placeholder="What should the agent do? (optional)"
        onChange={(event) => setAsk(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={thread === null || !ready}
          title="Add the walk to this thread's message, with its files attached"
          onClick={sendHere}
        >
          Send to this thread
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canHandOff || handing || !ready}
          title={
            canHandOff
              ? "Start a new thread in this project with the walk"
              : "Hand-off needs a thread on this computer, where the walk is saved"
          }
          onClick={() => void handOff()}
        >
          {handing ? <Spinner /> : null}
          Hand to an agent
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="xs" variant="ghost" onClick={() => open("report")}>
          Open report
        </Button>
        <Button size="xs" variant="ghost" onClick={() => open("folder")}>
          Show in Finder
        </Button>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => void navigator.clipboard?.writeText(prompt)}
        >
          Copy prompt
        </Button>
        {walk.phase === "done" ? (
          <Button size="xs" variant="ghost" onClick={props.onClose}>
            Done
          </Button>
        ) : null}
      </div>
    </div>
  );
}
