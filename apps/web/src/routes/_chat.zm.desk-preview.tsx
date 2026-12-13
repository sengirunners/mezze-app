import { createFileRoute } from "@tanstack/react-router";

import { DeskBlocksPreview } from "../zm/blocks/DeskBlocksPreview";

// The desk block set on fixture data, so it can be seen without zm (zm-7amz.5.5).
export const Route = createFileRoute("/_chat/zm/desk-preview")({
  component: DeskBlocksPreview,
});
