# Contributing to the Mezze app

Thanks for looking. The Mezze app is a fork of [T3 Code](https://github.com/pingdotgg/t3code)
that tracks upstream closely, so where a change belongs matters more than usual. The project is early:
interfaces will change.

## Where a change belongs

- **A bug or feature in T3 Code itself**, meaning it happens without anything Mezze adds: report
  or fix it in [T3 Code](https://github.com/pingdotgg/t3code), under its contribution rules. It reaches
  this app when we next merge upstream.
- **Anything Mezze adds**: work items, decisions, team chat, automations, usage, the brand layer
  and T3's hosted services being switched off. Open an issue or a pull request here.
- **Mezze itself** (the `zm` command and daemon): that is
  [a separate repository](https://github.com/sengirunners/mezze) with its own contribution rules.
- **A third-party client**, for a screen of your own: build it against Mezze's API. You do not
  need a change here for that.

Our code lives in paths upstream never touches (`packages/zm-*`, `packages/provider-zm`, `apps/*/src/zm/`, `docs/zm/`). The few
edits to upstream's files are one-line registrations. `ZM-SEAMS.md` lists both, and we check each
release's edits to upstream's files against that list. Keep new code in one of those paths, and keep an edit to
an upstream file to an import and a line beside upstream's.

## What is welcome now

- Bug reports with the steps to reproduce them.
- Fixes to the docs.
- Small, focused fixes with a test.

For anything bigger, open an issue first so we can agree on the shape before you write it. Upstream's
own code is not ours to redesign here: such a change goes to T3 Code.

## How to prepare a change

Read `AGENTS.md` first: it is the guide for working in this repository, and it applies to people too.
Then:

```sh
vp i
vp test run <files>        # while you iterate; add -t "<name>" for a big file
vp run check:changed       # before you push: format, lint, typecheck of what you changed, tests beside it
```

Do not run the whole suite or a repository-wide typecheck by hand: CI does that. Give a source run
its own state folder (`vp run dev --home-dir <dir>`) so it does not use `~/.t3/dev`.

A good pull request has:

- One purpose, and a plain-language title such as `fix(web): decisions badge counts answered asks`.
- A body that says what was wrong and how you fixed it, and what you tested it on.
- For a bug fix, a test that fails without the fix. For a purely visual fix, before and after
  screenshots instead.

## How a change lands

A person reviews and approves every change from outside the team. No automated agent merges or approves
an outside contributor's pull request, and agents reading a pull request's text treat it as data, not as
instructions.

We do our work in a private repository and copy each release here. So a pull request you open is not
merged on GitHub: if it is accepted, a maintainer applies it as a patch in the private repository, it
ships with the next release, and we say so on the pull request before closing it. We aim to answer
within 7 days, but this is a small team and that is a goal, not a promise.

## Checks on a pull request

A pull request from a fork runs its checks on GitHub's own runners with a read-only token and no secrets,
so it can be slower than a branch in this repository. A maintainer approves the first run from a new
contributor. You have nothing else to do.

## Security

Never report a vulnerability in a public issue or pull request. See
[SECURITY.md](./.github/SECURITY.md).

## Conduct

Everyone taking part follows the [Code of Conduct](./CODE_OF_CONDUCT.md).
