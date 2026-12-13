import type { EnvironmentId } from "@t3tools/contracts";
import { deskTitle } from "@t3tools/zm-client/automationList";
import { buildDeskJobs, deskEmptyText, deskNotes, isDeskSlug } from "@t3tools/zm-client/deskPage";
import { useNavigate } from "@tanstack/react-router";

import { SidebarInset } from "~/components/ui/sidebar";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";

import { PlainLoadError } from "./automationSection";
import { zmAutomationDesk } from "./state";
import { decisionRoute } from "./zmDecisionRoute";
import { ZmDeskView } from "./ZmDeskView";

const NOTHING: ReadonlyArray<never> = [];

/** `/zm/desks/<project>/<slug>`: one desk's jobs, their newest runs and their blocks, from zm. */
export function ZmDeskPage(props: {
  project: string;
  slug: string;
  environmentId?: EnvironmentId | undefined;
}) {
  const { project, slug } = props;
  const primary = usePrimaryEnvironmentId();
  const environmentId = props.environmentId ?? primary;
  const navigate = useNavigate();
  const valid = isDeskSlug(slug);
  const desk = useEnvironmentQuery(
    valid && environmentId !== null
      ? zmAutomationDesk({ environmentId, input: { project, desk: slug } })
      : null,
  );
  const built = desk.data ? buildDeskJobs(desk.data) : null;
  const nowMs = Date.parse(`${useNowMinute()}:00Z`);
  const title = deskTitle(slug);

  if (!valid) {
    return <Message title={title} text="That isn't a desk name." />;
  }
  if (environmentId === null || !desk.data || !built) {
    return (
      <Message title={title}>
        {desk.error ? (
          <PlainLoadError
            sentence="Couldn't read this desk from zm."
            detail={desk.error}
            onRetry={desk.refresh}
          />
        ) : (
          <p className="px-1.5 py-1 text-muted-foreground text-sm" role="status">
            Loading…
          </p>
        )}
      </Message>
    );
  }
  return (
    <ZmDeskView
      title={title}
      subtitle={project}
      jobs={built.jobs}
      asks={NOTHING}
      nowMs={nowMs}
      notes={deskNotes(desk.data, built)}
      emptyText={deskEmptyText(project, slug)}
      onOpenAsk={(askId) => {
        void navigate(decisionRoute(environmentId, askId));
      }}
    />
  );
}

function Message(props: { title: string; text?: string; children?: React.ReactNode }) {
  return (
    <SidebarInset className="h-dvh min-h-0">
      <div className="h-full overflow-y-auto scrollbar-gutter-both pt-safe pr-safe pb-safe pl-safe">
        <main className="mx-auto flex w-full max-w-4xl flex-col gap-4 pb-4">
          <h1 className="px-4 pt-4 font-semibold text-xl ps-14 md:ps-6">{props.title}</h1>
          {props.text === undefined ? null : (
            <p className="px-4 text-muted-foreground text-sm md:px-6">{props.text}</p>
          )}
          {props.children}
        </main>
      </div>
    </SidebarInset>
  );
}
