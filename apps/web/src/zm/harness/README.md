# Fake zm for screenshots

Z3's zm surfaces drawn from fixed fake data, with no zm daemon, no `~/.zm` and no network.

## Take screenshots

```sh
vp run --filter @t3tools/zm-fork shots
# or a subset, somewhere else:
node packages/zm-fork/src/zm-shots.ts --scenario every-state,busy --surface decisions-page --out /tmp/shots
```

It starts the dev stack on a throwaway home under `.t3/zm-shots/run`, seeds one project and one
replayed thread (the free replay agent, no model), and writes
`<out>/<scenario>/<surface>-<1440|390>.png` (default out: `.t3/zm-shots/out`). The page clock is
frozen at `FIXTURE_NOW`, in Los Angeles time. It stops the stack it started when it finishes or is
interrupted. A surface that would not open still gets a shot and makes the run exit 1.

## Look at a scenario by hand

In `vp run dev`, open any page with `?zmFixture=<scenario>`. Every zm RPC in that tab then answers
from the scenario until `?zmFixture=off`. `?zmFixtureMachine=<machine>` serves another of the
scenario's machines. Dev only: a production build carries no fixture data and the switch is
always off.

## In a browser test

Import a scenario from `@t3tools/zm-client/fixtures` and hand its answers to the component under
test. The `?zmFixture` switch is read when `zm/state.ts` loads, so it is for whole pages.

## Add a scenario

Write `packages/zm-client/src/fixtures/scenarios/<name>.ts` and export it from
`scenarios/index.ts` (one line). Start from `baseAnswers()` (signed in, nothing waiting) and override
the RPCs it is about; `zmFails(reason, message)` makes one fail as zm would. A write whose result is
empty succeeds with no answer (`zm.decide` and `zm.choose` need one); a read with no answer fails, so a gap shows on screen. `fixtures.test.ts` checks every
answer decodes as its RPC's result and every card face is plain words within 120.

## Add a surface

Add a row to `SURFACES` in `packages/zm-fork/src/zm-shots.ts`: a name, a route (`{thread}` is the
seeded thread) and the clicks that open it.

## Limits

- The app is connected to one machine, the scenario's first. The others are there for merge code
  (several machines) to read; the app does not show them yet.
- Fields zm sends that Z3 does not decode yet (`skipped` on a cut list) ride along in the fixture
  and are ignored until the schema reads them.
