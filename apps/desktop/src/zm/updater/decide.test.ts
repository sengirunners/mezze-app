// oxlint-disable effecttsgo/node-builtin-import -- sources the rendered build settings in a real shell.
import * as NodeChildProcess from "node:child_process";
import { describe, expect, it } from "vite-plus/test";

import { resolveIdentity } from "@t3tools/zm-brand/identity";

import {
  buildPidRecord,
  bundleOfExecutable,
  cloneSource,
  isRecordedBuildRunning,
  decideUpdate,
  MAX_ATTEMPTS,
  parseConfig,
  recordFailure,
  renderBuildEnv,
  retryDelay,
  type UpdateFailure,
  updateBuildEnv,
} from "./decide.ts";

const MAIN = "7882cf20a6e1d2c3b4a5968778695a4b3c2d1e0f";
const OLDER = "a95bf019ebeb";
const HOUR = 60 * 60 * 1000;

describe("decideUpdate", () => {
  const base = {
    current: OLDER,
    remote: MAIN,
    staged: null,
    failure: null as UpdateFailure | null,
    remoteIsAncestorOfCurrent: false,
    manual: false,
    now: 100 * HOUR,
  };

  it.each([
    ["installed build is main's head (short commit)", { current: MAIN.slice(0, 12) }, "up-to-date"],
    ["installed build is ahead of main", { remoteIsAncestorOfCurrent: true }, "up-to-date"],
    ["main moved", {}, "build"],
    ["unknown installed commit", { current: null }, "build"],
    ["main's head is already staged", { staged: MAIN.slice(0, 12) }, "ready"],
    ["an older build is staged", { staged: OLDER }, "build"],
    ["too-short commits never match", { current: MAIN.slice(0, 4) }, "build"],
  ] as const)("%s", (_name, patch, expected) => {
    expect(decideUpdate({ ...base, ...patch })).toBe(expected);
  });

  // Replays automatic checks every hour after `failures` failures of main's head.
  const autoChecks = (failures: number, hours: number) => {
    let failure: UpdateFailure | null = null;
    const decisions: Array<string> = [];
    for (let hour = 0; hour <= hours; hour++) {
      const now = base.now + hour * HOUR;
      const decision = decideUpdate({ ...base, failure, now });
      decisions.push(decision);
      if (decision === "build" && failure?.attempts !== failures) {
        failure = recordFailure(failure, { commit: MAIN, reason: "network", now });
      }
    }
    return decisions;
  };

  it("retries a transient failure after a growing wait, then installs", () => {
    const decisions = autoChecks(2, 20);
    expect(decisions.indexOf("build", 1)).toBe(retryDelay(1) / HOUR);
    expect(decisions.lastIndexOf("wait")).toBe(retryDelay(1) / HOUR + retryDelay(2) / HOUR - 1);
    expect(decisions.at(-1)).toBe("build");
  });

  it("stops retrying a permanent failure on its own, but a manual check still tries", () => {
    const decisions = autoChecks(Number.POSITIVE_INFINITY, 48);
    expect(decisions.filter((decision) => decision === "build")).toHaveLength(MAX_ATTEMPTS);
    expect(decisions.at(-1)).toBe("stopped");
    const failure = {
      commit: MAIN.slice(0, 12),
      attempts: MAX_ATTEMPTS,
      lastAt: base.now,
      reason: "x",
    };
    expect(decideUpdate({ ...base, failure, manual: true })).toBe("build");
    expect(decideUpdate({ ...base, failure, remote: "b".repeat(40) })).toBe("build");
  });
});

describe("recordFailure", () => {
  it("counts tries of one commit and starts over for another", () => {
    const first = recordFailure(null, { commit: MAIN, reason: "a", now: 1 });
    const second = recordFailure(first, { commit: MAIN.slice(0, 12), reason: "b", now: 2 });
    expect(second).toEqual({ commit: MAIN.slice(0, 12), attempts: 2, lastAt: 2, reason: "b" });
    expect(recordFailure(second, { commit: OLDER, reason: "c", now: 3 }).attempts).toBe(1);
  });
});

describe("cloneSource", () => {
  it("uses the configured repository and refuses, naming the setting, without one", () => {
    expect(cloneSource("https://example.com/app.git", "/c.json")).toBe(
      "https://example.com/app.git",
    );
    expect(() => cloneSource(undefined, "/c.json")).toThrow(/\/c\.json names no "repository"/);
  });
});

describe("bundleOfExecutable", () => {
  it("finds the app bundle around the executable", () => {
    expect(bundleOfExecutable("/Applications/Z3 Code.app/Contents/MacOS/Z3 Code")).toBe(
      "/Applications/Z3 Code.app",
    );
    expect(bundleOfExecutable("/usr/local/bin/electron")).toBeNull();
  });
});

describe("updateBuildEnv", () => {
  const installed = {
    appId: "org.example.installed",
    productName: "Installed App",
    baseName: "Installed",
    urlScheme: "installed-app",
    packageName: "installed-app",
    homeDirName: ".installed-app",
    appDataSubdirectory: "Installed App",
    cliName: "installed",
  };
  const newerDefaults = {
    appId: "org.example.renamed",
    productName: "Renamed App",
    baseName: "Renamed",
    urlScheme: "renamed-app",
    packageName: "renamed-app",
    homeDirName: ".renamed-app",
    appDataSubdirectory: "Renamed App",
    cliName: "renamed",
  };

  it("pins the running app's identity, whatever the source's defaults are", () => {
    const env = updateBuildEnv({ identity: installed, lease: null });
    expect(resolveIdentity(env, newerDefaults)).toEqual(installed);
    expect(env).not.toHaveProperty("Z3_UPDATER_BUILD_LEASE");
  });

  it("refuses to build for an app without a recorded identity", () => {
    expect(() => updateBuildEnv({ identity: null, lease: null })).toThrow(/Nothing was built/);
  });

  it("refuses a recorded identity with an unusable value", () => {
    expect(() =>
      updateBuildEnv({ identity: { ...installed, homeDirName: "../x" }, lease: null }),
    ).toThrow(/Z3_HOME_DIR_NAME/);
  });

  it("passes the build lease from this machine's settings", () => {
    expect(
      updateBuildEnv({ identity: installed, lease: { key: "lock:build", project: "team" } }),
    ).toMatchObject({
      Z3_UPDATER_BUILD_LEASE: "lock:build",
      Z3_UPDATER_BUILD_LEASE_PROJECT: "team",
    });
  });
});

describe("parseConfig", () => {
  it("reads the repository and build lease, and nothing for no file", () => {
    expect(parseConfig(null, "/c.json")).toEqual({});
    expect(
      parseConfig(
        '{"repository":" https://example.com/app.git ","buildLease":{"key":"lock:build","project":"team"}}',
        "/c.json",
      ),
    ).toEqual({
      repository: "https://example.com/app.git",
      buildLease: { key: "lock:build", project: "team" },
    });
  });

  it.each([
    ["not JSON", "{", /\/c\.json is not valid JSON/],
    ["a misspelt key", '{"buildlease":{"key":"x"}}', /unknown keys buildlease/],
    ["a lease given as a string", '{"buildLease":"lock:build"}', /"buildLease" that is not/],
    [
      "a misspelt lease field",
      '{"buildLease":{"key":"x","projet":"y"}}',
      /"buildLease" that is not/,
    ],
    ["an empty repository", '{"repository":""}', /"repository" that is not a URL/],
  ])("refuses %s instead of ignoring it", (_name, text, message) => {
    expect(() => parseConfig(text, "/c.json")).toThrow(message);
  });
});

describe("renderBuildEnv", () => {
  it("reads back exactly in the build's shell", () => {
    const env = { Z3_PRODUCT_NAME: `It's "odd" $HOME \\ \`x\``, Z3_CLI_NAME: "plain" };
    const shell = NodeChildProcess.spawnSync(
      "/bin/sh",
      ["-c", `${renderBuildEnv(env)}printf '%s\\n%s' "$Z3_PRODUCT_NAME" "$Z3_CLI_NAME"`],
      { encoding: "utf8" },
    );
    expect(shell.stdout).toBe(`${env.Z3_PRODUCT_NAME}\n${env.Z3_CLI_NAME}`);
  });
});

describe("the recorded build process", () => {
  const START = "Mon Nov 16 22:00:00 2026";
  const LATER = "Tue Nov 17 08:00:00 2026";

  it.each([
    [
      "is running when its pid still has the start time recorded",
      `4242 ${START}`,
      START,
      null,
      true,
    ],
    [
      "is gone when the pid is now another process (after a reboot)",
      `4242 ${START}`,
      LATER,
      "/usr/bin/other",
      false,
    ],
    ["is gone when nothing has the pid", `4242 ${START}`, null, null, false],
    [
      "from an older updater counts while its pid runs build.sh",
      "4242",
      LATER,
      "/bin/zsh -l /h/.z3/updater/build.sh /h",
      true,
    ],
    [
      "from an older updater counts while its pid runs fetch.sh",
      "4242",
      LATER,
      "/bin/zsh -l /h/.z3/updater/fetch.sh /h",
      true,
    ],
    [
      "from an older updater is gone when its pid is another process",
      "4242",
      LATER,
      "/usr/bin/other",
      false,
    ],
    ["from an older updater is gone with its pid", "4242", null, null, false],
    ["is gone when the record is empty or damaged", "not a pid", START, null, false],
  ])("%s", (_name, record, startOfPid, command, running) => {
    expect(
      isRecordedBuildRunning(
        record,
        () => startOfPid,
        () => command,
      ),
    ).toBe(running);
  });

  it("is written so it reads back as running", () => {
    expect(
      isRecordedBuildRunning(
        buildPidRecord(4242, START),
        () => START,
        () => null,
      ),
    ).toBe(true);
  });
});
