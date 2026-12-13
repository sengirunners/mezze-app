import * as NodeModule from "node:module";
import { describe, expect, it } from "vite-plus/test";

import { extractAgentNotificationDeepLink } from "../features/agent-awareness/notificationPayload";
import { ZM_PATHS, zmConversationOnScreen } from "./zmNotificationLink";

const requireFromNative = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
);
const { getPathFromState, getStateFromPath } = requireFromNative("@react-navigation/core") as {
  readonly getPathFromState: typeof import("@react-navigation/native").getPathFromState;
  readonly getStateFromPath: typeof import("@react-navigation/native").getStateFromPath;
};

const response = (data: Record<string, unknown>) => ({
  notification: { request: { identifier: "n1", content: { data } } },
});

describe("Mezze notification taps", () => {
  it.each([
    ["/decisions/env-1/01ASK", "/decisions/env-1/01ASK"],
    ["/decisions", "/decisions"],
    ["/decisions/env-1", null],
    ["/decisions/env-1/01ASK?x=1", null],
    ["/issues/env-1/zm-abc.1", "/issues/env-1/zm-abc.1"],
    ["/issues/env-1", null],
    ["/chat", "/chat"],
    ["/chat/x", null],
    ["/chat/env-1/human%3Abea", "/chat/env-1/human%3Abea"],
    ["/chat/env-1/human%3Abea/x", null],
    ["//evil.example/decisions", null],
  ])("opens %j as %j", (deepLink, expected) => {
    expect(extractAgentNotificationDeepLink(response({ deepLink }))).toBe(expected);
  });
});

describe("Mezze notification links open their screen", () => {
  it.each([
    ["/chat", { name: "ZmChat" }],
    [
      "/chat/env-1/human%3Abea",
      { name: "ZmConversation", params: { environmentId: "env-1", conversationId: "human:bea" } },
    ],
    [
      "/issues/env-1/zm-abc.1",
      { name: "ZmIssue", params: { environmentId: "env-1", issueId: "zm-abc.1" } },
    ],
  ])("%s opens %j", (deepLink, route) => {
    expect(getStateFromPath(deepLink, { screens: ZM_PATHS })?.routes.at(-1)).toMatchObject(route);
  });
});

describe("the Team chat conversation on screen", () => {
  it("matches a direct note's link while that chat is open, and nothing else", () => {
    const link = "/chat/env-1/human%3Abea";
    const open = getPathFromState(getStateFromPath(link, { screens: ZM_PATHS })!, {
      screens: ZM_PATHS,
    });
    expect(zmConversationOnScreen(open)).toBe(link);
    expect(zmConversationOnScreen("/chat")).toBeNull();
    expect(zmConversationOnScreen("/threads/env-1/t1")).toBeNull();
  });
});
