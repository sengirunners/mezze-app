# Usage by person, job and account

Bead zm-eakh.16.11. The Usage page's "Who and what" section (`apps/web/src/zm/ZmUsageBreakdown.tsx`)
groups tokens by person, job kind, job, machine or Claude account. The server answers
`zm.usageBreakdown` (`apps/server/src/zm/usage/`) with one row per (person, job, machine,
account, provider) for the window: never per message or per session.

## Where each figure comes from

- **Sessions**: `zm ls --all --json`, every machine zm reaches. A session zm never saw (a
  Claude run without zm's hooks) is only in upstream's totals.
- **Tokens**: a session whose transcript is on this machine is read by its runtime id
  (`~/.claude/projects/*/<id>.jsonl` and its `subagents/`, Codex `sessions/YYYY/MM/DD/rollout-*-<id>.jsonl`)
  through upstream's parsers, so records count on their own day. Any other session counts
  zm's recorded whole-session `tokens` when it was alive in the window; without one it is
  counted in `sessionsWithoutTokens`. Short zm ids repeat across machines, so sessions key by
  `machine/id`.
- **Person**: zm's recorded `for` (who dispatched a farm task), else a standing task's `owner`,
  else the session's `who`. Names `zm people` lists for one person count as that person; set
  `T3CODE_ZM_PERSON_ALIASES` (`alias=name,alias=name`) for account names its directory lacks. A farm box's `who` is the box, so without `for` the
  person is "Farm (owner not recorded)".
- **Job kind**: zm's recorded `job_kind`, else a standing-task run, else a `farm <bead> task <n>`
  title, else interactive. Timer jobs need `job_kind: timer`.
- **Standing-task runs**: `zm_automation_runs` (zm-eakh.16.2) thread → provider thread →
  native session id. A task that sends into an existing thread makes that whole session its run.
- **Account**: zm's `account`, recorded at spawn. Before that, the account cswap had switched to
  when the session started, from `~/.claude-swap-backup/claude-swap.log`; this machine only.

## Limit shares

cswap's real 5h and 7d use per account sits on the account rows. Other rows show their share of
each account's limit estimated from token share: the row's tokens on that account in the last
5h or 7d over all tokens zm attributes to the account, times cswap's %. The UI says so.

## Where Claude cost goes

Bead zm-eakh.16.61.3. In the cost view, the Usage page shows Claude cost by request context, by
main agent or subagent, and cache-write cost by the gap before the write, plus the ten costliest
Claude sessions linked to their threads (`apps/web/src/zm/ZmUsageCostShape.tsx`). Unlike the
section above, it rides upstream's usage scan, so every environment's figures merge the same way
as the page's totals.

- **Context** is a request's uncached input plus cache reads plus cache writes, banded at
  `USAGE_CONTEXT_BAND_EDGES`. It needs no stored field, so it covers saved history too.
- **Agent**: Claude Code writes subagent lines with `isSidechain: true`, their own `agentId` and
  the parent's session id. A subagent's cost counts toward its parent's session.
- **Cache-write cause** is the gap since the same agent's previous request in that transcript:
  none (its first request), up to 5 minutes, up to 1 hour, or longer. An advisor call keeps its
  own clock (another model, another cache), and later content blocks of one message do not move it. Past a cache lifetime the
  write is a rebuild of an expired prefix rather than new context. The write cost counted is what
  was paid, so 1-hour caches that survived the gap show small writes.
- Records saved before scan cache v18 have no agent or cause; transcripts still on disk re-parse
  once, deleted ones read as unknown, and so does a server from before this.
- Each server sends the ten costliest sessions of each transcript directory, since the client drops
  directories another server owns; the page shows the ten costliest of what it keeps.
- A top session links when a connected environment has a thread whose current provider thread is
  that Claude session. Sessions Mezze did not start (a terminal, a farm lane) and sessions a `/clear`
  replaced show their id only.
