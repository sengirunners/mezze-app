import type { ScopedThreadRef } from "@t3tools/contracts";
import { isIssueId } from "@t3tools/zm-client/teamChat";
import type { ReactNode } from "react";

import { useEnvironmentQuery } from "~/state/query";

import { zmProjects } from "../state";
import { openIssueTab } from "../ZmIssueLine";

/**
 * An issue id in a chat message: opens its issue in a tab beside the thread when the thread's
 * server has zm and the id is one of its projects'; plain text otherwise.
 */
export function ZmIssueIdLink(props: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef | undefined;
  readonly children: ReactNode;
}) {
  const { id, threadRef } = props;
  const projects = useEnvironmentQuery(
    threadRef ? zmProjects({ environmentId: threadRef.environmentId, input: {} }) : null,
  ).data;
  const prefixes = projects?.map((project) => project.slug) ?? [];
  if (threadRef === undefined || !isIssueId(id, prefixes)) return props.children;
  return (
    <a
      href={`#${id}`}
      onClick={(event) => {
        event.preventDefault();
        openIssueTab(threadRef, id);
      }}
    >
      {props.children}
    </a>
  );
}
