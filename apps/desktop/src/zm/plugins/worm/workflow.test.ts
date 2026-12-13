// oxlint-disable effecttsgo/node-builtin-import -- Drives the workflow against a fake Worm CLI script in a temp directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { startWalk, supportsWalks, type WormOptions } from "./workflow.ts";

// A stand-in for Worm's `cap-cli walk`: it logs each call, and `status --follow` reports
// processing and then ready once `stop` has been called, as Worm does.
const FAKE_CLI = `#!/bin/sh
dir="$FAKE_WORM_DIR"
echo "$*" >> "$dir/calls"
status() { printf '{"id":"r","state":"%s","step":"%s","folder":"%s","error":%s}\\n' "$1" "$2" "$dir/walk" "$3"; }
case "$1 $2" in
  "walk --help") echo "Commands: start stop status" ;;
  "walk start")
    if [ -f "$dir/refuse" ]; then echo '{"error":"Worm is busy"}'; exit 1; fi
    status recording Recording null ;;
  "walk stop") touch "$dir/stopped"; status stopping Saving null ;;
  "walk status")
    status starting "Getting ready" null
    status recording Recording null
    if [ -f "$dir/selfstop" ]; then touch "$dir/stopped"; fi
    while [ ! -f "$dir/stopped" ]; do sleep 0.05; done
    status processing "Preparing chapters" null
    if [ -f "$dir/fail" ]; then status failed "No transcriber" '"No transcriber"'; else status ready "Walk ready" null; fi ;;
  *) exit 2 ;;
esac
`;

const options = (mode: "worm" | "diatribe"): WormOptions => ({
  mode,
  topic: "Checkout",
  url: mode === "worm" ? "https://example.com" : null,
  include: { transcript: true, screenshots: false, video: false },
  maxBytes: 1_000_000,
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

function fakeWorm() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-fake-worm-"));
  dirs.push(dir);
  const cli = NodePath.join(dir, "cap-cli");
  NodeFS.writeFileSync(cli, FAKE_CLI, { mode: 0o755 });
  const walk = NodePath.join(dir, "walk");
  NodeFS.mkdirSync(NodePath.join(walk, "01-checkout"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(walk, "index.md"), "# Checkout");
  NodeFS.writeFileSync(NodePath.join(walk, "01-checkout", "brief.md"), "brief");
  NodeFS.writeFileSync(NodePath.join(walk, "01-checkout", "transcript.srt"), "1\n");
  NodeFS.writeFileSync(
    NodePath.join(walk, "native-walk.json"),
    JSON.stringify({ durationMs: 65_000 }),
  );
  process.env.FAKE_WORM_DIR = dir;
  const calls = () => NodeFS.readFileSync(NodePath.join(dir, "calls"), "utf8").trim().split("\n");
  return { dir, cli, walk, calls };
}

describe("worm workflow", () => {
  it("starts, stops and collects a walk through Worm's walk CLI", async () => {
    const worm = fakeWorm();
    expect(supportsWalks(worm.cli)).toBe(true);
    const steps: string[] = [];
    const run = await startWalk(worm.cli, options("worm"), (step) => steps.push(step));
    run.stop({ audio: null });
    const output = await run.result;

    // The follower and the stop run at once, so their order in the log varies.
    const calls = worm.calls();
    const [start, follow, stop] = ["walk start", "walk status", "walk stop"].map((prefix) =>
      calls.find((call) => call.startsWith(prefix)),
    );
    expect(start).toMatch(
      /^walk start --id [\w-]+ --mode worm --topic Checkout --url https:\/\/example.com --json$/,
    );
    const id = /--id ([\w-]+)/.exec(start!)![1];
    expect(follow).toBe(`walk status ${id} --follow --json`);
    expect(stop).toBe(`walk stop ${id} --json`);
    expect(steps).toContain("Recording in Worm's Chrome window");
    expect(steps).toContain("Preparing chapters");
    expect(output.folder).toBe(worm.walk);
    expect(output.files.map((file) => file.name)).toEqual([
      "index.md",
      "01-checkout-brief.md",
      "01-checkout-transcript.srt",
    ]);
    expect(output.text).toContain('Worm recording "Checkout" (1:05)');
    expect(output.text).toContain(`Folder: ${worm.walk}`);
  });

  it("records a diatribe in Worm too, with no audio from Mezze", async () => {
    const worm = fakeWorm();
    const run = await startWalk(worm.cli, options("diatribe"), () => {});
    run.stop({ audio: null });
    const output = await run.result;
    expect(worm.calls()[0]).toMatch(/--mode diatribe --topic Checkout --json$/);
    expect(output.text).toContain("Diatribe (1:05)");
  });

  it("reports only steps after the recording, also when stopped in Worm itself", async () => {
    const worm = fakeWorm();
    NodeFS.writeFileSync(NodePath.join(worm.dir, "selfstop"), "");
    const steps: string[] = [];
    const run = await startWalk(worm.cli, options("worm"), (step) => steps.push(step));
    const output = await run.result;
    // Z3 reads any step as the walk having stopped.
    expect(steps).toEqual(["Recording in Worm's Chrome window", "Preparing chapters"]);
    expect(output.folder).toBe(worm.walk);
  });

  it("reports Worm's reason when a start is refused or processing fails", async () => {
    const refused = fakeWorm();
    NodeFS.writeFileSync(NodePath.join(refused.dir, "refuse"), "");
    await expect(startWalk(refused.cli, options("worm"), () => {})).rejects.toThrow("Worm is busy");

    const failing = fakeWorm();
    NodeFS.writeFileSync(NodePath.join(failing.dir, "fail"), "");
    const run = await startWalk(failing.cli, options("worm"), () => {});
    run.stop({ audio: null });
    await expect(run.result).rejects.toThrow("No transcriber");
  });

  it("calls a Worm without the walk command too old", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-old-worm-"));
    dirs.push(dir);
    const cli = NodePath.join(dir, "cap-cli");
    NodeFS.writeFileSync(
      cli,
      "#!/bin/sh\necho \"error: unrecognized subcommand 'walk'\" >&2\nexit 2\n",
      {
        mode: 0o755,
      },
    );
    expect(supportsWalks(cli)).toBe(false);
  });
});
