import { createFileRoute } from "@tanstack/react-router";

import { ZmPhoneDecisions } from "../zm/ZmPhoneDecisions";

export const Route = createFileRoute("/_chat/decisions")({
  component: ZmPhoneDecisions,
});
