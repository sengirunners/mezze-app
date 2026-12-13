import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { createFileRoute } from "@tanstack/react-router";

import { ZmDeskPage } from "../zm/ZmDeskPage";

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);

// A desk's jobs, runs and blocks from zm (zm-7amz.5.8); the same link for everyone in the project.
export const Route = createFileRoute("/_chat/zm/desks/$project/$slug")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): { environmentId?: EnvironmentId | undefined } => ({
    environmentId: Option.getOrUndefined(decodeEnvironmentId(raw.environmentId)),
  }),
  component: function ZmDeskRoute() {
    const { project, slug } = Route.useParams();
    const { environmentId } = Route.useSearch();
    return <ZmDeskPage environmentId={environmentId} project={project} slug={slug} />;
  },
});
