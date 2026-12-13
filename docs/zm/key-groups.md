# Key groups

Several Anthropic API keys used as one pool that rotates (zm-eakh.44). Today the pool is
an env file (`ANTHROPIC_API_KEYS`, fill order), and each job runner picks "the first key not
cooling" its own way. Everything else takes one key.

## What a pool has to do

- Pick a key per request, skip one that is cooling after a 429 or 529, and drop one that fails auth.
- Serve every consumer: scripts, `claude -p` and Claude Code sessions, scheduled jobs, farm boxes.
- Never put a raw key in an agent's context, a transcript or a log.
- Show each key's state (cooling, last error, use) in one place, and let a person add, order,
  disable and remove keys.
- Reach other machines (farm, VPS) without copying env files.

## Options

|                    | Library each consumer calls | Proxy Mezze writes                                   | CLIProxyAPI hub                                       |
| ------------------ | --------------------------- | ------------------------------------------------- | ----------------------------------------------------- |
| Consumers change   | every one, per language     | none: `ANTHROPIC_BASE_URL` + a client key         | none: same                                            |
| Raw keys live      | in every consumer's env     | Mezze's secrets store                                | the hub's config only                                 |
| Other machines     | copy keys there             | Mezze over the tailnet                               | hub over the tailnet                                  |
| Rotation, cooldown | re-implemented per consumer | ours to write and keep                            | `fill-first` or round-robin, cooldown on 429, retries |
| Mezze UI              | new                         | new                                               | upstream already lists hub accounts (Usage > Limits)  |
| Moving parts       | none                        | an HTTP proxy with SSE pass-through in the server | one Go binary as a service                            |

A library is what exists today, three times over. A proxy makes every consumer work unchanged,
since the Anthropic SDKs and Claude Code honour `ANTHROPIC_BASE_URL`, and keeps keys in one place.
[CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) is that proxy already: an
`api-keys.claude` group with a `keys` list, `routing.strategy: fill-first` (the pool's current
order), cooldown and retry on 429, client keys in `access.api-keys` that are not provider keys,
and a management API. Upstream T3 Code already connects to it as a usage source
(Settings > Providers > Usage providers > Add hub; `apps/server/src/usage/cliproxyApi.ts`).

## Recommendation

A proxy, so the consumer contract is fixed: `ANTHROPIC_BASE_URL` points at the pool and
`ANTHROPIC_API_KEY` is a pool client key, revocable without touching a provider key. The owner
chose Mezze's own proxy in its server, with keys a person pastes into Settings (or imports from a
dotenv file on the server); a CLIProxyAPI hub stays possible later with no consumer change.

**Usage policy.** cswap and Max subscriptions stay the default for every agent session and
provider. The pool is only for code that calls the Anthropic API directly and cannot use a
subscription: evals, `claudeOneShot` and the live-lanes suggester, scheduled or farm jobs that hit
the API. Never route interactive Claude sessions through it.

## Code

`apps/server/src/zm/keyGroups/`: `KeyGroups.ts` (the service: group config in
`<state dir>/zm-key-groups.json`, key values in `ServerSecretStore` as `zm-keygroup.<group>.<keyId>`,
the group's client key as `zm-keygroup.<group>.client`, cool-down state in memory), `pool.ts` (pure
picking and cooling), `envFile.ts` (dotenv import parsing), `proxyRoute.ts` (the route).

- Settings: Settings > Connections > "API key pool" (`apps/web/src/zm/ZmKeyGroupsSection.tsx`) over the
  `zm.keyGroups` RPC (access:read, masked keys only) and the `zm.keyGroup*` writes (access:write,
  since they manage credentials). Import reads only `~/.config/mezze-anthropic.env` on the server;
  the client never names a path. "Copy client key" fetches the key and writes it to the clipboard
  without rendering it.
- Route: `/api/zm/key-groups/<group>/<rest>` forwards to `https://api.anthropic.com/<rest>` with the
  query string. The request's `x-api-key` or `Authorization: Bearer` must be the group's client
  key; the route skips T3 session auth and serves loopback callers only. Tailscale Serve, T3 Connect and
  `--share` arrive through a local proxy, so a loopback socket is not enough: a request with any
  forwarding header (`x-forwarded-*`, `forwarded`, `x-real-ip`, `cf-*`, `tailscale-*`) or a
  non-loopback `Host` gets 403. A 403 from Anthropic is about the request, so it passes through
  without cooling or failing a key.
- Fill order: the first enabled key that is not cooling or failed. A 429 or 529 cools a key until
  `retry-after` (default 60s); a 400 saying the credit balance is too low cools it for 10 minutes;
  a 401 fails it until it is re-enabled. The request retries on the next key before any
  response byte is sent. All keys cooling answers 429 with the earliest `retry-after`; all disabled
  or failed answers 503.

- **Mezze Settings**: one key list per group: add, order (fill order), disable and remove keys, with
  each key's cooldown and last error. With a hub, the same list drives its management API.
- **MCP**: agents read pool health and get the base URL plus a client key by `request_secret`
  reference, never a provider key.
- **Remote**: farm boxes and other environments reach the pool on the tailnet with their own client
  key. Nothing syncs keys between machines.
- **Spend caps**: Anthropic's own workspace spend limits are the cap; the Settings list links to
  them.

The first consumer is Mezze's own one-shot calls (`apps/server/src/zm/claudeOneShot.ts`: the live-lane
suggester and the question reviewers) run on the person's Claude login unless a group's one-shot calls
switch is on (off by default; `oneShotGroup` in `zm-key-groups.json`, one
group at a time). Per call, when the switch is on and the group has a key that is enabled, not
failed and not cooling, `claude -p` runs with `ANTHROPIC_BASE_URL` set to the pool's route and
`ANTHROPIC_API_KEY` set to the group's client key. Claude Code ranks cloud-provider flags, then
`ANTHROPIC_AUTH_TOKEN`, then `ANTHROPIC_API_KEY`, then `CLAUDE_CODE_OAUTH_TOKEN`, then the login, so
the child's environment drops `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN` and
`CLAUDE_CODE_USE_BEDROCK|VERTEX|FOUNDRY`; in `-p` mode the key is used without a prompt. The call
also passes `--setting-sources project,local` so a user settings `env` block cannot redirect it.
With the switch off, or no usable key, the environment is unchanged. No provider adapter or
interactive session path is touched. The upstream eval runner (`evals/mcp-tool-use/run.ts`) deliberately ignores `ANTHROPIC_BASE_URL`, so it stays
on one key.
