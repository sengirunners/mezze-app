import { describe, expect, it } from "vite-plus/test";

import { driftReport, parseSeamsDoc } from "./seams.ts";

const DOC = `
# Seams
<!-- zm-bricks -->
- \`packages/zm-*\`: our packages
- \`apps/web/src/zm/\`
- \`ZM-SEAMS.md\`
<!-- /zm-bricks -->

<!-- zm-seams -->
| File | Anchor | Why |
| --- | --- | --- |
| \`packages/contracts/src/rpc.ts\` | \`...ZM_WS_RPCS,\` | adds zm RPCs |
| \`apps/web/src/rightPanelStore.ts\` | \`openExtension\` | opens a surface |
| \`apps/web/src/rightPanelStore.ts\` | \`\\| ExtensionSurface;\` | adds the kind |
<!-- /zm-seams -->
`;

describe("seam drift", () => {
  it("flags unlisted upstream edits, lost anchors and untouched seams, and ignores bricks", () => {
    const files: Record<string, string> = {
      "packages/contracts/src/rpc.ts": "export const WsRpcGroup = RpcGroup.make(\n  WsA,\n",
      "apps/web/src/rightPanelStore.ts": "  | ExtensionSurface;\nopenExtension: (ref) => {}",
    };
    const report = driftReport({
      doc: parseSeamsDoc(DOC),
      changedFiles: [
        "packages/contracts/src/rpc.ts",
        "packages/zm-client/src/rpc.ts",
        "apps/web/src/zm/state.ts",
        "ZM-SEAMS.md",
        "apps/server/src/ws.ts",
      ],
      readFile: (file) => files[file] ?? null,
    });
    expect(report).toEqual({
      unlisted: ["apps/server/src/ws.ts"],
      lost: [{ file: "packages/contracts/src/rpc.ts", anchor: "...ZM_WS_RPCS," }],
      stale: ["apps/web/src/rightPanelStore.ts"],
    });
  });

  it("refuses a doc without its marked blocks", () => {
    expect(() => parseSeamsDoc("# Seams\n")).toThrow(/zm-bricks/);
  });
});
