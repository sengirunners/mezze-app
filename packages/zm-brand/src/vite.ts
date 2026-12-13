import type { Plugin } from "vite-plus";

import { loadRepoEnv } from "../../../scripts/lib/public-config.ts";
import { BrandEdits } from "./brand-map.ts";
import { identityDefine } from "./build.ts";
import { rebrandSource } from "./source.ts";
import { isBrandedFile, rebrandText } from "./text.ts";
import { writeZ3WebAssets, Z3_WEB_ASSETS } from "./web-assets.ts";

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

/**
 * Z3 branding for the web app: this build's identity (src/identity.ts), visible "T3" text in
 * workspace source (src/text.ts rules), the page title and splash, and the favicons and manifest,
 * in dev and in builds.
 */
export function z3BrandVitePlugin(): Plugin {
  return {
    name: "z3-brand",
    enforce: "pre",
    // Upstream's tests assert upstream's text.
    apply: () => process.env.VITEST === undefined,
    config: () => ({ define: identityDefine(loadRepoEnv()) }),
    transform: {
      filter: { id: { include: SOURCE_FILE, exclude: /node_modules/ } },
      handler(code, id) {
        const file = id.split("?", 1)[0]!;
        if (!SOURCE_FILE.test(file) || !isBrandedFile(file)) return null;
        const edits = new BrandEdits();
        const next = rebrandSource(code, file, undefined, edits.record);
        return next === null ? null : { code: next, map: edits.moduleMap(file, code, next) };
      },
    },
    transformIndexHtml(html) {
      return html.replace(
        /(<title>|alt="|aria-label=")([^<"]*)/g,
        (_, open: string, text: string) => `${open}${rebrandText(text)}`,
      );
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const asset = Z3_WEB_ASSETS[request.url?.split("?", 1)[0]?.slice(1) ?? ""];
        if (!asset) return next();
        const body = asset();
        if (typeof body === "string")
          response.setHeader("Content-Type", "application/manifest+json");
        response.end(body);
      });
    },
    writeBundle(options) {
      if (options.dir) writeZ3WebAssets(options.dir);
    },
  };
}
