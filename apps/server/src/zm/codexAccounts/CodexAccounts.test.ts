import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";

import {
  activeCodexAccountEnvironment,
  codexUsageWindows,
  type CodexUsageProbe,
  make,
  parseDeviceLogin,
} from "./CodexAccounts.ts";

const setup = Effect.fn(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped();
  const sharedHome = path.join(home, ".codex");
  const root = path.join(home, ".codex-accounts");
  yield* fs.makeDirectory(sharedHome);
  yield* fs.writeFileString(path.join(sharedHome, "auth.json"), "{}");
  yield* fs.writeFileString(path.join(sharedHome, "config.toml"), "");
  const probes: Array<string> = [];
  const logins: Array<Deferred.Deferred<boolean>> = [];
  const settled = yield* Queue.unbounded<string>();
  const accounts = yield* make({
    paths: { sharedHome, root },
    probe: (codexHome) =>
      Effect.sync((): CodexUsageProbe => {
        probes.push(codexHome);
        return {
          email: `${path.basename(codexHome)}@example.com`,
          fiveHour: { pct: 12 },
          weekly: { pct: 40, resetsAt: "2027-01-15T08:00:00.000Z" },
        };
      }),
    startLogin: () =>
      Effect.gen(function* () {
        const done = yield* Deferred.make<boolean>();
        logins.push(done);
        return {
          url: "https://auth.openai.com/codex/device",
          code: "ABCD-12345",
          done: Deferred.await(done),
        };
      }),
    onLoginSettled: (id) => Queue.offer(settled, id).pipe(Effect.asVoid),
  });
  return { fs, path, home, root, sharedHome, accounts, probes, logins, settled };
});

describe("CodexAccounts", () => {
  it.effect("adds a login by device code, switches new sessions to it, and removes it", () =>
    Effect.gen(function* () {
      const { fs, path, home, root, sharedHome, accounts, probes, logins, settled } =
        yield* setup();

      expect((yield* accounts.list).accounts).toEqual([
        {
          id: "default",
          active: true,
          signedIn: true,
          email: ".codex@example.com",
          fiveHour: { pct: 12 },
          weekly: { pct: 40, resetsAt: "2027-01-15T08:00:00.000Z" },
        },
      ]);

      const login = yield* accounts.add;
      expect(login).toEqual({
        id: "1",
        url: "https://auth.openai.com/codex/device",
        code: "ABCD-12345",
      });
      const account = path.join(root, "1");
      // Shared entries are linked to ~/.codex before codex login runs; auth.json stays private.
      expect(yield* fs.readLink(path.join(account, "config.toml"))).toBe(
        path.join(sharedHome, "config.toml"),
      );
      expect(yield* fs.exists(path.join(account, "auth.json"))).toBe(false);
      expect((yield* accounts.list).accounts[1]).toEqual({
        id: "1",
        active: false,
        signedIn: false,
        login: { url: login.url, code: login.code },
      });
      yield* Effect.flip(accounts.switchTo("1"));

      yield* fs.writeFileString(path.join(account, "auth.json"), "{}");
      yield* Deferred.succeed(logins[0]!, true);
      expect(yield* Queue.take(settled)).toBe("1");

      yield* accounts.switchTo("1");
      const after = (yield* accounts.list).accounts;
      expect(after.map((row) => [row.id, row.active, row.signedIn, row.login])).toEqual([
        ["default", false, true, undefined],
        ["1", true, true, undefined],
      ]);
      // Usage is cached per login: two lists, one probe each.
      expect(probes).toEqual([sharedHome, account]);

      const environment = (instanceId: string, homePath: string) =>
        activeCodexAccountEnvironment(instanceId, homePath).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
      expect(yield* environment("codex", "")).toEqual({ CODEX_HOME: account });
      // Instances with their own home keep it.
      expect(yield* environment("codex", "/elsewhere")).toEqual({});
      expect(yield* environment("codex_work", "")).toEqual({});

      expect((yield* Effect.flip(accounts.remove("1"))).message).toContain("Switch to another");
      yield* accounts.switchTo("default");
      expect(yield* environment("codex", "")).toEqual({});
      yield* accounts.remove("1");
      expect(yield* fs.exists(account)).toBe(false);
      // The shared home's files are untouched by removing an account that linked to them.
      expect(yield* fs.exists(path.join(sharedHome, "config.toml"))).toBe(true);
      expect((yield* Effect.flip(accounts.remove("default"))).reason).toBe("command_failed");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("drops unfinished sign-ins, and a late one never touches a newer login's folder", () =>
    Effect.gen(function* () {
      const { fs, path, root, accounts, logins, settled } = yield* setup();
      yield* accounts.add;
      yield* Deferred.succeed(logins[0]!, false);
      expect(yield* Queue.take(settled)).toBe("1");
      expect(yield* fs.exists(path.join(root, "1"))).toBe(false);

      // Cancel a pending sign-in, then start another that reuses its id.
      yield* accounts.add;
      yield* accounts.remove("1");
      expect(yield* fs.exists(path.join(root, "1"))).toBe(false);
      const again = yield* accounts.add;
      expect(again.id).toBe("1");
      yield* Deferred.succeed(logins[1]!, false);
      expect(yield* Queue.take(settled)).toBe("1");
      expect(yield* fs.exists(path.join(root, "1"))).toBe(true);
      expect((yield* accounts.list).accounts[1]?.login).toEqual({
        url: again.url,
        code: again.code,
      });

      // Only account folders can be removed or chosen; the pointer file is not one.
      yield* accounts.switchTo("default");
      expect((yield* Effect.flip(accounts.remove("active"))).message).toContain(
        "No ChatGPT account",
      );
      expect((yield* Effect.flip(accounts.switchTo("active"))).message).toContain(
        "No ChatGPT account",
      );
      expect(yield* fs.exists(path.join(root, "active"))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("places Codex's windows by their length, not their slot", () => {
    expect(
      codexUsageWindows({
        primary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: 1_794_414_618 },
        secondary: null,
      }),
    ).toEqual({ weekly: { pct: 100, resetsAt: "2026-11-11T16:30:18.000Z" } });
    expect(
      codexUsageWindows({
        primary: { usedPercent: 30, windowDurationMins: 300 },
        secondary: { usedPercent: 60, windowDurationMins: 10_080 },
      }),
    ).toEqual({ fiveHour: { pct: 30 }, weekly: { pct: 60 } });
  });

  it("reads the device URL and code from Codex's colored output", () => {
    const output = [
      "Follow these steps to sign in with ChatGPT using device code authorization:",
      "1. Open this link in your browser and sign in to your account",
      "   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m",
      "2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m",
      "   \u001b[94mQ7RX-M2K9P\u001b[0m",
      "",
    ].join("\n");
    expect(parseDeviceLogin(output.slice(0, 200))).toBeUndefined();
    // A chunk that ends inside the code line must not yield a shortened code.
    expect(parseDeviceLogin(output.slice(0, output.indexOf("M2K9P") + 2))).toBeUndefined();
    expect(parseDeviceLogin(output)).toEqual({
      url: "https://auth.openai.com/codex/device",
      code: "Q7RX-M2K9P",
    });
  });
});
