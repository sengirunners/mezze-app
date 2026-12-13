import { describe, expect, it } from "vite-plus/test";

import { applyZ3DesktopBuild, buildIdentity, identityDefine, updateRepository } from "./build.ts";
import { pinnedIdentitySettings, readCompiledIdentity, resolveIdentity } from "./identity.ts";
import { Z3_DEFAULT_IDENTITY } from "./index.ts";

const upstreamStage = () => ({
  name: "t3code",
  build: {
    appId: "com.t3tools.t3code",
    productName: "T3 Code (Beta)",
    publish: [{ provider: "github", owner: "pingdotgg", repo: "t3code" }],
    mac: {
      protocols: [
        { name: "T3 Code", schemes: ["t3code", "t3code-dev"] },
        { name: "Web site URL", schemes: ["http", "https"], role: "Viewer" },
      ],
    },
    dmg: { title: "T3 Code (Beta) 0.1.0 Installer" },
  },
});

const MADE_UP = {
  appId: "org.example.madeup",
  productName: "Made Up",
  baseName: "Made Up",
  urlScheme: "made-up",
  packageName: "made-up",
  homeDirName: ".made-up",
  appDataSubdirectory: "Made Up",
  cliName: "madeup",
};

const NEWER_DEFAULTS = {
  appId: "org.example.newer",
  productName: "Newer Name",
  baseName: "Newer",
  urlScheme: "newer-name",
  packageName: "newer-name",
  homeDirName: ".newer-name",
  appDataSubdirectory: "Newer Name",
  cliName: "newer",
};

const compiledBy = (env: Record<string, string>) =>
  readCompiledIdentity(JSON.parse(identityDefine(env).__Z3_BRAND_IDENTITY__) as string);

describe("applyZ3DesktopBuild", () => {
  it("gives the staged app its identity's id, name and deep link, and no update feed", () => {
    const stage = upstreamStage();
    applyZ3DesktopBuild(stage, MADE_UP);
    expect(stage).toMatchObject({
      name: "made-up",
      productName: "Made Up",
      build: {
        appId: "org.example.madeup",
        productName: "Made Up",
        publish: null,
        mac: {
          protocols: [
            { name: "Made Up", schemes: ["made-up"] },
            { name: "Web site URL", schemes: ["http", "https"], role: "Viewer" },
          ],
        },
        dmg: { title: "Made Up 0.1.0 Installer" },
      },
    });
  });
});

describe("updateRepository", () => {
  it("records the repository nightlies come from in the staged app, only when it is owner/repo", () => {
    const stage = upstreamStage();
    applyZ3DesktopBuild(stage, MADE_UP, "acme/app");
    expect(stage).toMatchObject({ z3UpdateRepository: "acme/app" });
    expect(updateRepository({ Z3_UPDATE_REPOSITORY: " acme/app " })).toBe("acme/app");
    expect(updateRepository({ Z3_UPDATE_REPOSITORY: "https://x/y; rm -rf" })).toBeUndefined();
    expect(updateRepository({})).toBeUndefined();
  });
});

describe("an install across updates", () => {
  it("uses the public Mezze identity when no build settings are supplied", () => {
    const installed = {
      productName: "Mezze",
      baseName: "Mezze",
      appId: "run.sengi.mezze",
      packageName: "mezze",
      urlScheme: "mezze",
      homeDirName: ".mezze",
      appDataSubdirectory: "Mezze",
      cliName: "mezze",
    };
    expect(Z3_DEFAULT_IDENTITY).toEqual(installed);
    expect(compiledBy({})).toEqual(installed);
    const stage = upstreamStage();
    applyZ3DesktopBuild(stage, buildIdentity({}));
    expect(stage.build).toMatchObject({
      appId: installed.appId,
      productName: installed.productName,
    });
  });

  it("keeps its compiled identity through every later build, even after the defaults change", () => {
    let compiled = compiledBy({});
    for (const defaults of [Z3_DEFAULT_IDENTITY, NEWER_DEFAULTS, NEWER_DEFAULTS]) {
      const next = resolveIdentity(pinnedIdentitySettings(compiled), defaults);
      expect(next).toEqual(Z3_DEFAULT_IDENTITY);
      compiled = compiledBy(pinnedIdentitySettings(next));
    }
    expect(compiled).toEqual(Z3_DEFAULT_IDENTITY);
  });

  it("refuses a pinned build missing any setting instead of taking a default", () => {
    const { Z3_CLI_NAME: _dropped, ...settings } = pinnedIdentitySettings(MADE_UP);
    expect(() => buildIdentity(settings)).toThrow(/Z3_CLI_NAME is not set/);
    expect(() => identityDefine(settings)).toThrow(/Z3_CLI_NAME is not set/);
  });
});
