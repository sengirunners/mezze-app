// oxlint-disable effecttsgo/node-builtin-import -- fake homes on disk for the desktop entry's defaults.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

import { appLinkProtocol, encodeCompiledIdentity, resolveIdentity } from "./identity.ts";

const FIRST = {
  appId: "org.example.first",
  productName: "First App",
  baseName: "First",
  urlScheme: "first-app",
  packageName: "first-app",
  homeDirName: ".first-app",
  appDataSubdirectory: "First App",
  cliName: "first",
};

const SECOND = {
  appId: "org.example.second",
  productName: "Second App",
  baseName: "Second",
  urlScheme: "second-app",
  packageName: "second-app",
  homeDirName: ".second-app",
  appDataSubdirectory: "Second App",
  cliName: "second",
};

describe("resolveIdentity", () => {
  it("takes each setting given and the default for the rest", () => {
    expect(resolveIdentity({ Z3_APP_ID: " org.example.other ", Z3_CLI_NAME: "" }, FIRST)).toEqual({
      ...FIRST,
      appId: "org.example.other",
    });
  });

  it("names every malformed setting", () => {
    expect(() =>
      resolveIdentity(
        { Z3_URL_SCHEME: "Has Space", Z3_HOME_DIR_NAME: "..", Z3_APP_DATA_FOLDER: "a/b" },
        FIRST,
      ),
    ).toThrow(/Z3_URL_SCHEME.*Z3_HOME_DIR_NAME.*Z3_APP_DATA_FOLDER/);
  });

  it("ignores the defaults when the build must keep an identity", () => {
    expect(() => resolveIdentity({ Z3_IDENTITY_REQUIRED: "1" }, FIRST)).toThrow(
      /Z3_APP_ID is not set; Z3_PRODUCT_NAME is not set/,
    );
  });
});

describe("a build with its own identity", () => {
  async function bootDesktopBuiltAs(identity: typeof FIRST, home: string) {
    vi.resetModules();
    vi.stubGlobal("__Z3_BRAND_IDENTITY__", encodeCompiledIdentity(identity));
    vi.stubEnv("HOME", home);
    for (const key of [
      "T3CODE_HOME",
      "T3CODE_PORT",
      "T3CODE_TELEMETRY_ENABLED",
      "T3CODE_DISABLE_AUTO_UPDATE",
    ]) {
      vi.stubEnv(key, undefined);
    }
    try {
      const { Z3 } = await import("./index.ts");
      await import("./desktop.ts");
      return { brand: { ...Z3 }, home: process.env.T3CODE_HOME };
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  }

  it("uses only its own folders, even beside another identity's", async () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-identity-"));
    try {
      NodeFS.mkdirSync(NodePath.join(home, FIRST.homeDirName));
      const first = await bootDesktopBuiltAs(FIRST, home);
      const second = await bootDesktopBuiltAs(SECOND, home);
      expect(first.home).toBe(NodePath.join(home, ".first-app"));
      expect(second.home).toBe(NodePath.join(home, ".second-app"));
      expect(first.brand).toMatchObject(FIRST);
      expect(second.brand).toMatchObject(SECOND);
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("appLinkProtocol", () => {
  it("also accepts the install's own scheme and its variants", () => {
    const protocol = appLinkProtocol("made-up");
    for (const accepted of ["made-up:", "made-up-dev:", "made-up-preview:", "z3code:"]) {
      expect(protocol.test(accepted)).toBe(true);
    }
    for (const refused of ["made-up-beta:", "made:", "madeXup:"]) {
      expect(protocol.test(refused)).toBe(false);
    }
  });
});
