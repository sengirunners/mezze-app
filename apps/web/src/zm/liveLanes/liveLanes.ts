import { useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef, SpeechTranscriptionOptions } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

import { zmDecisionsChanged, zmLaneStart, zmLaneSuggest } from "../state";
import { type LaneListener, startLaneListener } from "./laneListener";

/** A suggestion started from this composer: where it went. */
export interface StartedLane {
  readonly id: string;
  readonly title: string;
  readonly issueId: string;
  readonly note?: string;
}

/** One composer's listening state; the suggestions themselves are zm asks (the rail reads them). */
export interface LiveLanes {
  readonly threadRef: ScopedThreadRef;
  readonly listening: boolean;
  readonly thinking: boolean;
  /** Why listening could not start or stopped early. */
  readonly problem: string | null;
  /** Titles suggested during this recording, never suggested again. */
  readonly suggested: ReadonlyArray<string>;
  readonly started: ReadonlyArray<StartedLane>;
}

// Keyed by composer target, like Worm runs: listening stays with the thread it started in.
const lanesAtom = Atom.make<ReadonlyMap<string, LiveLanes>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("zm:live-lanes"),
);

export function useLiveLanes(targetKey: string | null): LiveLanes | null {
  const lanes = useAtomValue(lanesAtom);
  return targetKey === null ? null : (lanes.get(targetKey) ?? null);
}

const read = (targetKey: string) => appAtomRegistry.get(lanesAtom).get(targetKey) ?? null;
const write = (targetKey: string, lanes: LiveLanes | null) => {
  const next = new Map(appAtomRegistry.get(lanesAtom));
  if (lanes === null) next.delete(targetKey);
  else next.set(targetKey, lanes);
  appAtomRegistry.set(lanesAtom, next);
};
// Nothing left to show or wait for: the rail's recording row goes away.
const idle = (lanes: LiveLanes) =>
  lanes.started.length === 0 && !lanes.listening && !lanes.thinking && lanes.problem === null;
const update = (targetKey: string, change: (lanes: LiveLanes) => LiveLanes | null) => {
  const lanes = read(targetKey);
  if (!lanes) return;
  const next = change(lanes);
  write(targetKey, next === null || idle(next) ? null : next);
};
const failureMessage = <A, E>(result: Extract<AtomCommandResult<A, E>, { _tag: "Failure" }>) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : String(error);
};

interface Session {
  readonly listener: LaneListener;
  /** Words batched while a suggestion call is out; sent together when it returns. */
  pending: string;
  /** The recording's words so far, for context. */
  heard: string;
}
const sessions = new Map<string, Session>();
const starting = new Set<string>();
// Stopped while the listener was still starting.
const stoppedEarly = new Set<string>();
const BEFORE_CHARS = 1_500;

const suggest = async (targetKey: string, said: string) => {
  const lanes = read(targetKey);
  const session = sessions.get(targetKey);
  if (!lanes) return;
  if (lanes.thinking) {
    if (session) session.pending = `${session.pending} ${said}`.trim();
    return;
  }
  const before = session?.heard.slice(-BEFORE_CHARS) ?? "";
  if (session) session.heard = `${session.heard} ${said}`.trim();
  write(targetKey, { ...lanes, thinking: true });
  const result = await runAtomCommand(
    appAtomRegistry,
    zmLaneSuggest,
    {
      environmentId: lanes.threadRef.environmentId,
      input: {
        threadId: lanes.threadRef.threadId,
        said: said.slice(-6_000),
        before,
        earlier: lanes.suggested.slice(-40),
      },
    },
    { label: "suggest work", reportFailure: false },
  );
  const asked = result._tag === "Success" ? result.value.asked : [];
  if (asked.length > 0) appAtomRegistry.update(zmDecisionsChanged, (count) => count + 1);
  update(targetKey, (current) => ({
    ...current,
    thinking: false,
    suggested: [...current.suggested, ...asked.map((entry) => entry.title)],
    problem:
      result._tag === "Success"
        ? null
        : isAtomCommandInterrupted(result)
          ? current.problem
          : failureMessage(result),
  }));
  const next = sessions.get(targetKey);
  if (next?.pending) {
    const queued = next.pending;
    next.pending = "";
    void suggest(targetKey, queued);
  }
};

export interface LiveLanesSetup {
  readonly threadRef: ScopedThreadRef;
  /** The voice destination the person consented to, and whether that consent still stands. */
  readonly prepared: PreparedConnection;
  readonly canSend: () => boolean;
  readonly options: SpeechTranscriptionOptions;
}

/** Starts suggesting work from a recording's microphone stream into this composer's thread. */
export async function startLiveLanes(
  targetKey: string,
  input: LiveLanesSetup & { readonly stream: MediaStream },
) {
  if (sessions.has(targetKey) || starting.has(targetKey)) return;
  starting.add(targetKey);
  write(targetKey, {
    threadRef: input.threadRef,
    listening: true,
    thinking: false,
    problem: null,
    suggested: [],
    started: read(targetKey)?.started ?? [],
  });
  try {
    const listener = await startLaneListener({
      ...input,
      onBatch: (said) => void suggest(targetKey, said),
      onError: (message) =>
        update(targetKey, (lanes) => ({ ...lanes, listening: false, problem: message })),
    });
    starting.delete(targetKey);
    if (stoppedEarly.delete(targetKey)) {
      sessions.set(targetKey, { listener, pending: "", heard: "" });
      return stopLiveLanes(targetKey);
    }
    sessions.set(targetKey, { listener, pending: "", heard: "" });
  } catch (error) {
    starting.delete(targetKey);
    stoppedEarly.delete(targetKey);
    update(targetKey, (lanes) => ({
      ...lanes,
      listening: false,
      problem: error instanceof Error ? error.message : String(error),
    }));
  }
}

/** Stops listening; undecided suggestions stay open asks until someone answers or clears them. */
export async function stopLiveLanes(targetKey: string) {
  const session = sessions.get(targetKey);
  if (starting.has(targetKey)) stoppedEarly.add(targetKey);
  sessions.delete(targetKey);
  // Still listening until the last words are in, so their suggestions have somewhere to land.
  const { finished } = (await session?.listener.stop()) ?? { finished: Promise.resolve() };
  void finished.then(() => update(targetKey, (lanes) => ({ ...lanes, listening: false })));
}

export function flushLiveLanes(targetKey: string) {
  sessions.get(targetKey)?.listener.flush();
}

/**
 * Answers a suggestion's ask Start, with its title and scope as the person left them, and files
 * it now. Resolves to why it did not start, or null.
 */
export async function startLane(
  threadRef: ScopedThreadRef,
  input: {
    readonly id: string;
    readonly project: string;
    readonly title?: string;
    readonly detail?: string;
  },
  headline: string,
): Promise<string | null> {
  const result = await runAtomCommand(
    appAtomRegistry,
    zmLaneStart,
    { environmentId: threadRef.environmentId, input },
    { label: "start work", reportFailure: false },
  );
  appAtomRegistry.update(zmDecisionsChanged, (count) => count + 1);
  if (result._tag !== "Success") return failureMessage(result);
  const started = result.value;
  if (started._tag === "refused") return started.problem.message;
  const targetKey = scopedThreadKey(threadRef);
  const entry: StartedLane = {
    id: input.id,
    title: input.title ?? headline,
    issueId: started.issueId,
    ...(started.note ? { note: started.note } : {}),
  };
  const lanes = read(targetKey);
  write(targetKey, {
    ...(lanes ?? {
      threadRef,
      listening: false,
      thinking: false,
      problem: null,
      suggested: [],
    }),
    started: [...(lanes?.started ?? []), entry],
  });
  return null;
}

export function hideStarted(targetKey: string, id: string) {
  update(targetKey, (lanes) => ({
    ...lanes,
    started: lanes.started.filter((entry) => entry.id !== id),
  }));
}

/** Drops the started notes and any problem; the recording row stays while it listens. */
export function clearLaneNotes(targetKey: string) {
  update(targetKey, (lanes) => ({ ...lanes, problem: null, started: [] }));
}
