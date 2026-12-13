# Long chats are shortened at 300,000 tokens

Every message in a chat sends the whole conversation to the model again. A Claude chat that keeps
growing gets slower and costs more each time, mostly to re-read what it already read. The Mezze app asks
Claude to compact a chat (summarize the older part and keep going) once its context nears 300,000
tokens. This covers your own threads, threads an agent delegates, and automation runs. The chat
keeps going after compaction; the summary replaces the older messages.

The thread's context meter shows where the next compaction happens.

## See what a chat costs

The chat header shows the chat's context now and the tokens it used in the last 7 days; hover it
for the full numbers. In the thread list, a chat whose context is over the budget shows its size in
the warning color, and hovering any chat used this week shows both numbers. A chat past the point
where it compacts shortens on its next message. Over the budget means each new message re-reads all
of that context, so it is worth compacting, or starting a fresh chat, before you go on.

## Change it

In **Settings > Providers**, open a Claude provider and set **Auto-compact after**:

- **Empty**: the Mezze app's 300,000 tokens.
- **A number** from `100000` to `1000000`: compact near that many tokens.
- **`off`**: leave it to Claude, which on 1M-context models compacts at about 967,000 tokens.

The **Compaction budget** section under it says which window is in force. A change applies to
chats that start after it; a chat that is already running keeps its window.

Your own choice wins over the Mezze app's 300,000: `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in the environment the Mezze app or
the provider runs with, `autoCompactWindow` or `/autocompact` in your Claude settings (including a
project's `.claude` settings), or `--autocompact` in the provider's launch arguments. A number you
type into **Auto-compact after** wins over all of those. A `/autocompact` you run inside a chat
that is already on the Mezze app's budget takes effect when that chat next starts Claude, for example after
the app restarts.

Other providers have no size the Mezze app can set; their settings say why.

## Agent threads hand off at milestones

A thread an agent started, such as a coordinator, does better than compacting: once its context
passes 200,000 tokens, the next time it finishes a milestone (a work item closed or a pull request
merged) it writes its state to its work item and continues in a new thread. The new thread appears
as a fork of the old one and starts from that state, so it does not re-read the old conversation;
the old thread settles. Threads you start yourself are never handed off.
