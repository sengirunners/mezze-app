# Mezze app

The Mezze app is a desktop, web and phone app for running coding agents. It is a fork of
[T3 Code](https://github.com/pingdotgg/t3code) and is not affiliated with or endorsed by T3 Tools Inc.
Upstream's MIT licence and copyright line are kept; see [NOTICE](./NOTICE) for what is ours and what
is upstream's.

It is one client of [Mezze](https://github.com/sengirunners/mezze), the agent and team layer on
[Potluck](https://potluck.sh). Mezze's command is `zm`: it keeps a machine's
agent sessions, work items, mail and decisions behind a local daemon. This app shows them and lets you
answer. It is not the only possible client; anything that speaks Mezze's protocol can be one.

**This is a source release.** [Build the app](#run-it-from-source) or read the
[user guide](./docs/user/README.md). The repository does not distribute signed installers
or app-store builds. Interfaces and settings may change between releases.

## What it does

- **Coding agents.** Run Claude Code, Codex, Cursor, OpenCode and other coding-agent CLIs
  from one interface, in the web, desktop and phone clients.
- **With `zm` installed, it adds Mezze's side of the work:** work items, decisions (the asks
  agents raise for a person), team chat, automations and usage, all read from the `zm` daemon on the
  same machine.
- **With no `zm` installed, it still starts and works** as a plain coding-agent app. The Mezze
  screens have nothing to show, and the app's background checks for asks and push notifications stay
  quiet instead of logging an error each time.

## Send work to a cloud computer

You can send work to Claude cloud or Codex cloud if your account has access.
Check your provider’s terms and usage limits before sending a task.

1. **Do the one-time setup.** For Claude, connect GitHub to your Claude account (claude.ai/connect-github)
   and let Claude Code trust the project's folder by running `claude` there once. For Codex, make a
   Codex cloud environment for the repository at chatgpt.com/codex.
2. **Add an environment** under Automations > Cloud environments, picking it by name or typing its id.
3. **Send the task.** Pick the environment under Run on in a new thread, or write `target: cloud:<name>`
   in an automation file. A status line follows the run: Claude shows its session link and its pull
   request; Codex shows Ready or Failed, the size of the change and a way to read the diff.

Claude's replies are read on claude.ai (the app shows the status line, not the conversation), and
Codex cloud takes no follow-up message from the app. [The guide](./docs/user/run-on-claude-cloud.md)
has the steps and what each refusal means.

## What is switched off from upstream

T3 Code connects to services T3 Tools hosts. This app does not use them:

- T3 Connect (T3's relay for reaching your machine) and the T3 account sign-in.
- The T3 Chat pages.
- T3's analytics and its update feed.

To reach the app from your phone or another computer, use your local network or
[Tailscale](https://tailscale.com). The brand layer in `packages/zm-brand` does this: `hosted.ts` hides T3 Connect, the account sign-in and
the Chat pages by dropping their configuration, and the desktop, server and build files there turn off
analytics and the update feed.

## Run it from source

You need git and [Vite+](https://viteplus.dev/guide/) (`vp`), which provides the Node.js version this
repository pins (`engines` in `package.json`). `zm` is optional.

```sh
curl -fsSL https://vite.plus | bash       # installs vp; once
git clone https://github.com/sengirunners/mezze-app
cd mezze-app
vp i
vp run dev:desktop --home-dir ~/mezze-dev
```

`vp run dev` starts the server and web client alone; open the pairing URL it prints in your browser (the
bare address does not sign a new browser in). Read the real ports from its `[dev-runner]` line. A first
start also builds a small native process monitor if Rust is installed; without Rust it starts with a
warning and no process telemetry. `--home-dir` keeps the app's state in a folder of your choosing;
without it, a plain clone keeps development state in `~/.t3/dev`.

To build the desktop app and run it as a packaged program instead of in dev mode:

```sh
vp run build:desktop
vp run start:desktop          # starts the Electron app from the build
vp run dist:desktop:dmg       # an unsigned macOS disk image in release/ (dist:desktop:linux, dist:desktop:win exist too)
```

macOS and Linux are the platforms we run. The Windows targets come from upstream and we do not test
them. Build the phone app with Expo using the [mobile README](./apps/mobile/README.md).
You can also [open Decisions in your phone browser](./docs/zm/mobile.md#without-the-app-decisions-as-a-web-page).
An unsigned build may need your operating system's "open anyway" step, and macOS passkeys in the
browser panel need a signed build.

## Point it at a Mezze daemon

The server runs `zm` and talks to its socket on the machine it runs on, so install and start Mezze
on that machine first (its README says how). Then:

- The app finds `zm` on the server's `PATH`. Set `ZM_BIN` to a full path to use another.
- It finds the socket in `$ZM_HOME/zm.sock`, else `~/.zm/zm.sock`. Set `ZM_HOME` the way you do for `zm`.
- Work items are read and written with Beads' `bd` commands. If you have only Mezze's `bd-zm`
  (it is named so that it never replaces a Beads `bd`), set `BD_BIN=bd-zm` in the environment the
  server starts in.
- The app asks as you, not as an agent: variables that make `zm` act as an agent session are cleared
  for the commands it runs.
- The app does not manage the daemon. A `zm` command it runs starts the daemon when it needs one, as `zm`
  does for you at a terminal (`ZM_NO_AUTOSTART=1` turns that off; Mezze's README has the details).
  The app's own socket calls, such as the ones that run an agent session as a thread, report that no
  daemon answers on the socket. Run `zm doctor` to check the machine; it never starts the daemon.

## Updates

For a published version, choose a tag on the [releases page](https://github.com/sengirunners/mezze-app/releases).
In a clean checkout, run `git fetch --tags origin`, then `git switch --detach <tag>` with that
tag. Run `vp i` and repeat the [build steps](#run-it-from-source). Keep your data directory.

A packaged macOS build has an optional updater that
clones a repository you name as `repository` in `config.json` in its `updater` folder (the app never
writes that file, and no repository is set by default), builds the newest commit on that repository's
`main` branch and swaps it in when you confirm, rolling back a build that does not start. This follows the branch and may include changes made after the latest tag.

## Where state lives

The desktop app uses `~/.mezze` by default. It uses the `mezze` URL scheme and
the `run.sengi.mezze` bundle ID. A development run keeps its state where
`--home-dir` says, as above.

## Contributing and security

See [CONTRIBUTING.md](./CONTRIBUTING.md) for where a change belongs and how it lands, and
[SECURITY.md](./.github/SECURITY.md) to report a vulnerability. Everyone taking part follows the
[Code of Conduct](./CODE_OF_CONDUCT.md).

## License

MIT, as upstream's: [LICENSE](./LICENSE) carries upstream's text and copyright line. [NOTICE](./NOTICE)
says which parts are ours.
