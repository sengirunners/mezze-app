// oxlint-disable effecttsgo/node-builtin-import -- Runs fetch.sh against a fake `gh` in a temp directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { Z3_DEFAULT_IDENTITY } from "@t3tools/zm-brand";

import {
  githubSlug,
  NIGHTLY_MANIFEST,
  nightlyTags,
  parseNightlyManifest,
  runningIsCurrent,
  sameIdentity,
} from "./release.ts";
import { FETCH_SCRIPT } from "./scripts.ts";
import {
  manifestIsSigned,
  NIGHTLY_SIGNATURE,
  NIGHTLY_SIGNING_KEYS,
  pickSignedNightly,
  SIGNATURE_CANDIDATES,
  signedBytes,
} from "./signature.ts";

const COMMIT = "7882cf20a6e1d2c3b4a5968778695a4b3c2d1e0f";
const SHA256 = "ab".repeat(32);
const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    schema: "z3-nightly-v1",
    tag: "z3-nightly-20261117.4",
    version: "0.1.10-z3.20261117.4",
    commit: COMMIT,
    identity: Z3_DEFAULT_IDENTITY,
    assets: { arm64: { name: "Z3-Code-0.1.10-z3.20261117.4-arm64.zip", sha256: SHA256 } },
    ...over,
  });

describe("githubSlug", () => {
  it.each([
    ["https://github.com/acme/app.git", "acme/app"],
    ["https://github.com/acme/app", "acme/app"],
    ["git@github.com:acme/app.git", "acme/app"],
    ["https://x-access-token@github.com/o/r.git/", "o/r"],
    ["https://gitlab.com/o/r.git", null],
    ["/Users/me/t3code", null],
    [undefined, null],
  ])("reads %s", (url, slug) => {
    expect(githubSlug(url)).toBe(slug);
  });
});

describe("nightlyTags", () => {
  const release = (tag: string, extra: Record<string, unknown> = {}) => ({
    tag_name: tag,
    draft: false,
    assets: [{ name: NIGHTLY_MANIFEST }, { name: "x.zip" }],
    ...extra,
  });
  const signed = [{ name: NIGHTLY_MANIFEST }, { name: NIGHTLY_SIGNATURE }, { name: "x.zip" }];

  it("lists the published nightlies that carry a manifest, newest first", () => {
    const rows = [
      release("z3-nightly-20261118.5", { draft: true }),
      release("z3-nightly-20261118.4", { assets: [{ name: "x.zip" }] }),
      release("z3-home-0420f3795d4c"),
      release("z3-nightly-20261117.3"),
      release("z3-nightly-20261116.2"),
    ];
    expect(nightlyTags(JSON.stringify(rows))).toEqual([
      "z3-nightly-20261117.3",
      "z3-nightly-20261116.2",
    ]);
  });

  it("leaves out a nightly without the signature file when one is needed", () => {
    const rows = [
      release("z3-nightly-20261119.6"),
      release("z3-nightly-20261118.5", { assets: signed }),
      release("z3-nightly-20261117.3", { assets: signed, draft: true }),
    ];
    expect(nightlyTags(JSON.stringify(rows), [NIGHTLY_MANIFEST, NIGHTLY_SIGNATURE])).toEqual([
      "z3-nightly-20261118.5",
    ]);
  });

  it.each(["not json", "{}", "[]", JSON.stringify([release("z3-mac-0.1.7")])])(
    "finds none in %s",
    (text) => {
      expect(nightlyTags(text)).toEqual([]);
    },
  );
});

describe("manifestIsSigned", () => {
  const pair = () => {
    const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
    return {
      key: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
      sign: (text: string) =>
        NodeCrypto.sign(null, signedBytes(text), privateKey).toString("base64"),
    };
  };
  const text = `${JSON.stringify(JSON.parse(manifest()), null, 2)}\n`;

  it("accepts a pinned key's signature, with or without the whitespace around either file", () => {
    const { key, sign } = pair();
    const signature = sign(text);
    expect(manifestIsSigned(text, `${signature}\n`, [key])).toBe(true);
    expect(manifestIsSigned(text.trim(), signature, [key])).toBe(true);
    expect(manifestIsSigned(text, signature, [pair().key, key])).toBe(true);
  });

  it("refuses a manifest changed after signing", () => {
    const { key, sign } = pair();
    const signature = sign(text);
    expect(manifestIsSigned(text.replace(SHA256, "cd".repeat(32)), signature, [key])).toBe(false);
    expect(manifestIsSigned(text.replace(COMMIT, "0".repeat(40)), signature, [key])).toBe(false);
  });

  it("refuses another key's signature, and every key when none is pinned", () => {
    const { key, sign } = pair();
    expect(manifestIsSigned(text, pair().sign(text), [key])).toBe(false);
    expect(manifestIsSigned(text, sign(text), [])).toBe(false);
    // The key this app ships with did not sign a test manifest.
    expect(manifestIsSigned(text, sign(text))).toBe(false);
  });

  it.each([
    "",
    "not base64",
    "AAAA",
    "A".repeat(88),
    `${"A".repeat(86)}==x`,
    Buffer.alloc(64).toString("hex"),
  ])("refuses the signature %j", (signature) => {
    expect(manifestIsSigned(text, signature, [pair().key])).toBe(false);
  });

  it("refuses when a pinned key is not an Ed25519 public key", () => {
    const { sign } = pair();
    const rsa = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 })
      .publicKey.export({ type: "spki", format: "der" })
      .toString("base64");
    expect(manifestIsSigned(text, sign(text), ["not a key", rsa])).toBe(false);
    expect(manifestIsSigned("  ", sign("  "), [pair().key])).toBe(false);
  });

  it("pins Ed25519 keys", () => {
    expect(NIGHTLY_SIGNING_KEYS.length).toBeGreaterThan(0);
    for (const key of NIGHTLY_SIGNING_KEYS) {
      const parsed = NodeCrypto.createPublicKey({
        key: Buffer.from(key, "base64"),
        format: "der",
        type: "spki",
      });
      expect(parsed.asymmetricKeyType).toBe("ed25519");
    }
  });

  // The workflow is private-only: the public tree drops it (publish-paths.ts), and with it this check.
  const workflowPath = NodePath.join(
    import.meta.dirname,
    "../../../../../.github/workflows/zm-z3-nightly.yml",
  );
  it.skipIf(!NodeFS.existsSync(workflowPath))("pins the key the workflow signs with", () => {
    const workflow = NodeFS.readFileSync(workflowPath, "utf8");
    const named = /^\s*Z3_RELEASE_PUBLIC_KEY: "?([A-Za-z0-9+/=]+)"?\s*$/m.exec(workflow)?.[1];
    expect(NIGHTLY_SIGNING_KEYS).toContain(named);
  });
});

describe("pickSignedNightly", () => {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const keys = [publicKey.export({ type: "spki", format: "der" }).toString("base64")];
  const sign = (text: string, key = privateKey) =>
    NodeCrypto.sign(null, signedBytes(text), key).toString("base64");
  const other = NodeCrypto.generateKeyPairSync("ed25519").privateKey;
  /** Releases by tag: the manifest text and its signature, either missing when not downloadable. */
  const reader =
    (releases: Record<string, { manifest?: string; signature?: string }>) =>
    (tag: string, name: string) => {
      const text = name === NIGHTLY_MANIFEST ? releases[tag]?.manifest : releases[tag]?.signature;
      return Promise.resolve(
        text === undefined ? { ok: false, out: "HTTP 404" } : { ok: true, out: text },
      );
    };
  const genuine = (tag: string) => {
    const text = manifest({ tag });
    return { manifest: text, signature: sign(text) };
  };

  it("takes the newest release its key signed and passes over newer ones it did not", async () => {
    const forged = manifest({ tag: "z3-nightly-20261203.9", commit: "f".repeat(40) });
    const picked = await pickSignedNightly(
      ["z3-nightly-20261203.9", "z3-nightly-20261202.8", "z3-nightly-20261201.7"],
      reader({
        "z3-nightly-20261203.9": { manifest: forged, signature: sign(forged, other) },
        "z3-nightly-20261202.8": { manifest: forged, signature: "A".repeat(86) + "==" },
        "z3-nightly-20261201.7": genuine("z3-nightly-20261201.7"),
      }),
      keys,
    );
    expect(picked).toMatchObject({ release: { tag: "z3-nightly-20261201.7", commit: COMMIT } });
  });

  it("refuses an old signed manifest copied under a newer tag", async () => {
    const old = genuine("z3-nightly-20261101.1");
    const picked = await pickSignedNightly(
      ["z3-nightly-20261203.9", "z3-nightly-20261202.8"],
      reader({ "z3-nightly-20261203.9": old, "z3-nightly-20261202.8": old }),
      keys,
    );
    expect(picked).toEqual({
      why: "z3-nightly-20261203.9 carries a signed z3-nightly.json that is not its own",
    });
  });

  it("goes on past a release it cannot download", async () => {
    const picked = await pickSignedNightly(
      ["z3-nightly-20261203.9", "z3-nightly-20261202.8"],
      reader({
        "z3-nightly-20261203.9": { manifest: manifest({ tag: "z3-nightly-20261203.9" }) },
        "z3-nightly-20261202.8": genuine("z3-nightly-20261202.8"),
      }),
      keys,
    );
    expect(picked).toMatchObject({ release: { tag: "z3-nightly-20261202.8" } });
  });

  it("stops looking after the newest few and says why the newest was refused", async () => {
    const tags = Array.from({ length: SIGNATURE_CANDIDATES }, (_, i) => `z3-nightly-2026120${i}.1`);
    const junk = Object.fromEntries(
      tags.map((tag) => [tag, { manifest: manifest({ tag }), signature: "junk" }]),
    );
    const beyond = "z3-nightly-20261101.1";
    const picked = await pickSignedNightly(
      [...tags, beyond],
      reader({ ...junk, [beyond]: genuine(beyond) }),
      keys,
    );
    expect(picked).toEqual({ why: `${tags[0]} is not signed by this app's release key` });
    expect(await pickSignedNightly([], reader({}), keys)).toEqual({
      why: "There is no signed nightly release yet",
    });
  });
});

describe("parseNightlyManifest", () => {
  it("reads the manifest the workflow writes", () => {
    expect(parseNightlyManifest(manifest())).toMatchObject({
      tag: "z3-nightly-20261117.4",
      commit: COMMIT,
      assets: { arm64: { sha256: SHA256 } },
    });
  });

  it.each([
    ["another schema", { schema: "v2" }],
    ["a short commit", { commit: "7882cf2" }],
    ["a foreign tag", { tag: "v1" }],
    ["an identity with a number", { identity: { ...Z3_DEFAULT_IDENTITY, port: 3783 } }],
  ])("refuses %s", (_name, over) => {
    expect(parseNightlyManifest(manifest(over))).toBeNull();
  });

  it.each(["../x.zip", "..", ".zip", "a b.zip", "x.dmg"])("drops the asset named %s", (name) => {
    const parsed = parseNightlyManifest(manifest({ assets: { arm64: { name, sha256: SHA256 } } }));
    expect(parsed?.assets).toEqual({});
  });
});

describe("what a nightly may replace", () => {
  it("replaces only an app of the same identity", () => {
    expect(sameIdentity(Z3_DEFAULT_IDENTITY, { ...Z3_DEFAULT_IDENTITY })).toBe(true);
    expect(sameIdentity(Z3_DEFAULT_IDENTITY, { ...Z3_DEFAULT_IDENTITY, appId: "other" })).toBe(
      false,
    );
  });

  it.each([
    ["identical", true],
    ["ahead", true],
    ["behind", false],
    ["diverged", false],
  ])("reads compare status %s as running-is-current: %s", (out, current) => {
    expect(runningIsCurrent({ ok: true, out })).toBe(current);
  });

  it("offers the release when GitHub does not know the running commit, and decides nothing when the call fails", () => {
    expect(runningIsCurrent({ ok: false, out: "gh: Not Found (HTTP 404)" })).toBe(false);
    for (const out of [
      "gh: HTTP 502",
      "gh: Bad Gateway (HTTP 502) https://api.github.com/repos/acme/z3-404/compare/a...b",
      "gh: API rate limit exceeded (HTTP 403)",
      "timeout",
    ]) {
      expect(() => runningIsCurrent({ ok: false, out })).toThrow(/Could not compare/);
    }
  });
});

describe("fetch script", () => {
  function run(gh: string, extra: { readonly sha?: string; readonly stubs?: boolean } = {}) {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "z3-fetch-"));
    try {
      const dir = NodePath.join(root, "updater");
      const bin = NodePath.join(root, "bin");
      NodeFS.mkdirSync(dir);
      NodeFS.mkdirSync(bin);
      NodeFS.writeFileSync(NodePath.join(bin, "gh"), `#!/bin/sh\n${gh}\n`, { mode: 0o755 });
      if (extra.stubs) {
        // `ditto -x -k ZIP DEST` unpacks one app; verify-build.cjs records that it ran.
        NodeFS.writeFileSync(
          NodePath.join(bin, "ditto"),
          '#!/bin/sh\nmkdir -p "$4/Stub.app/Contents/MacOS"\n',
          { mode: 0o755 },
        );
        NodeFS.writeFileSync(
          NodePath.join(dir, "verify-build.cjs"),
          'require("node:fs").writeFileSync(process.argv[3] + ".verified", process.env.ELECTRON_RUN_AS_NODE ?? "");',
        );
        NodeFS.writeFileSync(NodePath.join(dir, "build-identity.json"), "{}");
      }
      const script = NodePath.join(root, "fetch.sh");
      NodeFS.writeFileSync(script, FETCH_SCRIPT);
      const result = NodeChildProcess.spawnSync(
        "/bin/sh",
        [script, dir, "o/r", "z3-nightly-1", "App.zip", extra.sha ?? SHA256, COMMIT],
        {
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            ...(extra.stubs && { Z3_UPDATER_NODE: process.execPath }),
          },
          encoding: "utf8",
        },
      );
      return {
        status: result.status,
        output: result.stdout + result.stderr,
        staged: NodeFS.existsSync(NodePath.join(dir, "staged")),
        stagedApps: NodeFS.existsSync(NodePath.join(dir, "staged"))
          ? NodeFS.readdirSync(NodePath.join(dir, "staged")).sort()
          : [],
        stagedCommit: NodeFS.existsSync(NodePath.join(dir, "staged", "commit"))
          ? NodeFS.readFileSync(NodePath.join(dir, "staged", "commit"), "utf8").trim()
          : null,
        verifiedAsNode: NodeFS.existsSync(NodePath.join(dir, "build-identity.json.verified"))
          ? NodeFS.readFileSync(NodePath.join(dir, "build-identity.json.verified"), "utf8")
          : null,
        leftover: NodeFS.existsSync(NodePath.join(dir, "download")),
      };
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }

  it("refuses a download that does not match the release's checksum and cleans up", () => {
    // gh release download TAG -R REPO -p ASSET -D DIR --clobber: the folder is the 9th argument.
    const result = run('printf corrupt > "$9/App.zip"');
    expect(result.status).toBe(1);
    expect(result.output).toContain("does not match the release's checksum");
    expect(result.staged).toBe(false);
    expect(result.leftover).toBe(false);
  });

  it("stops when gh cannot download", () => {
    const result = run("echo 'HTTP 404' >&2; exit 1");
    expect(result.status).toBe(1);
    expect(result.staged).toBe(false);
    expect(result.leftover).toBe(false);
  });

  it("stages a download that matches, checking it with the app's own binary run as node", () => {
    const sha = NodeCrypto.createHash("sha256").update("zip bytes").digest("hex");
    const result = run('printf "zip bytes" > "$9/App.zip"', { sha, stubs: true });
    expect(result.status).toBe(0);
    expect(result.stagedApps).toEqual(["Stub.app", "commit"]);
    expect(result.stagedCommit).toBe(COMMIT);
    expect(result.verifiedAsNode).toBe("1");
    expect(result.leftover).toBe(false);
  });
});
