# provider-zm

zm structured sessions (`zm run --pipe`, SPEC 8 in zm-core) run as ordinary T3 threads.
The adapter is `packages/provider-zm`; it talks to the zm daemon on its Unix socket through
`@t3tools/zm-client/sessions`, never through ssh.

## Decisions

- **One zm session per T3 provider session.** `ensureThread` starts it (`POST /v0/sessions
  {mode: pipe, approvals, allowed_tools?}` from the instance's settings); closing the T3 session stops it. The thread's native id is
  the agent's own conversation id (`runtime_id`), so the next T3 session resumes the same Claude
  or Codex conversation in a new zm session (`resume`).
- **Sessions T3 did not start (zm-eakh.4.2).** Agents > a pipe session > **Open as thread**
  imports a thread whose native ref is `session:<address>`. provider-zm follows that session
  instead of creating one and never stops it. The thread's first message only marks where it
  starts following. Each zm turn after that, history first, arrives as its own run: an
  `adapter_buffered` continuation led by zm's recorded prompt, the way Claude's background wakes
  arrive. The conversation head (`<address>/<turn>`) keeps a reopened thread from showing a turn
  twice. zm tasks run in terminals, not pipe sessions, so they attach as terminals.
- **Model slugs name the agent.** `claude`, `claude:haiku`, `codex`: the part before the colon
  picks zm's agent and is fixed for a session; the rest is passed as the model and can change
  per turn. Changing the agent plans `create_with_handoff`.
- **Supervised, or unattended by choice.** zm enforces approvals in the runtime. An instance asks
  by default; its Approvals setting `never` declines whatever the agent's own settings would ask
  about, for scheduled runs nobody watches. Its Tools setting is the one way to allow more: the
  listed tools run without asking (zm's tool grant; Codex reads a grant that writes as its
  workspace-write sandbox), so an unattended run can act. T3 offers no full-access mode.
- **Capabilities come from zm.** Each session's flags narrow to the capabilities its zm adapter
  declared. Rollback, fork and compaction are off until zm-eakh.3.5. Subagents render as tool
  rows. T3's MCP tools are not injected: zm's `start` has no MCP field yet.
- **Other machines (zm-eakh.3.1, zm-eakh.5.4).** Every route takes the session address
  (`<machine>/<id>`), and the local daemon relays another machine's session through the team
  project's authority. An instance's Machine setting makes zm start each session on that machine
  of the cwd's team project (`machine` and a retry-safe `client_request_id` from the T3 session at
  create); the session runs in the project's checkout there. Automations reach it with
  `target: zm:<machine>`.

## Replays

`apps/server/src/zm/ZmReplayFixtures.integration.test.ts` runs recorded transcripts through the
real orchestrator: simple, multi_turn, message_steering, turn_interrupt, an accepted and a
declined approval, a question answered in free text (`zm_question`), an approval accepted for the
session (`zm_accept_session`), and a session T3 did not start (`attach_session`). zm offers a
question's choices as accept and decline today, so T3 shows those rather than the agent's options. To re-record, build zm from zm-core main and run a throwaway daemon
whose Claude runs with hooks off, so hook output stays out of the transcript:

```sh
mkdir -p /tmp/zmt && cat > /tmp/zmt/config.json <<'JSON'
{"machine": "zmt", "agents": {"claude": ["claude", "--settings", "{\"disableAllHooks\":true}"]}}
JSON
ZM_HOME=/tmp/zmt zm daemon &
vp run --filter @t3tools/server record:zm-replay -- --scenario simple --zm-home /tmp/zmt
```

Keep `ZM_HOME` short: the socket path must fit macOS's 104-byte limit.
