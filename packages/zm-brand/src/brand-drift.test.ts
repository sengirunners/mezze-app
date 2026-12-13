import { describe, expect, it } from "vite-plus/test";

import { hostedDrift } from "./brand-drift.ts";
import { CONNECT_TEXT_FILES } from "./connect-text.ts";

const pinned = CONNECT_TEXT_FILES[0]!;

describe("hostedDrift", () => {
  it("fails a new T3 site link or Connect text, and skips tests and dropped files", () => {
    const report = hostedDrift({
      markedFiles: [
        "apps/server/src/cli/install.ts",
        "apps/web/src/components/NewLink.tsx",
        "apps/web/src/components/NewLink.test.tsx",
        "apps/mobile/ios/Info.plist",
        "apps/marketing-like/drop-me.json",
      ],
      connectTextFiles: [pinned, "apps/web/src/components/NewConnectCard.tsx"],
      dropped: new Set(["apps/marketing-like/drop-me.json"]),
    });
    expect(report.escaped).toEqual([
      "apps/mobile/ios/Info.plist",
      "apps/web/src/components/NewConnectCard.tsx",
      "apps/web/src/components/NewLink.tsx",
    ]);
  });

  it("reports a row or pinned file that stopped naming T3's services", () => {
    const report = hostedDrift({ markedFiles: [], connectTextFiles: [], dropped: new Set() });
    expect(report.stale).toEqual(
      expect.arrayContaining(["apps/server/src/cli/install.ts", pinned]),
    );
  });
});
