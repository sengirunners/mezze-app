# Live lanes

While a worm or diatribe records, Z3 listens for work the person asks for and makes each piece a
zm ask on the thread's work item: the Decisions framework of [questions.md](questions.md), not a
second card system. The asks show above the composer, in Decisions and on the
phone. **Start** files the item in the thread's zm project and hands it to the farm; nothing is
filed or started without that answer.

## Listening

- **Diatribe: the recording's own microphone.** The listener reads the diatribe's `MediaStream`
  (`startNarration`) and never stops its tracks.
- **Worm: a second stream of the same microphone.** Worm records the microphone in its own
  process and transcribes it only after the stop (its walk status carries state, chapters and
  marks, no words), so its words come too late to act on while talking. The renderer opens its own
  stream for the run's length instead; the operating system shares the device, and Z3 already has
  the permission diatribes use. Getting live words from Worm would mean streaming transcription
  in another repo for the same result.
- **Voice consent decides where audio goes.** Words are transcribed live on the environment chosen
  in Settings → Voice, under the same consent grant dictation checks before every chunk. Without a
  voice destination there are no suggestions, and the Worm popover says how to turn them on.
- **Rolling streams.** A speech stream and the PCM worklet each stop at five minutes of audio, so
  the listener opens a fresh pair every four minutes and finishes the old one in the background.

## Cost and flooding

- A batch is the committed words since the last batch. A pause of about two seconds sends it once
  it has a dozen words; **Suggest now** and stopping send whatever is there. One suggestion call is
  out per composer at a time, and words heard meanwhile join the next. That is one model call per
  pause with something in it, never one per phrase.
- The suggester is one `claude -p` call with no tools (`apps/server/src/zm/claudeOneShot.ts`, shared
  with the question reviewers), Haiku by default. `Z3_LANE_MODEL` names another model; `off` turns
  suggesting off. It runs on the person's Claude login, or through the API key pool when that
  group's "Use for Z3's one-shot calls" switch is on ([key-groups.md](key-groups.md)). The thread's agent is not used: a turn per batch would pay for the thread's whole
  context each time and interrupt the work it is doing.
- It returns at most three per batch, and none is the usual answer. It never repeats a title
  suggested in this recording or still open on the thread, and each ask's topic is a hash of the
  thread and the title, so zm itself keeps a repeat to one open ask.
- Asks are priority 2, below provider questions. Undecided ones stay open when the recording
  ends; only the person clears them.

## Cards

- zm refuses card text with paths, file names, ids, numbers or links, and caps a card at 80
  characters of title and about 170 words. The card says the suggestion plainly (`plainWords`);
  the filed item keeps the exact words and what was said.
- Choice A is Start, B is Not now. A from anywhere starts it: the rail, Decisions or the phone.
  Any other answer, or a withdrawal, drops it.

## Above the composer

`ZmQuestionRail` shows the thread's lane asks first, then the agent's own asks. While recording,
its header says it is listening and offers **Suggest now**. Each suggestion has:

- **Start**: answers A as the person (`zm.laneStart`), then files it at once so the row can say
  where it went. zm's owner check applies; a refusal shows on the row.
- **Edit**: changes the title and scope before starting. The edited text is what gets filed, and the
  answer's note records it (`Started as: …`).
- **X**: withdraws the ask. **Clear all** withdraws every open suggestion on the thread.

## Filing

The server keeps each lane ask's thread, folder and words in `<home>/zm/lane-asks.json`
([laneAsks.ts](../../packages/zm-client/src/laneAsks.ts)). The 30-second ask look, and every answer
given in Z3, files asks answered Start elsewhere, adding the answer's note to the description. Filing
runs `bd create <title> --description -` in the thread's worktree (else its project root), so zm's
bd door files it in that folder's project, then `hub dispatch <id>`. Filing stands when `hub` is
missing ("No farm on this machine") or refuses. An item is marked before `bd create`; one found
marked after a crash is dropped rather than filed twice. A failed `bd create` is retried on the
next two looks. `zm task_start` is not used: it is an MCP tool for an agent starting its own child,
with no CLI and no parent session here.

## Not yet

The browser walk, a new thread's draft (no server
thread to link the asks to), and web and mobile, where worms and diatribes do not run.
