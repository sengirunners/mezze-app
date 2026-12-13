import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ReactElement } from "react";

import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "~/components/ui/preview-card";
import { useEnvironmentQuery } from "~/state/query";

import { zmIssue } from "./state";
import { STATUS_LABELS } from "./zmIssues.logic";

/** One peek card per list; each row is a trigger carrying its issue id. */
export type IssuePeekHandle = PreviewCardPrimitive.Handle<string>;

export const createIssuePeek = (): IssuePeekHandle => PreviewCardPrimitive.createHandle<string>();

export function IssuePeekTrigger(props: {
  readonly handle: IssuePeekHandle;
  readonly id: string;
  readonly trigger: ReactElement;
}) {
  return (
    <PreviewCardTrigger
      handle={props.handle}
      payload={props.id}
      render={props.trigger}
      delay={500}
      closeDelay={120}
    />
  );
}

/**
 * The list's peek card: hovering a row shows the issue's text. Focus never opens it (arrowing
 * through the list would cover the page being read), nor does the row already shown.
 */
export function ZmIssuePeek(props: {
  readonly handle: IssuePeekHandle;
  readonly environmentId: EnvironmentId;
}) {
  return (
    <PreviewCard
      handle={props.handle}
      onOpenChange={(open, details) => {
        if (
          open &&
          (details.reason === "trigger-focus" ||
            details.trigger?.getAttribute("aria-current") === "true")
        ) {
          details.cancel();
        }
      }}
    >
      {({ payload }) =>
        payload === undefined ? null : (
          <PreviewCardPopup side="left" align="start" className="w-96 max-w-[calc(100vw-2rem)]">
            <PeekBody environmentId={props.environmentId} id={payload} />
          </PreviewCardPopup>
        )
      }
    </PreviewCard>
  );
}

function PeekBody(props: { readonly environmentId: EnvironmentId; readonly id: string }) {
  const detail = useEnvironmentQuery(
    zmIssue({ environmentId: props.environmentId, input: { id: props.id } }),
  ).data;
  const issue = detail?.issue;
  return (
    <div className="flex flex-col gap-1.5 p-3">
      <p className="flex items-center gap-2 text-muted-foreground text-xs">
        <span className="font-mono">{props.id}</span>
        {issue ? <span>{STATUS_LABELS[issue.status] ?? issue.status}</span> : null}
        {detail?.holder ? <span className="truncate">{detail.holder}</span> : null}
      </p>
      {issue ? <p className="font-medium text-sm leading-snug">{issue.title}</p> : null}
      {issue?.description ? (
        <p className="line-clamp-6 whitespace-pre-wrap text-muted-foreground text-xs leading-relaxed">
          {issue.description}
        </p>
      ) : null}
    </div>
  );
}
