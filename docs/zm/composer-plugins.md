# Composer plugins

A composer plugin is a button beside the paperclip that runs a workflow on this computer and puts
its output (text and files) into the thread's draft. Worm is the first one.

## Shape

- **Web half** (`apps/web/src/zm/composerPlugins/`): a `ComposerPlugin` (`types.ts`) is an id and
  a `Control` component. `ZmComposerPlugins` renders every registered control beside the paperclip
  and gives each a `deliver({ text, files })` that goes through the composer's own attachment path,
  so remote environments, size limits and the 100-file cap behave as for a dropped file.
- **Desktop half** (`apps/desktop/src/zm/plugins/`): a `DesktopPlugin` (`host.ts`) has the same id,
  a `status()` saying whether it can run here, and `start(options)` returning a run whose `result`
  settles with `{ text, files, skipped, folder }`. The renderer reaches it through
  `window.z3Plugins` (`channels.ts`).
- **Adding one:** a `DesktopPlugin` in `host.ts`'s `PLUGINS`, a `ComposerPlugin` in
  `ZmComposerPlugins.tsx`, no new seam.

## Decisions

- **Output edits the draft; it never sends.** As with voice input, the user reads and sends.
- **A run belongs to the composer target it started in.** Run state is keyed by the draft target,
  so switching threads mid-recording delivers into the original thread when its composer shows.
- **The renderer can read only files a run listed.** `read` refuses any other path, and the host
  forgets a run once its files are read.
- **Desktop only.** Plugins need local tools and devices. Web and mobile have no `z3Plugins`, so the
  buttons don't render. The thread itself can be remote: files upload like any attachment.

## Worm

- **Worm** asks the Worm app itself: `cap-cli walk start --mode worm --topic <topic> [--url <url>]`
  (Worm.app's bundled CLI) sends Worm a `start_walk` deep link, and Worm records exactly as from its
  own recorder: a fresh Chrome window with clicks, console, failed requests and the microphone, then
  its native snapshot and processing (`native-walk.mjs`). `cap-cli walk status <id> --follow`
  reports each step (starting, recording, stopping, processing, ready or failed) and the folder;
  Stop runs `cap-cli walk stop <id>`.
- **Diatribe** is the same with `--mode diatribe`: Worm records the screen and microphone, no
  browser, and turns it into notes and action items. Mezze records no audio for it.
- The button hides when Worm.app is missing, or says to update Worm when its CLI has no `walk`
  command. The retired ux-walk CLI is not used.
- While a worm or diatribe records, Mezze can suggest work from what you say, as Decisions above the
  composer that start it on a click ([live-lanes.md](live-lanes.md)).
- Attached: `index.md`, each chapter's short timeline and brief, and as chosen the transcript, up to
  12 screenshots, and the video when under the attachment limit. Everything stays in the walk
  folder, whose path the text names.

## Walk

- No button. **Send to this thread** in the browser's walk panel queues the walk for that thread's
  composer (`walk/walkSends.ts`, keyed by draft target like a Worm run), and the composer runs the
  desktop `walk` plugin with its own attachment limit. The plugin reads only folders this app's
  walks made and picks files as Worm does (no video).
