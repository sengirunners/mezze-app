import type { EnvironmentId } from "@t3tools/contracts";
import { answerVia, type AnswerVia } from "@t3tools/zm-client/decisions";

import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { zmOwner } from "./state";

/**
 * Where an owner's answer to an ask the tab lists goes (zm-khzu): the device's own environment
 * holds the owner's zm and key, so it comes first whenever it exists, then the tab's. Offline or
 * failing to read, it still counts as one that can't say yet: the card keeps its choices and a
 * failed send names it, rather than falling to the tab's zm when that is someone else's.
 */
export function useAnswerRouting(input: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<string>;
  readonly visible: boolean;
  /** `refusedKey`s zm turned down as not the owner's. */
  readonly refused: ReadonlyArray<string>;
}) {
  const reading = input.visible && input.projects.length > 0;
  const owners = useEnvironmentQuery(
    reading
      ? zmOwner({ environmentId: input.environmentId, input: { projects: input.projects } })
      : null,
  );
  const listingEnvironment = useEnvironment(input.environmentId);
  const primary = useEnvironment(usePrimaryEnvironmentId());
  const home = primary && primary.environmentId !== input.environmentId ? primary : null;
  const connected = home?.connection.phase === "connected";
  const homeOwners = useEnvironmentQuery(
    reading && home && connected
      ? zmOwner({ environmentId: home.environmentId, input: { projects: input.projects } })
      : null,
  );
  const listing: AnswerVia<EnvironmentId> = {
    environmentId: input.environmentId,
    label: listingEnvironment?.label ?? "this environment",
    owners: owners.data?.projects ?? (owners.error === null ? undefined : null),
  };
  const candidates: ReadonlyArray<AnswerVia<EnvironmentId>> = home
    ? [
        {
          environmentId: home.environmentId,
          label: home.label,
          owners: connected ? homeOwners.data?.projects : undefined,
        },
        listing,
      ]
    : [listing];
  return {
    /** The tab's own owner read: its approvals page and the phone page's link. */
    owners,
    listing,
    /** The owner read of the environment a sign-in runs on: its `localGithub` is that Mac's. */
    ownersAt: (environmentId: EnvironmentId) =>
      home && environmentId === home.environmentId ? homeOwners : owners,
    routeOf: (project: string | undefined) => answerVia(project, candidates, input.refused),
    refresh: () => {
      owners.refresh();
      homeOwners.refresh();
    },
  };
}
