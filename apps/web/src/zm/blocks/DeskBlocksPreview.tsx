import { deskTitle } from "@t3tools/zm-client/automationList";

import { ZmDeskView } from "../ZmDeskView";
import { DESK_FIXTURE_ASKS, DESK_FIXTURE_JOBS, DESK_FIXTURE_NOW } from "./deskFixtures";

/** The desk page on fixture data, so it can be seen without zm. Open at `/zm/desk-preview`. */
export function DeskBlocksPreview() {
  return (
    <ZmDeskView
      title={deskTitle("sengi-marketing")}
      subtitle="Fixture data"
      jobs={DESK_FIXTURE_JOBS}
      asks={DESK_FIXTURE_ASKS}
      nowMs={DESK_FIXTURE_NOW}
      notes={[]}
      emptyText=""
      onOpenAsk={() => undefined}
    />
  );
}
