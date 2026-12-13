import { EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { ZmPhoneDecisions } from "../zm/ZmPhoneDecisions";

export const Route = createFileRoute("/_chat/decisions_/$environmentId/$askId")({
  component: function DecisionPage() {
    const { environmentId, askId } = Route.useParams();
    return <ZmPhoneDecisions environmentId={EnvironmentId.make(environmentId)} askId={askId} />;
  },
});
