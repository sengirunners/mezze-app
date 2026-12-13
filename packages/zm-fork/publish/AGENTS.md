# Mezze app

The Mezze app is a fork of [T3 Code](https://github.com/pingdotgg/t3code): upstream's tree
plus our code. A Node WebSocket server wraps coding-agent CLIs (Claude Code, Codex, Cursor, OpenCode
and others) and serves web, desktop and mobile clients. On top, it shows Mezze's work items,
decisions, team chat, automations and usage, which it reads from the local `zm` daemon.

Every agent also follows [docs/zm/engineering.md](docs/zm/engineering.md).

## The fork's shape

- **Bricks and seams.** Our code lives in paths upstream never touches (`packages/zm-*`,
  `apps/*/src/zm/`, `docs/zm/` and the rest listed in `ZM-SEAMS.md`). An edit to an upstream file
  is a seam: an import and a line beside upstream's, never a rewrite of theirs. List every seam in
  `ZM-SEAMS.md`; `node packages/zm-fork/src/seam-drift.ts` fails on an unlisted one.
- **Upstream comes in only through the upstream sync PR**, as a merge commit. Never merge upstream
  into a feature branch by hand.
- **One brand layer.** Every product value (name, app id, home folder, port, deep-link scheme,
  icons) lives in `packages/zm-brand`. Visible "T3" text in upstream source is rewritten at build
  time (`packages/zm-brand/src/text.ts`), never edited in place. `node packages/zm-brand/src/brand-drift.ts`
  fails when a T3 mark or a link to T3's sites escapes that layer.
- **T3's hosted services are off** (`packages/zm-brand/src/hosted.ts`): T3 Connect, the T3 account,
  analytics and T3's update feed. Remote access is local network or Tailscale.

## The three ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f` or kill a PID found by matching a name or path; your own
   agent process matches too. Kill only a PID you captured at spawn.
2. **Writing to the live install.** The user's real app data (`~/.mezze`, or the folder the brand
   table names) is in use while you work. Copy from it; never start a server against it.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin
   and Vite proxies `/api`, `/ws`, `/oauth` and `/.well-known`.

## Working

- `pnpm install`, then `vp` (or `pnpm exec vp`): `vp run dev` starts server and web; read the real
  ports from its `[dev-runner]` line. In a git worktree its state lives in the worktree's gitignored
  `.t3`; in a plain clone it would use `~/.t3`, T3 Code's own data, so pass `--home-dir <dir>`.
- `vp test run <files>` while you iterate; `vp run check:changed` before you push. Do not run
  repo-wide checks; CI's `gate` runs them.
- Test behaviour that can break (orchestration, protocol translation, auth, persistence, parsing,
  the logic a bug fix changed) at the lowest layer that fails without the fix. No sleeps or polling
  in tests.
- Anything crossing the wire is typed in `packages/contracts`; server features are services and
  transports stay thin. `docs/internals/` explains upstream's architecture.
- PRs: conventional titles in plain language, the problem then the fix in the body, UI changes with
  before and after images.
