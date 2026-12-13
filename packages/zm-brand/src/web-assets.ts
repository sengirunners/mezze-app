// oxlint-disable effecttsgo/node-builtin-import -- build tooling, run before any Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { rebrandText } from "./text.ts";

const ASSETS = NodeURL.fileURLToPath(new URL("../assets/web/", import.meta.url));
const MASTER_ICON = NodeURL.fileURLToPath(
  new URL("../assets/z3-universal-1024.png", import.meta.url),
);
const UPSTREAM_PUBLIC = NodeURL.fileURLToPath(
  new URL("../../../apps/web/public/", import.meta.url),
);

/** The web app's `public/` files that carry T3's mark or name, as Z3 serves them. */
export const Z3_WEB_ASSETS: Readonly<Record<string, () => Buffer | string>> = {
  "favicon.ico": () => NodeFS.readFileSync(NodePath.join(ASSETS, "favicon.ico")),
  "favicon-16x16.png": () => NodeFS.readFileSync(NodePath.join(ASSETS, "favicon-16x16.png")),
  "favicon-32x32.png": () => NodeFS.readFileSync(NodePath.join(ASSETS, "favicon-32x32.png")),
  "apple-touch-icon.png": () => NodeFS.readFileSync(NodePath.join(ASSETS, "apple-touch-icon.png")),
  "manifest.webmanifest": () =>
    rebrandText(
      NodeFS.readFileSync(NodePath.join(UPSTREAM_PUBLIC, "manifest.webmanifest"), "utf8"),
    ),
  // Z3's own files below; the phone's home-screen Decisions app (apps/web/src/zm/ZmPhoneDecisions).
  "z3-icon-1024.png": () => NodeFS.readFileSync(MASTER_ICON),
  "decisions.webmanifest": () =>
    JSON.stringify({
      id: "/decisions",
      name: "Mezze Decisions",
      short_name: "Decisions",
      start_url: "/decisions",
      scope: "/",
      display: "standalone",
      background_color: "#161616",
      theme_color: "#161616",
      icons: [
        { src: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
        { src: "/z3-icon-1024.png", sizes: "1024x1024", type: "image/png", purpose: "any" },
      ],
    }),
};

const Z3_ONLY = new Set(["z3-icon-1024.png", "decisions.webmanifest"]);

/** They claim T3's Apple team and Android app for links to T3's hosted app; Z3 serves neither. */
export const T3_APP_LINK_FILES = [
  ".well-known/apple-app-site-association.json",
  ".well-known/assetlinks.json",
];

/** Overwrites those files in a built web client, after upstream's own brand assets ran. */
export function writeZ3WebAssets(dir: string): void {
  if (!NodeFS.existsSync(dir)) return; // no built web client, nothing to brand
  for (const [name, body] of Object.entries(Z3_WEB_ASSETS)) {
    const target = NodePath.join(dir, name);
    if (NodeFS.existsSync(target) || Z3_ONLY.has(name)) NodeFS.writeFileSync(target, body());
  }
  for (const name of T3_APP_LINK_FILES) NodeFS.rmSync(NodePath.join(dir, name), { force: true });
}
