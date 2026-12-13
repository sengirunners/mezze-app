/** Z3's root route paths (`zmScreens.ts`); a notification's link must land on one of them. */
export const ZM_PATHS = {
  ZmDecisions: "decisions",
  ZmChat: "chat",
  ZmConversation: "chat/:environmentId/:conversationId",
  ZmNewMessage: "new-message/:environmentId",
  ZmDecision: "decisions/:environmentId/:askId",
  ZmIssue: "issues/:environmentId/:issueId",
  ZmAutomations: "automations/:environmentId",
  ZmDesk: "desks/:environmentId/:project/:slug",
} as const;

const ZM_LINK =
  /^\/(?:decisions(?:\/[^/?#]+\/[^/?#]+)?|issues\/[^/?#]+\/[^/?#]+|chat(?:\/[^/?#]+\/[^/?#]+)?)$/;

/** The app path a Z3 notification opens: a decision card or list, an issue, Team chat or one conversation in it. */
export function zmNotificationDeepLink(data: Record<string, unknown> | null): string | null {
  const deepLink = data?.deepLink;
  return typeof deepLink === "string" && ZM_LINK.test(deepLink) ? deepLink : null;
}

/**
 * The Team chat conversation a root path shows, as a notification's link names it, so that
 * chat's own banner stays quiet while it is open.
 */
export function zmConversationOnScreen(pathname: string): string | null {
  const match = /^\/chat\/([^/?#]+)\/([^/?#]+)$/.exec(pathname);
  if (!match?.[1] || !match[2]) return null;
  const encode = (part: string) => encodeURIComponent(decodeURIComponent(part));
  try {
    return `/chat/${encode(match[1])}/${encode(match[2])}`;
  } catch {
    return null; // a malformed escape is no link a notification carries
  }
}
