# FAQ

## Is the Mezze app a harness?

No. A harness is what turns an LLM into an agent: it gives the model tools, a way to call them, runs them, and hands the results back. Claude Code is an interface (the terminal UI, the Code tab in the desktop app) plus a harness underneath (the Anthropic Agent SDK). Codex is the same split: the app plus the Codex App Server. The Mezze app uses those harnesses. It is not one, and it does not work without one.

Bring your own: Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, or fx. [Provider setup](./install.md#providers)

## Why use the Mezze app instead of Claude Code or the Codex app?

It puts the agents you already use behind one interface, and it is one client of [Mezze](https://github.com/sengirunners/mezze). What you get:

- Bring your own subscription: Claude, Codex, and whatever else you already have installed.
- Remote: your agents run on one machine and you drive them from another over a local network, Tailscale or SSH. [Remote access](./remote-access.md)
- A phone app, built from source for now.
- With `zm` installed, work items, decisions, team chat and automations from Mezze.
- Open source (MIT). If we go the wrong direction, fork it.

[Install](./install.md)

## Can I use the Mezze app with my Claude Code subscription?

Yes.

## How much does the Mezze app cost?

Nothing. It is free and open source (MIT), and you bring your own subscription. You still pay your provider like you already do.

## Can I connect more than 3 machines?

The 3, 10 and 100 machine limits you may read about belong to T3 Connect and T3 Chat, T3 Tools' hosted services, which are off in this build. Machines you reach over a local network, Tailscale or SSH are not counted by them. [Remote access](./remote-access.md)

## Why is my Claude 5-hour limit draining so fast?

It shouldn't. The Mezze app drives Claude through Anthropic's Agent SDK, and Anthropic's 5h meter used to charge Agent SDK usage about 1.7x more than using Claude Code directly. Weekly limits were never affected. Upstream fixed it in v0.1.7, and this app includes that change: Claude in the Mezze app drains your 5h limit at the same rate as Claude Code. Still seeing it? [Update the Mezze app](./updating.md) on the machine that runs your agents.

## How do I use the Mezze app remotely?

Your agents run wherever the Mezze app runs: your desktop, a server, a VPS. Run `t3 up --lan` on that machine, then pair another device over your local network, or use Tailscale or SSH. T3 Connect, T3 Tools' relay, and its hosted web app are off in this build. [Remote access](./remote-access.md)

## How do I use the Mezze app on my phone?

There is no App Store or Google Play listing yet. Build the phone app from `apps/mobile` (see [Install](./install.md#mobile-app)), then pair it with your computer using a pairing link. The phone is a remote. Your computer does the work and needs to stay on. [Remote access](./remote-access.md)

## Is T3 Connect available?

No. T3 Connect, the T3 account and T3 Chat are services T3 Tools hosts, and the Mezze app does not use them. Their pages say so where they apply. [T3 Connect](./t3-connect-troubleshooting.md)

## Will I get banned for using my subscription?

The app runs each provider's own CLI or official bindings under your own login: Claude Code through Anthropic's Agent SDK, Codex through the Codex App Server, and the others through their official ACP bindings. We cannot speak for a provider's terms of service; read theirs before you rely on a subscription.

## Can I add a bunch of accounts for one provider?

The app is not built to manage a pile of accounts, and an auto-switcher could put your accounts at risk under a provider's terms.

A separate work account is fine. Setup for two: [Codex](./providers-codex.md#use-multiple-accounts) · [Claude](./providers-claude.md#separate-accounts-or-configurations). For a bigger pool, manage them outside the Mezze app with a self-hosted proxy like [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI). After you set up a hub, the Mezze app can show its pooled limits under Usage. [Connect a hub](./usage.md#connect-a-cliproxyapi-hub)

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in Settings and give it its own keys and endpoint. Claude has a full OpenRouter recipe. Your subscription setup stays untouched. [OpenRouter](./providers-claude.md#openrouter) · [Provider instances](./install.md#providers)

## Does the Mezze app support local models?

It has no provider of its own for local models. It drives the providers listed under [Provider setup](./install.md#providers).

## Does my code leave my machine?

Your code and prompts go from your machine to your provider (Anthropic, OpenAI, etc.). Nothing goes to T3 Tools: its hosted services are off, and this build sends no product usage events by default. [Telemetry](./telemetry.md)

## Worktrees are eating my disk. How do I clean them up?

Open **Settings → Worktrees → Cleanup** and turn on automatic worktree cleanup. You can also run it now from there. Worktrees add up fast. [Storage cleanup](./project-settings.md#storage-cleanup)

## Is there voice input?

Yes. On iPhone and Android, dictation uses on-device speech by default, with the option to use a paired environment. On macOS 26 or later, desktop users can choose Apple Speech directly under **On this Mac** or choose an environment. Web and other desktop users can enable dictation by choosing an environment. The transcript goes into your draft for review. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

macOS and Linux are the platforms we run. There are no builds to download yet, so you build the app from source; the Windows targets come from upstream and are not tested. Windows users can also run agents inside WSL. [Install](./install.md)

## Why is my provider not showing up?

Almost always, the CLI is not installed or not on the `PATH` of the machine that runs the server. (Not your phone. The computer.) Log in on that machine first, like `codex login` or `claude auth login`. Still missing? Point **Binary path** at it in provider settings. Version managers often cause this. [Provider setup](./install.md#providers)
