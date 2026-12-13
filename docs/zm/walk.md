# Walks in Mezze's browser

A walk is a narrated recording of an app, with notes and the browser's own evidence, that an agent
turns into work. Worm (`example-org/ux-walk-cap`) does this with Cap and a Chrome window it owns.
Mezze already owns a browser, so a walk here is one **Walk** button in the browser panel's toolbar.

## What a walk is, to the user

1. Click **Walk** in a browser tab. Mezze asks for the microphone once, then records the tab with your
   narration.
2. Click the walk timer for the walk panel. **Add a note** saves a screenshot and your words.
   **Option+Shift+M** saves a note from anywhere (the page too). **Option+Shift+click** on the page
   pins a note to that element. **New chapter** (Option+Shift+N) starts the next chapter.
3. **Stop**. Mezze writes the walk folder and prepares it: transcript, screenshots, timeline, brief.
4. **Send to this thread** puts the walk's prompt (`/ux-walk <folder> [what to do]`, the line Worm
   hands to Claude) in this thread's message, with the index, timelines, briefs, transcripts and a
   few screenshots attached, so a thread on another machine has them too. Nothing sends until you
   do. **Hand to an agent** starts a new thread in this project with the prompt instead.

## Reused from Worm, unchanged

- **The folder and every file in it.** Mezze writes the files Worm's recorder writes before
  processing (`session.json`, `actions.jsonl`, `notes/NN.png`, `NN-<chapter>/chapter.json` and
  `video.mp4`), then runs the engine Worm bundles (`Worm.app/Contents/Resources/ux-walk`, with its own Node)
  as `process <folder>` and `report <folder>`. Transcript, screenshots, timelines, sections, brief,
  `items.json` and `index.md` come from Worm's own engine, so harbor's `ux-walk` skill reads a Mezze
  walk exactly as it reads a Worm walk. Mezze never looks for a `ux-walk` command on PATH; the
  standalone ux-walk CLI is retired.
- **Settings and secrets.** `~/.config/ux-walk/config.json` (output folder, speakers, glossary,
  transcriber, brief) and the transcriber's Keychain item, both read by Worm's engine. Mezze holds
  no key and adds no setting.
- **The event schema.** `actions.jsonl` carries Worm's event shapes (`env`, `nav`, `click`,
  `change`, `note`, `console`, `pageerror`, `http`, `write`), so Worm's timeline names clicks, folds
  outages and attaches failed-request bodies the same way.

## New in Mezze

- **Capture from Mezze's own browser** (`apps/desktop/src/zm/walk/`). The Electron main process adds
  listeners to the tab's existing debugger session (the preview manager owns attach and detach):
  console warnings and errors, page exceptions, page changes, failed requests with redacted bodies
  and every write's status. A small page script (Mezze's own code) reports semantic clicks, select
  changes and the note shortcuts. Request bodies are kept only for failures, with secret-looking
  keys and emails redacted; field values are never logged.
- **Recording** extends the browser recorder: the walk starts and stops the same
  `startBrowserRecording` / `stopBrowserRecording`. The microphone is recorded alongside it and
  ffmpeg muxes the two at the measured start offset (Worm also calls first-frame alignment
  approximate).
- **The thread's agent reads along.** `zm_walk_evidence` (`apps/server/src/zm/browser/`) tails the
  walk's `actions.jsonl` from a cursor while it records. The desktop keeps one record per thread
  naming its latest walk in the state dir (`zm-walks/`), so it works only where the server runs in
  the desktop app; a remote environment says the evidence is not available there rather than
  relaying it, as Hand to an agent is local-only too.
- **Hand to an agent** starts a Mezze thread instead of a cmux workspace: same project, same model and
  modes as the thread the browser belongs to, in the project root.

## Not in v1

- Pause and resume, a pre-start topic or speaker prompt (the topic is the page title), live
  transcription and private backup, call audio, Meet captions.
- Mobile and the hosted web app: walks need the desktop's browser, Worm and `ffmpeg`. Server-rendered browser tabs (a remote environment's browser) have no Walk button.
- Agent-started walks (MCP). The recorder runs in the desktop renderer, which agents do not reach.
- Without Worm installed, the folder is still written (video, notes, evidence) and Mezze says
  what is missing; without `ffmpeg`, the raw video and audio are kept side by side.

## Traps

- The walk never attaches or detaches the debugger; it only adds and removes its own listener,
  binding and page script, and turns off the Network domain it turned on.
- Runtime replays buffered console messages when enabled; events stamped before the walk started
  are dropped.
- The upstream camera button still stops the shared recording. A walk that loses its video that
  way is finished from the narration and evidence alone (Worm's voice-memo chapter).
