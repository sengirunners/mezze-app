import type { EnvironmentId } from "@t3tools/contracts";
import type { AutomationItem } from "@t3tools/zm-client/automationList";

import { useProjects } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { zmAutomations } from "./state";

/**
 * Upstream's scheduled tasks joined with their Z3 automation summaries, as the desktop's
 * Automations surface does (apps/web/src/zm/ZmAutomationsSurface.tsx). `items` is null until
 * both have loaded; a task the server has no summary for yet is left out.
 */
export function useAutomationItems(environmentId: EnvironmentId, visible: boolean) {
  const target = { environmentId, input: {} };
  const tasks = useEnvironmentQuery(visible ? serverEnvironment.scheduledTasksLive(target) : null);
  const automations = useEnvironmentQuery(visible ? zmAutomations(target) : null);
  const projects = useProjects();

  let items: AutomationItem[] | null = null;
  if (tasks.data !== null && automations.data !== null) {
    const summaries = new Map(automations.data.automations.map((entry) => [entry.taskId, entry]));
    items = tasks.data.tasks.flatMap((task) => {
      const summary = summaries.get(task.id);
      if (summary === undefined) return [];
      const project = projects.find(
        (entry) => entry.environmentId === environmentId && entry.id === task.projectId,
      );
      return [
        {
          taskId: task.id,
          title: task.title,
          enabled: task.enabled,
          once: task.schedule.type === "once",
          projectName: project?.title ?? "No project",
          blockedByPolicy: task.blockedByPolicy ?? null,
          summary,
        },
      ];
    });
  }

  return {
    items,
    /** The zm read's failure, for zmFailure: an upstream server answers it with no ZmError. */
    automationsFailure: automations.data === null ? automations.failure : null,
    tasksError: tasks.data === null ? tasks.error : null,
    refresh: automations.refresh,
  };
}
