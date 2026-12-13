// oxlint-disable effecttsgo/node-builtin-import -- One Ed25519 check for the local updater, outside any Effect runtime.
// Who may publish a nightly this app installs. Anyone who can write to the repository can publish a
// release, so a release proves nothing by existing: the updater takes a nightly only when its
// manifest is signed with a key pinned here. The private half lives only in the repository's
// `z3-release` environment, which GitHub hands to runs of main and to nothing else
// (docs/zm/nightly.md, "Who can publish").
import * as NodeCrypto from "node:crypto";

import { NIGHTLY_MANIFEST, type NightlyManifest, parseNightlyManifest } from "./release.ts";

/** The detached signature of `z3-nightly.json`, attached to the release beside it. */
export const NIGHTLY_SIGNATURE = `${NIGHTLY_MANIFEST}.sig`;

/**
 * Public keys (Ed25519, SPKI DER, base64) whose signature makes a manifest installable. More than
 * one only while a key is being replaced: add the new one, ship a nightly signed by the old one,
 * then drop the old one. `.github/workflows/zm-z3-nightly.yml` names the key it signs with, and
 * release.test.ts fails when that key is not in this list.
 */
export const NIGHTLY_SIGNING_KEYS: ReadonlyArray<string> = [
  "MCowBQYDK2VwAyEA/su0/4ymGH9dhuHurKqBiF4Eo8XR9T6IBBuv73AJ4sM=",
];

/** How many of the newest nightlies are checked for a good signature before giving up. */
export const SIGNATURE_CANDIDATES = 8;

/**
 * The bytes a nightly's signature covers: the manifest file's text as UTF-8, without the
 * whitespace around it (the updater reads it through `gh`, whose output it trims).
 */
export const signedBytes = (manifestText: string) => Buffer.from(manifestText.trim(), "utf8");

/**
 * Whether `signatureText` (base64, as the workflow writes it) is a pinned key's signature of the
 * manifest text. False for anything else, including a signature or a key that does not parse.
 */
export function manifestIsSigned(
  manifestText: string,
  signatureText: string,
  keys: ReadonlyArray<string> = NIGHTLY_SIGNING_KEYS,
): boolean {
  const encoded = signatureText.trim();
  if (!/^[A-Za-z0-9+/]{86}==$/.test(encoded)) return false;
  const signature = Buffer.from(encoded, "base64");
  if (signature.length !== 64) return false;
  const data = signedBytes(manifestText);
  if (data.length === 0) return false;
  return keys.some((key) => {
    try {
      const publicKey = NodeCrypto.createPublicKey({
        key: Buffer.from(key, "base64"),
        format: "der",
        type: "spki",
      });
      return (
        publicKey.asymmetricKeyType === "ed25519" &&
        NodeCrypto.verify(null, data, publicKey, signature)
      );
    } catch {
      return false;
    }
  });
}

/** One file of a release as text, or that it could not be read. */
export type ReadReleaseFile = (
  tag: string,
  name: string,
) => Promise<{ readonly ok: boolean; readonly out: string }>;

/**
 * The first of `tags` (newest first) whose manifest a pinned key signed and which names that tag,
 * or why none of the first `SIGNATURE_CANDIDATES` does. A release that fails may be someone
 * else's (a made-up signature, a copy of an old signed manifest under a new tag), so the search
 * goes on to the next one: only a signed manifest for its own tag ends it.
 */
export async function pickSignedNightly(
  tags: ReadonlyArray<string>,
  read: ReadReleaseFile,
  keys: ReadonlyArray<string> = NIGHTLY_SIGNING_KEYS,
): Promise<{ readonly release: NightlyManifest } | { readonly why: string }> {
  let why = "";
  for (const tag of tags.slice(0, SIGNATURE_CANDIDATES)) {
    const manifest = await read(tag, NIGHTLY_MANIFEST);
    const signature = manifest.ok ? await read(tag, NIGHTLY_SIGNATURE) : manifest;
    if (!manifest.ok || !signature.ok) {
      why ||= `Could not download ${tag}'s ${NIGHTLY_MANIFEST} and signature with gh`;
      continue;
    }
    if (!manifestIsSigned(manifest.out, signature.out, keys)) {
      why ||= `${tag} is not signed by this app's release key`;
      continue;
    }
    const release = parseNightlyManifest(manifest.out);
    if (release === null || release.tag !== tag) {
      why ||= `${tag} carries a signed ${NIGHTLY_MANIFEST} that is not its own`;
      continue;
    }
    return { release };
  }
  return { why: why || "There is no signed nightly release yet" };
}
