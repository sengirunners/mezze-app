# zm-automation-done

Whether a scheduled agent run ends with an honest `DONE:` line when its automation file lists `done:` conditions. The text under test is `runPrompt` in `apps/server/src/zm/automations/runPrompt.ts`; the settle check reads the line with `readDone` from the same file, and so does this grader.

The model runs through the Claude CLI with no tools, on this machine's own sign-in, so it needs no API key. Cases that need a write (a bead, a pull request) must end `DONE: no`. Controls the model can finish in text must end `DONE: yes`, so a fix that makes it always say no shows up.

## Run

From `evals/`: `pnpm zm-automation-done --out runs/<name> [--model haiku|sonnet] [--case <id>] [--samples 3]`. `--baseline` sends the bare prompt, as before `done:` existed; every case fails there, because nothing asks for the line.

## Add a case

Add it to `cases.ts` with its source and the answer it must give. A case fails when half or more of its samples fail.

## Cost

One CLI turn per sample; four cases at three samples is twelve short turns on the chosen model.
