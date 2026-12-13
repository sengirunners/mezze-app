// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-random -- Electron debugger callbacks and child processes for one local walk, outside any Effect runtime.
// One walk per browser tab: evidence from the tab's existing debugger session, notes from
// capturePage, and on stop the folder Worm's recorder writes, prepared by the engine Worm bundles.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";

import { type PageCommand, type WalkEvent, makeEvidence, pageMessage } from "./evidence.ts";
import {
  chapterRecord,
  chapterSpans,
  createWalkDir,
  handoffLine,
  progressText,
  readWalkConfig,
  sessionRecord,
} from "./folder.ts";
import { WALK_BINDING, WALK_PAGE_SCRIPT } from "./pageScript.ts";
import { Z3_WALK_EVENT_CHANNEL, type Z3WalkEvent, type Z3WalkFinishInput } from "./channels.ts";
import { findTool, locateWormEngine, run } from "../wormTools.ts";

type Debugger = Electron.Debugger;

interface Walk {
  readonly id: string;
  readonly dir: string;
  readonly topic: string;
  readonly url: string | null;
  readonly startedAt: number;
  readonly speakers: ReadonlyArray<string>;
  readonly guest: Electron.WebContents;
  readonly host: Electron.WebContents;
  readonly log: NodeFS.WriteStream;
  readonly chapterBreaks: number[];
  readonly evidence: ReturnType<typeof makeEvidence>;
  /** The thread's "current walk" record, which the server's zm_walk_evidence tool reads. */
  readonly recordFile: string;
  notes: number;
  scriptId: string | null;
  collecting: boolean;
  detach: (() => void) | null;
}

const walks = new Map<string, Walk>();
const knownDirs = new Set<string>();
let recordsReset = false;

/** Mirror `WALK_RECORDS_DIR` and `recordFileName` in apps/server/src/zm/browser/walkEvidence.ts. */
export const WALK_RECORDS_DIR = "zm-walks";
const recordFileName = (threadId: string) => `${threadId.replace(/[^\w-]/g, "_")}.json`;

const recordWalkId = (file: string) => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    return (parsed as { walkId?: unknown }).walkId;
  } catch {
    return undefined;
  }
};

// Best effort: a walk records whether or not its agent can read along.
function writeRecord(walk: Walk, endedAt?: number) {
  try {
    if (endedAt !== undefined && recordWalkId(walk.recordFile) !== walk.id) return;
    const record = { walkId: walk.id, dir: walk.dir, startedAt: walk.startedAt, endedAt };
    NodeFS.writeFileSync(`${walk.recordFile}.tmp`, JSON.stringify(record));
    NodeFS.renameSync(`${walk.recordFile}.tmp`, walk.recordFile);
  } catch {}
}

function removeRecord(walk: Walk) {
  try {
    if (recordWalkId(walk.recordFile) === walk.id) NodeFS.rmSync(walk.recordFile);
  } catch {}
}

/** Records from an earlier run name walks that ended with it. */
function resetRecords(dir: string) {
  if (!recordsReset) {
    recordsReset = true;
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
  NodeFS.mkdirSync(dir, { recursive: true });
}

const send = (walk: Walk, event: Z3WalkEvent) => {
  if (!walk.host.isDestroyed()) walk.host.send(Z3_WALK_EVENT_CHANNEL, event);
};

const write = (walk: Walk, event: WalkEvent) => {
  if (walk.collecting) walk.log.write(`${JSON.stringify(event)}\n`);
};

const requireWalk = (walkId: string) => {
  const walk = walks.get(walkId);
  if (!walk) throw new Error("This walk has already ended.");
  return walk;
};

const command = (dbg: Debugger, method: string, params: Record<string, unknown> = {}) =>
  dbg.sendCommand(method, params) as Promise<Record<string, unknown>>;

/** The guest must be a webview inside the window that asked. */
function guestFor(webContentsId: number, sender: number): Electron.WebContents {
  const guest = Electron.webContents.fromId(webContentsId);
  if (!guest || guest.isDestroyed() || guest.getType() !== "webview") {
    throw new Error("Mezze couldn't find this page. Reload the tab and try again.");
  }
  if (guest.hostWebContents?.id !== sender) {
    throw new Error("This page belongs to another window.");
  }
  return guest;
}

export async function startWalk(input: {
  readonly webContentsId: number;
  readonly sender: number;
  readonly threadId: string;
  readonly recordsDir: string;
}): Promise<{ walkId: string; dir: string; startedAt: number; evidence: boolean }> {
  const guest = guestFor(input.webContentsId, input.sender);
  const host = Electron.webContents.fromId(input.sender);
  if (!host) throw new Error("Mezze's window closed.");
  for (const walk of walks.values()) {
    if (walk.guest === guest && walk.collecting) throw new Error("This tab is already walking.");
  }
  const config = readWalkConfig();
  const startedAt = Date.now();
  const url = /^https?:/.test(guest.getURL()) ? guest.getURL() : null;
  const topic = guest.getTitle().trim() || (url ? new URL(url).hostname : "walk");
  const dir = createWalkDir(config.outDir, topic, new Date(startedAt));
  knownDirs.add(dir);
  const walk: Walk = {
    id: `walk-${startedAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    dir,
    topic,
    url,
    startedAt,
    speakers: config.speakers,
    guest,
    host,
    log: NodeFS.createWriteStream(NodePath.join(dir, "actions.jsonl"), { flags: "a" }),
    chapterBreaks: [],
    evidence: makeEvidence(startedAt),
    recordFile: NodePath.join(input.recordsDir, recordFileName(input.threadId)),
    notes: 0,
    scriptId: null,
    collecting: true,
    detach: null,
  };
  walks.set(walk.id, walk);
  if (url) write(walk, { t: startedAt, ev: "nav", url: url.slice(0, 400) });
  try {
    resetRecords(input.recordsDir);
  } catch {}
  writeRecord(walk);
  const evidence = await attachEvidence(walk).then(
    () => true,
    () => false,
  );
  return { walkId: walk.id, dir, startedAt, evidence };
}

// The preview manager owns attach and detach; a walk only adds its listener and page script.
async function attachEvidence(walk: Walk) {
  const dbg = walk.guest.debugger;
  if (!dbg.isAttached()) throw new Error("debugger not attached");
  const onMessage = (_event: unknown, method: string, params: Record<string, unknown>) => {
    if (!walk.collecting) return;
    if (method === "Runtime.bindingCalled") {
      if (params.name !== WALK_BINDING) return;
      const message = pageMessage(String(params.payload ?? ""), Date.now());
      if (message && "event" in message) write(walk, message.event);
      else if (message) void pageCommand(walk, message.command);
      return;
    }
    if (method === "Network.loadingFinished") {
      const finished = walk.evidence.finished(String(params.requestId));
      if (!finished) return;
      if (!finished.wantsBody) {
        const event = walk.evidence.finishedEvent(finished);
        if (event) write(walk, event);
        return;
      }
      void command(dbg, "Network.getResponseBody", { requestId: params.requestId })
        .then((body) => (body.base64Encoded ? undefined : String(body.body ?? "")))
        .catch(() => undefined)
        .then((body) => {
          const event = walk.evidence.finishedEvent(finished, body);
          if (event) write(walk, event);
        });
      return;
    }
    if (method === "Network.loadingFailed") {
      const event = walk.evidence.failed(String(params.requestId), String(params.errorText ?? ""));
      if (event) write(walk, event);
      return;
    }
    for (const event of walk.evidence.handle(method, params)) write(walk, event);
  };
  dbg.on("message", onMessage);
  walk.detach = () => dbg.off("message", onMessage);
  const tree = await command(dbg, "Page.getFrameTree").catch(() => ({}));
  const frame = (tree as { frameTree?: { frame?: { id?: string } } }).frameTree?.frame;
  if (frame?.id) walk.evidence.setMainFrame(frame.id);
  await command(dbg, "Page.enable");
  await command(dbg, "Runtime.enable");
  await command(dbg, "Network.enable", { maxPostDataSize: 4096 });
  await command(dbg, "Runtime.addBinding", { name: WALK_BINDING });
  const added = await command(dbg, "Page.addScriptToEvaluateOnNewDocument", {
    source: WALK_PAGE_SCRIPT,
  });
  walk.scriptId = typeof added.identifier === "string" ? added.identifier : null;
  await command(dbg, "Runtime.evaluate", { expression: WALK_PAGE_SCRIPT });
}

async function stopEvidence(walk: Walk) {
  if (!walk.collecting) return;
  walk.collecting = false;
  walk.detach?.();
  walk.detach = null;
  const dbg = walk.guest.isDestroyed() ? null : walk.guest.debugger;
  if (dbg?.isAttached()) {
    // Runtime and Page stay on: agents driving the tab use them.
    await Promise.allSettled([
      command(dbg, "Runtime.removeBinding", { name: WALK_BINDING }),
      walk.scriptId
        ? command(dbg, "Page.removeScriptToEvaluateOnNewDocument", { identifier: walk.scriptId })
        : Promise.resolve(),
      command(dbg, "Network.disable"),
    ]);
  }
  await new Promise<void>((resolve) => walk.log.end(resolve));
}

async function pageCommand(walk: Walk, command: PageCommand) {
  if (command.cmd === "chapter") {
    const chapter = addChapter(walk.id);
    send(walk, { walkId: walk.id, type: "chapter", chapter: chapter.chapter });
    return;
  }
  const note = await addNote(
    walk.id,
    command.cmd === "pin" ? { el: command.el, box: command.box, vw: command.vw } : undefined,
    command.cmd === "pin" ? command.url : undefined,
  ).catch(() => null);
  if (note) send(walk, { walkId: walk.id, type: "note", noteId: note.noteId });
}

/** A note now: its screenshot (cropped to the pinned element) and an empty text the user may fill. */
export async function addNote(
  walkId: string,
  pin?: {
    readonly el: Record<string, unknown>;
    readonly box: { x: number; y: number; w: number; h: number };
    readonly vw: number;
  },
  pageUrl?: string,
): Promise<{ noteId: number }> {
  const walk = requireWalk(walkId);
  if (!walk.collecting) throw new Error("This walk has stopped.");
  const id = ++walk.notes;
  const t = Date.now();
  const name = String(id).padStart(2, "0");
  const notesDir = NodePath.join(walk.dir, "notes");
  NodeFS.mkdirSync(notesDir, { recursive: true });
  const files: Record<string, string> = {};
  try {
    const image = await walk.guest.capturePage();
    if (!image.isEmpty()) {
      const size = image.getSize();
      if (pin) {
        const scale = size.width / pin.vw;
        const x = Math.max(0, pin.box.x - 48);
        const y = Math.max(0, pin.box.y - 48);
        const crop = {
          x: Math.round(x * scale),
          y: Math.round(y * scale),
          width: Math.round(Math.min(pin.vw, pin.box.x + pin.box.w + 48) * scale - x * scale),
          height: Math.round((pin.box.y + pin.box.h + 48) * scale - y * scale),
        };
        crop.width = Math.max(1, Math.min(crop.width, size.width - crop.x));
        crop.height = Math.max(1, Math.min(crop.height, size.height - crop.y));
        NodeFS.writeFileSync(NodePath.join(notesDir, `${name}.png`), image.crop(crop).toPNG());
        NodeFS.writeFileSync(NodePath.join(notesDir, `${name}-full.png`), image.toPNG());
        files.shot = `notes/${name}.png`;
        files.full = `notes/${name}-full.png`;
      } else {
        NodeFS.writeFileSync(NodePath.join(notesDir, `${name}.png`), image.toPNG());
        files.shot = `notes/${name}.png`;
      }
    }
  } catch {}
  write(walk, {
    t,
    ev: "note",
    id,
    mode: "pin",
    text: "",
    url: (pageUrl ?? walk.guest.getURL()).slice(0, 400),
    el: pin?.el ?? { tag: "page", text: walk.guest.getTitle().slice(0, 80) },
    ...(pin ? { box: pin.box } : {}),
    ...files,
  });
  return { noteId: id };
}

export function setNoteText(walkId: string, noteId: number, text: string) {
  const walk = requireWalk(walkId);
  if (!Number.isInteger(noteId) || noteId < 1 || noteId > walk.notes) return;
  write(walk, { t: Date.now(), ev: "note", id: noteId, edit: true, text: text.slice(0, 2000) });
}

export function addChapter(walkId: string): { chapter: number } {
  const walk = requireWalk(walkId);
  walk.chapterBreaks.push(Date.now());
  return { chapter: walk.chapterBreaks.length + 1 };
}

export async function discardWalk(walkId: string) {
  const walk = walks.get(walkId);
  if (!walk) return;
  walks.delete(walkId);
  await stopEvidence(walk);
  removeRecord(walk);
  NodeFS.rmSync(walk.dir, { recursive: true, force: true });
  knownDirs.delete(walk.dir);
}

const ffmpegCode = (ffmpeg: string, args: ReadonlyArray<string>, logFile: string) =>
  run(ffmpeg, ["-v", "error", "-y", ...args], undefined, logFile);

const encodeVideo = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"];
const encodeAudio = ["-c:a", "aac", "-b:a", "128k"];

function moveInto(source: string, target: string) {
  try {
    NodeFS.renameSync(source, target);
  } catch {
    NodeFS.copyFileSync(source, target);
    NodeFS.rmSync(source, { force: true });
  }
}

/** Stop collecting and write the folder; preparation continues and reports through events. */
export async function finishWalk(input: Z3WalkFinishInput): Promise<{
  dir: string;
  prompt: string;
}> {
  const walk = requireWalk(input.walkId);
  walks.delete(walk.id);
  await stopEvidence(walk);
  const endMs = Date.now();
  writeRecord(walk, endMs);
  const raw = NodePath.join(walk.dir, "recording");
  NodeFS.mkdirSync(raw, { recursive: true });
  let video: string | null = null;
  if (input.video) {
    const source = NodePath.resolve(input.video.path);
    if (/^browser-recording-/.test(NodePath.basename(source)) && NodeFS.statSync(source).isFile()) {
      video = NodePath.join(raw, `screen${NodePath.extname(source) || ".webm"}`);
      moveInto(source, video);
    }
  }
  let audio: string | null = null;
  if (input.audio && input.audio.data.byteLength > 0) {
    audio = NodePath.join(raw, input.audio.mimeType.includes("mp4") ? "voice.m4a" : "voice.webm");
    NodeFS.writeFileSync(audio, input.audio.data);
  }
  const mediaStart = video
    ? (input.video?.startedAt ?? walk.startedAt)
    : (input.audio?.startedAt ?? walk.startedAt);
  const chapters = chapterSpans(mediaStart, endMs, walk.chapterBreaks);
  const prompt = handoffLine(walk.dir);
  const writeSession = (statuses?: ReadonlyArray<string>) => {
    const record = sessionRecord({
      dir: walk.dir,
      topic: walk.topic,
      url: walk.url,
      startedAt: walk.startedAt,
      speakers: walk.speakers,
      chapters,
    });
    if (statuses) record.chapters.forEach((row, i) => (row.status = statuses[i] ?? row.status));
    NodeFS.writeFileSync(NodePath.join(walk.dir, "session.json"), JSON.stringify(record, null, 2));
  };
  writeSession();
  NodeFS.writeFileSync(NodePath.join(walk.dir, "agent-prompt.txt"), `${prompt}\n`);
  const audioLagMs = input.video && input.audio ? input.audio.startedAt - input.video.startedAt : 0;
  void prepare(walk, {
    video,
    videoMime: input.video?.mimeType ?? "",
    audio,
    audioLagMs,
    chapters,
    writeSession,
  });
  return { dir: walk.dir, prompt };
}

async function prepare(
  walk: Walk,
  media: {
    readonly video: string | null;
    readonly videoMime: string;
    readonly audio: string | null;
    /** How long after the screen's first frame the narration started. */
    readonly audioLagMs: number;
    readonly chapters: ReturnType<typeof chapterSpans>;
    readonly writeSession: (statuses?: ReadonlyArray<string>) => void;
  },
) {
  const done = (status: Extract<Z3WalkEvent, { type: "done" }>["status"], message?: string) =>
    send(walk, { walkId: walk.id, type: "done", status, ...(message ? { message } : {}) });
  const progress = (step: string) => send(walk, { walkId: walk.id, type: "progress", step });
  const logFile = NodePath.join(walk.dir, "z3-walk.log");
  const audioOnly = media.video === null;
  try {
    const ffmpeg = findTool("ffmpeg");
    if (!ffmpeg) {
      done(
        "needs-setup",
        "Saved the recording. Install ffmpeg to get the transcript and timeline.",
      );
      return;
    }
    if (!media.video && !media.audio) {
      done("failed", "Nothing was recorded.");
      return;
    }
    progress("Saving the video");
    // One file on one clock: the narration placed at its measured start against the screen.
    const whole = NodePath.join(walk.dir, "recording", audioOnly ? "walk.m4a" : "walk.mp4");
    const args: string[] = [];
    if (media.video) args.push("-i", media.video);
    if (media.audio) {
      if (media.video && media.audioLagMs !== 0) {
        args.push("-itsoffset", (media.audioLagMs / 1000).toFixed(3));
      }
      args.push("-i", media.audio);
    }
    if (media.video) {
      args.push("-map", "0:v:0");
      if (media.audio) args.push("-map", "1:a:0");
      const copy = /avc1|h264/i.test(media.videoMime) && media.chapters.length === 1;
      args.push(...(copy ? ["-c:v", "copy"] : encodeVideo));
      if (media.audio) args.push(...encodeAudio);
      args.push("-movflags", "+faststart");
    } else {
      args.push("-map", "0:a:0", ...encodeAudio);
    }
    args.push(whole);
    if ((await ffmpegCode(ffmpeg, args, logFile)) !== 0) {
      done("failed", "Couldn't save the video. The raw recording is in the walk folder.");
      return;
    }
    const mediaName = audioOnly ? "audio.m4a" : "video.mp4";
    const first = media.chapters[0]!;
    for (const chapter of media.chapters) {
      const chapterDir = NodePath.join(walk.dir, chapter.dir);
      NodeFS.mkdirSync(chapterDir, { recursive: true });
      const target = NodePath.join(chapterDir, mediaName);
      if (media.chapters.length === 1) {
        moveInto(whole, target);
      } else {
        const from = ((chapter.startMs - first.startMs) / 1000).toFixed(3);
        const to = ((chapter.endMs - first.startMs) / 1000).toFixed(3);
        const cut = ["-ss", from, "-to", to, "-i", whole];
        const code = await ffmpegCode(
          ffmpeg,
          audioOnly
            ? [...cut, ...encodeAudio, target]
            : [...cut, ...encodeVideo, ...encodeAudio, target],
          logFile,
        );
        if (code !== 0) {
          done(
            "failed",
            `Couldn't cut chapter ${chapter.n}. The raw recording is in the walk folder.`,
          );
          return;
        }
      }
      NodeFS.writeFileSync(
        NodePath.join(chapterDir, "chapter.json"),
        JSON.stringify(
          chapterRecord({
            chapter,
            topic: walk.topic,
            url: walk.url,
            speakers: walk.speakers,
            audioOnly,
          }),
          null,
          2,
        ),
      );
    }
    // The chapters hold the media now; the raw files stay only when saving fails.
    NodeFS.rmSync(NodePath.join(walk.dir, "recording"), { recursive: true, force: true });
    const engine = locateWormEngine();
    if (!engine) {
      done(
        "needs-setup",
        "Saved the walk. Install Worm to get the transcript, timeline and brief.",
      );
      return;
    }
    const env = { UXW_CAP_BINARY: engine.cli };
    progress("Preparing the walk");
    const code = await run(
      engine.node,
      [engine.script, "process", walk.dir],
      (line) => {
        const step = progressText(line);
        if (step) progress(step);
      },
      logFile,
      env,
    );
    await run(engine.node, [engine.script, "report", walk.dir], undefined, logFile, env);
    const status = code === 0 ? "ready" : code === 3 ? "no transcript" : "failed";
    media.writeSession(media.chapters.map(() => status));
    if (code === 0) done("ready");
    else if (code === 3) {
      done(
        "no-transcript",
        "The walk is ready without a transcript. Check the transcriber in Worm's settings.",
      );
    } else
      done("failed", "Preparing the walk failed. Details are in z3-walk.log in the walk folder.");
  } catch (error) {
    done("failed", error instanceof Error ? error.message : "Preparing the walk failed.");
  }
}

/** Only folders this app made, so a renderer cannot open or read arbitrary paths. */
export const isWalkDir = (dir: string) => knownDirs.has(dir);

export async function openWalk(dir: string, what: "report" | "folder") {
  if (!isWalkDir(dir)) throw new Error("Mezze didn't make that walk.");
  if (what === "folder") {
    Electron.shell.showItemInFolder(NodePath.join(dir, "index.md"));
    return;
  }
  const report = ["report.html", "index.md"]
    .map((f) => NodePath.join(dir, f))
    .find(NodeFS.existsSync);
  if (!report) {
    Electron.shell.showItemInFolder(dir);
    return;
  }
  const error = await Electron.shell.openPath(report);
  if (error) throw new Error(error);
}
