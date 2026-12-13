export const decisionRoute = (environmentId: string, askId: string) => ({
  to: "/decisions/$environmentId/$askId" as const,
  params: { environmentId, askId },
});
