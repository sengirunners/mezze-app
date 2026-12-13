# Fake zm on the phone

The phone's zm screens drawn from the same fixed fake data as the web harness
(`apps/web/src/zm/harness`, scenarios in `packages/zm-client/src/fixtures`), with no zm daemon.

Start Metro for a dev build with the scenario named:

```sh
cd apps/mobile
EXPO_PUBLIC_ZM_FIXTURE=three-cards expo start
# another of the scenario's machines:
EXPO_PUBLIC_ZM_FIXTURE=stale-copy EXPO_PUBLIC_ZM_FIXTURE_MACHINE=studio-box expo start
```

Install the dev client first (`vp run mobile:install ios`, see the `test-t3-mobile` skill). Every
zm RPC then answers from that scenario. Release builds never include the fixtures: the switch and
the import sit behind `__DEV__`.

## Take screenshots

```sh
# 1. Open an iPhone simulator on this Mac through T3 Code's device_open (Simlock leases it); it
#    returns the agent-device command and its target args. Metro and the stack listen on
#    localhost, so a phone on another host cannot reach them.
# 2. One command does the rest, with that command after --:
vp run --filter @t3tools/zm-fork shots:native -- <agent-device command> <target args...>
# or a subset, somewhere else:
node packages/zm-fork/src/zm-native-shots.ts --scenario three-cards,issues --screen today-decisions \
  --out /tmp/shots -- <agent-device command> <target args...>
# 3. device_close the phone when you are done.
```

It starts the dev stack on a throwaway home under `.t3/zm-native-shots/run`, installs the dev
client (`vp run mobile:install ios`; the first build for a native fingerprint takes minutes, a
cached one seconds), pairs the app with the stack, then for each scenario starts Metro with
`EXPO_PUBLIC_ZM_FIXTURE=<scenario>`, reloads the app and walks the screens. It writes
`<out>/<scenario>/<screen>.png` (default out: `.t3/zm-native-shots/out`; 3x pixels, status bar
normalised) and stops Metro and the stack when it finishes or is interrupted (Ctrl-C, SIGTERM, SIGHUP). A screen that would
not open still gets a `-failed` shot and makes the run exit 1. A full run is about a minute per
scenario.

Screens (`SCREENS` in `packages/zm-fork/src/zm-native-shots.ts`; add one as a name and the taps
that open it): `today-issues` (Home's Work part), `today-decisions` (Needs you, one shot a page
down the list, so every card state shows), `today-chat`, and `automations` (only for the
automations scenarios). People are the Chat part; the phone has no page for People & machines.

Limits:

- Times on the phone follow the real clock, not the fixture's, so "just now" drifts as real time
  passes `FIXTURE_NOW`.
- The Automations page lists upstream scheduled tasks joined with zm's summaries, and the throwaway
  server has no scheduled tasks, so it shows "No automations yet" until the stack seeds some.
- One run at a time per worktree: a run starts by clearing `.t3/zm-native-shots/run`.
- Pairing happens once per run. Use a fresh device lease: an older pairing stays in the app as a
  disconnected environment.
