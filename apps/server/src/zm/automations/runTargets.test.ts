// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/process-env-in-effect -- a fake zm executable, found through $ZM_BIN.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { DEFAULT_META } from "./AutomationStore.ts";
import {
  acquireInputOf,
  askShowArgs,
  layer,
  noteAskArgs,
  SETTINGS_FLAG,
  ZmRunTargets,
  zmProjectFor,
} from "./runTargets.ts";

const card = (work: string | null, cwd: string | null) =>
  noteAskArgs({
    work,
    topic: "automation",
    title: "t",
    question: "q",
    context: "c",
    choices: ["a | b | c", "d | e | f"],
    recommend: "a",
    why: "w",
    searched: "s",
    cwd,
  });

const projectOf = (args: ReadonlyArray<string>) => {
  const at = args.indexOf("-P");
  return at === -1 ? null : args[at + 1];
};

// The automations home's folders are in no zm project, so an ask must name its project.
it("names the zm project of a heal ask", () => {
  const before = process.env.Z3_ZM_PROJECT;
  try {
    delete process.env.Z3_ZM_PROJECT;
    assert.strictEqual(projectOf(card("harbor-g8wsv.7.8", null)), "harbor");
    assert.strictEqual(projectOf(card("zm-eakh.16.36", "/repo")), null);
    assert.strictEqual(projectOf(card(null, "/repo")), null);
    assert.strictEqual(projectOf(card(null, null)), null);
    process.env.Z3_ZM_PROJECT = "zm";
    assert.strictEqual(projectOf(card(null, null)), "zm");
    assert.strictEqual(projectOf(card(null, "/home/z3-home/work/automations")), "zm");
    assert.strictEqual(
      projectOf(card("harbor-g8wsv.7.8", "/home/z3-home/work/automations")),
      "harbor",
    );
    assert.strictEqual(zmProjectFor("sengi-abc", null), "sengi");
    assert.strictEqual(projectOf(askShowArgs({ id: "x", project: null, cwd: null })), "zm");
  } finally {
    if (before === undefined) delete process.env.Z3_ZM_PROJECT;
    else process.env.Z3_ZM_PROJECT = before;
  }
});

it("passes a card's repeat key, and its latest state only with one", () => {
  const base = {
    work: null,
    topic: "automation-fix",
    title: "t",
    question: "q",
    context: "c",
    choices: ["a | b | c", "d | e | f"],
    recommend: "a",
    why: "w",
    searched: "s",
  };
  const keyed = noteAskArgs({
    ...base,
    repeatKey: "automation:t1",
    latest: "Its last run failed.",
  });
  assert.strictEqual(keyed[keyed.indexOf("--repeat-key") + 1], "automation:t1");
  assert.strictEqual(keyed[keyed.indexOf("--latest") + 1], "Its last run failed.");
  const plain = noteAskArgs({ ...base, latest: "Its last run failed." });
  assert.notInclude(plain, "--repeat-key");
  assert.notInclude(plain, "--latest");
});

// The settings reach the script as one argv element: no shell between Z3 and `zm target acquire`,
// whose argv after `--` is the script's.
it.live("hands a run's settings to zm as one argument, byte for byte, and none without", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-run-settings-"));
  const log = NodePath.join(dir, "argv");
  const zm = NodePath.join(dir, "zm");
  NodeFS.writeFileSync(
    zm,
    `#!/bin/sh\n: > '${log}'\nfor a in "$@"; do printf '%s\\0' "$a" >> '${log}'; done\n` +
      `echo '{"handle":"run:box/1","state":"running"}'\n`,
    { mode: 0o755 },
  );
  const previous = process.env.ZM_BIN;
  process.env.ZM_BIN = zm;
  const hostile = `it's "quoted" $(touch ${dir}/pwned) \`id\` ; a\nnew line & <b>`;
  const meta = {
    ...DEFAULT_META,
    action: "run" as const,
    target: "run:box",
    run: { script: "grow", args: ["--fast"] },
    settings: { query: { type: "string", value: hostile }, max: { type: "number", value: 3 } },
  };
  const scriptArgv = () => {
    const argv = NodeFS.readFileSync(log, "utf8").split("\0").slice(0, -1);
    return argv.slice(argv.indexOf("--") + 1);
  };
  return Effect.gen(function* () {
    const targets = yield* ZmRunTargets;
    const input = acquireInputOf(meta, "req-1");
    if (input === null) return assert.fail("no acquire");
    yield* targets.acquire(input);
    const argv = scriptArgv();
    assert.deepEqual(argv, [
      "--fast",
      `${SETTINGS_FLAG}{"max":3,"query":${JSON.stringify(hostile)}}`,
    ]);
    assert.deepEqual(JSON.parse(argv[1]!.slice(SETTINGS_FLAG.length)), { max: 3, query: hostile });
    assert.isFalse(NodeFS.existsSync(NodePath.join(dir, "pwned")));

    // A job with no settings runs exactly as before: its own args, nothing added.
    const plain = acquireInputOf({ ...meta, settings: {} }, "req-2");
    if (plain === null) return assert.fail("no acquire");
    yield* targets.acquire(plain);
    assert.deepEqual(scriptArgv(), ["--fast"]);
  }).pipe(
    Effect.provide(layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Effect.ensuring(
      Effect.sync(() => {
        if (previous === undefined) delete process.env.ZM_BIN;
        else process.env.ZM_BIN = previous;
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }),
    ),
  );
});
