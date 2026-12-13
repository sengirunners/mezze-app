# Agent readiness

A repo is ready for an unattended agent when any host (a Claude or Codex cloud environment,
Codespaces, a Potluck VM, a farm box) can set it up the same way, routine commands don't stop the
run to ask, and nothing it needs sits behind access the agent lacks (bead zm-eakh.16.50).

## Setup entry

`bash packages/zm-fork/src/agent-setup.sh` installs vp when it is missing (with vp-managed Node unless
`VP_NODE_MANAGER=no`), links it onto a default PATH so the agent's later non-login shells find it, and
runs `vp i --frozen-lockfile -- --yes`. Rerunning it is cheap. Point a cloud environment's setup
script at it. The dev container keeps upstream's own `vp i`, which does the same install.

## Allowlist from one list

`packages/zm-fork/agents/allowed-commands.txt` lists routine command prefixes.
`node packages/zm-fork/src/sync-agent-allowlist.ts` renders them into `.claude/settings.json`
`permissions.allow`, keeping other keys and non-Bash rules; its test fails when the two drift. A
prefix allows every argument after it, so the list leaves out commands with flags that run
programs or write files (`rg --pre`, `git fetch --upload-pack`, `git diff --output`). Codex reads
execpolicy rules only from the user's home today, so it has no entry in `PLATFORM_ALLOWLISTS` yet.

## Readiness check

`t3 zm readiness [path]` (service: [`apps/server/src/zm/readiness/`](../../apps/server/src/zm/readiness/))
reports five checks, each with a fix, and exits 1 unless all pass. A GitHub read that fails is
`unknown`, never a verdict.

- **App access**: the agent platform's GitHub app on the repo's org, read with
  `gh api orgs/<org>/installations`. Only org admins can read that; GitHub shows an installation's
  repo list only to the app, so personal repos and "selected repositories" installs stay unknown.
- **Setup entry**: `.devcontainer/devcontainer.json`, `.devcontainer.json`, `scripts/agent-setup.sh`
  or `scripts/cloud-setup.sh` (the conventional paths for other repos).
- **Allowlist**: a non-empty `.claude/settings.json` `permissions.allow`.
- **Repo size**: Claude Code's 100 MB cap applies only when it uploads a local bundle (no remote, or
  no app access), so the check passes whenever the app can clone.
- **Private dependencies**: go.mod modules under the repo's own owner, npm and Cargo git
  dependencies, and git sources in root lockfiles, each looked up with `gh`.
