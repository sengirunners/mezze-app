import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  openSpeechStream,
} from "@t3tools/client-runtime/voice-input";
import type { SpeechTranscriptionOptions } from "@t3tools/contracts";
import { batchReady, unsentText } from "@t3tools/zm-client/lanes";

import { runtime } from "~/lib/runtime";
import workletUrl from "~/speech/pcmWorklet.ts?worker&url";

// The worklet meters about 20 times a second; below this level counts as a pause.
const QUIET_LEVEL = 0.06;
const LEVEL_MS = 50;
const PAUSE_MS = 1_800;
// A speech stream and the worklet each stop at five minutes of audio; roll over before that.
const SEGMENT_MS = 4 * 60_000;

// A worklet that never answers "stop" must not hold the recording's save.
const settled = (stopped: Promise<void>) =>
  Promise.race([stopped, new Promise<void>((resolve) => setTimeout(resolve, 2_000))]);

export interface LaneListener {
  /** Sends what was said since the last batch, however short. */
  readonly flush: () => void;
  /**
   * Stops capture, resolving once the microphone is no longer read; the last words still arrive
   * through `onBatch`, before the returned `finished` settles.
   */
  readonly stop: () => Promise<{ readonly finished: Promise<void> }>;
}

interface Segment {
  readonly node: AudioWorkletNode;
  readonly speech: ReturnType<typeof openSpeechStream>;
  readonly abort: AbortController;
  readonly stopped: Promise<void>;
  committed: string;
  sent: string;
}

/**
 * Transcribes the recording's own microphone stream live on the environment the person chose for
 * voice, and hands each pause's new words to `onBatch`. It never stops the stream's tracks: the
 * recording owns them.
 */
export async function startLaneListener(input: {
  readonly stream: MediaStream;
  readonly prepared: PreparedConnection;
  readonly canSend: () => boolean;
  readonly options: SpeechTranscriptionOptions;
  readonly onBatch: (said: string) => void;
  readonly onError: (message: string) => void;
}): Promise<LaneListener> {
  const status = await runtime.runPromise(getEnvironmentSpeechStatus(input.prepared));
  if (!status.supported) throw new Error(status.reason);
  if (status.state === "missing-model") throw new Error("Download a voice model in Settings.");
  if (!status.supportsStreaming && !status.supportsBufferedStreaming) {
    throw new Error("This voice model can't transcribe live.");
  }

  const context = new AudioContext();
  await context.audioWorklet.addModule(workletUrl);
  const source = context.createMediaStreamSource(input.stream);
  let current: Segment | null = null;
  let quietMs = 0;
  let ended = false;

  const send = (segment: Segment, reason: "pause" | "flush", text = segment.committed) => {
    const unsent = unsentText(text, segment.sent);
    if (!batchReady(unsent, reason)) return;
    segment.sent = text.trim();
    input.onBatch(unsent);
  };

  const openSegment = async (): Promise<Segment> => {
    const url = await runtime.runPromise(getEnvironmentSpeechStreamUrl(input.prepared));
    const abort = new AbortController();
    const node = new AudioWorkletNode(context, "t3-pcm-capture", { channelCount: 1 });
    let markStopped!: () => void;
    const stopped = new Promise<void>((resolve) => {
      markStopped = resolve;
    });
    const segment: Segment = {
      node,
      abort,
      stopped,
      committed: "",
      sent: "",
      speech: openSpeechStream({
        url,
        options: input.options,
        signal: abort.signal,
        canSend: input.canSend,
        onText: (text) => {
          segment.committed = text.committed;
        },
        onError: (error) => {
          if (!ended) input.onError(error.message);
        },
      }),
    };
    node.port.onmessage = ({ data }: MessageEvent<Float32Array | number | "stopped" | "limit">) => {
      if (data === "stopped") return markStopped();
      if (data === "limit") return void roll();
      if (typeof data !== "number") return segment.speech.feed(data);
      if (segment !== current) return;
      quietMs = data < QUIET_LEVEL ? quietMs + LEVEL_MS : 0;
      if (quietMs === PAUSE_MS) send(segment, "pause");
    };
    source.connect(node);
    // The processor emits silence; connecting it keeps the graph running without playback.
    node.connect(context.destination);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
    node.port.postMessage("start");
    return segment;
  };

  const closeSegment = async (segment: Segment) => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
    segment.node.port.postMessage("stop");
    await settled(segment.stopped);
    segment.node.disconnect();
    segment.node.port.close();
    return segment.speech.finish().then(
      (text) => send(segment, "flush", text),
      () => undefined,
    );
  };

  let rolling = false;
  const roll = async () => {
    if (rolling || ended || !current) return;
    rolling = true;
    const previous = current;
    try {
      current = await openSegment();
      void closeSegment(previous);
    } catch (error) {
      input.onError(error instanceof Error ? error.message : String(error));
    } finally {
      rolling = false;
    }
  };

  current = await openSegment();
  await context.resume();
  const timer = setInterval(() => void roll(), SEGMENT_MS);

  return {
    flush: () => {
      if (current) send(current, "flush");
    },
    stop: async () => {
      if (ended) return { finished: Promise.resolve() };
      ended = true;
      clearInterval(timer);
      const last = current;
      current = null;
      const finished = (last ? closeSegment(last) : Promise.resolve()).finally(() => {
        source.disconnect();
        void context.close();
      });
      // Capture stops at once; the final words arrive while the recording saves.
      if (last) await settled(last.stopped);
      return { finished };
    },
  };
}
