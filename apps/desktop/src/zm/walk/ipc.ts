import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopIpc from "../../ipc/DesktopIpc.ts";
import * as Channels from "./channels.ts";
import * as WalkRecorder from "./WalkRecorder.ts";

class WalkError extends Schema.TaggedError<WalkError>()("WalkError", {
  message: Schema.String,
}) {}

const attempt = <A>(run: () => A | Promise<A>) =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (cause) =>
      new WalkError({ message: cause instanceof Error ? cause.message : "The walk failed." }),
  });

const WalkId = Schema.Struct({ walkId: Schema.String });
const Media = Schema.Struct({
  data: Schema.Uint8Array,
  mimeType: Schema.String,
  startedAt: Schema.Number,
});

const start = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_WALK_START_CHANNEL,
  payload: Schema.Struct({ webContentsId: Schema.Int, threadId: Schema.String }),
  result: Schema.Struct({
    walkId: Schema.String,
    dir: Schema.String,
    startedAt: Schema.Number,
    evidence: Schema.Boolean,
  }),
  handler: Effect.fn("z3.walk.start")(function* ({ webContentsId, threadId }, event) {
    const sender = event?.sender.id;
    if (sender === undefined) return yield* new WalkError({ message: "No window asked." });
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const recordsDir = environment.path.join(environment.stateDir, WalkRecorder.WALK_RECORDS_DIR);
    return yield* attempt(() =>
      WalkRecorder.startWalk({ webContentsId, sender, threadId, recordsDir }),
    );
  }),
});

const note = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_WALK_NOTE_CHANNEL,
  payload: WalkId,
  result: Schema.Struct({ noteId: Schema.Int }),
  handler: Effect.fn("z3.walk.note")(function* ({ walkId }) {
    return yield* attempt(() => WalkRecorder.addNote(walkId));
  }),
});

const noteText = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_WALK_NOTE_TEXT_CHANNEL,
  payload: Schema.Struct({ walkId: Schema.String, noteId: Schema.Int, text: Schema.String }),
  result: Schema.Void,
  handler: Effect.fn("z3.walk.noteText")(function* ({ walkId, noteId, text }) {
    yield* attempt(() => WalkRecorder.setNoteText(walkId, noteId, text));
  }),
});

const chapter = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_WALK_CHAPTER_CHANNEL,
  payload: WalkId,
  result: Schema.Struct({ chapter: Schema.Int }),
  handler: Effect.fn("z3.walk.chapter")(function* ({ walkId }) {
    return yield* attempt(() => WalkRecorder.addChapter(walkId));
  }),
});

const finish = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_WALK_FINISH_CHANNEL,
  payload: Schema.Struct({
    walkId: Schema.String,
    video: Schema.NullOr(
      Schema.Struct({ path: Schema.String, mimeType: Schema.String, startedAt: Schema.Number }),
    ),
    audio: Schema.NullOr(Media),
  }),
  result: Schema.Struct({ dir: Schema.String, prompt: Schema.String }),
  handler: Effect.fn("z3.walk.finish")(function* (input) {
    return yield* attempt(() => WalkRecorder.finishWalk(input));
  }),
});

const discard = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_WALK_DISCARD_CHANNEL,
  payload: WalkId,
  result: Schema.Void,
  handler: Effect.fn("z3.walk.discard")(function* ({ walkId }) {
    yield* attempt(() => WalkRecorder.discardWalk(walkId));
  }),
});

const open = DesktopIpc.makeIpcMethod({
  channel: Channels.Z3_WALK_OPEN_CHANNEL,
  payload: Schema.Struct({ dir: Schema.String, what: Schema.Literals(["report", "folder"]) }),
  result: Schema.Void,
  handler: Effect.fn("z3.walk.open")(function* ({ dir, what }) {
    yield* attempt(() => WalkRecorder.openWalk(dir, what));
  }),
});

export const installZ3WalkHandlers = Effect.fn("z3.walk.installHandlers")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  for (const method of [start, note, noteText, chapter, finish, discard, open]) {
    yield* ipc.handle(method);
  }
});
