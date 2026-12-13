import { createNativeStackScreen } from "@react-navigation/native-stack";

import { pageRoute, sheetRoute } from "../features/layout/route-options";
import {
  ZmChatRouteScreen,
  ZmDecisionRouteScreen,
  ZmDecisionsRouteScreen,
} from "./ZmDecisionRouteScreen";
import { ZmAutomationsRouteScreen } from "./ZmAutomationsRouteScreen";
import { ZmDeskRouteScreen } from "./ZmDeskRouteScreen";
import { ZmConversationRouteScreen, ZmNewMessageRouteScreen } from "./ZmConversationRouteScreen";
import { ZmIssueRouteScreen } from "./ZmIssueRouteScreen";
import { ZM_PATHS } from "./zmNotificationLink";

/**
 * Z3's root routes: what a notification opens, one issue, one Team chat conversation, and one
 * Mac's automations. Spread
 * into the root stack.
 */
export const ZM_ROOT_SCREENS = {
  ZmDecisions: createNativeStackScreen({
    screen: ZmDecisionsRouteScreen,
    linking: ZM_PATHS.ZmDecisions,
    options: pageRoute({ title: "Decisions" }),
  }),
  ZmChat: createNativeStackScreen({
    screen: ZmChatRouteScreen,
    linking: ZM_PATHS.ZmChat,
    options: pageRoute({ title: "Chat" }),
  }),
  ZmConversation: createNativeStackScreen({
    screen: ZmConversationRouteScreen,
    linking: ZM_PATHS.ZmConversation,
    options: pageRoute({ title: "" }),
  }),
  ZmNewMessage: createNativeStackScreen({
    screen: ZmNewMessageRouteScreen,
    linking: ZM_PATHS.ZmNewMessage,
    options: pageRoute({ title: "New message" }),
  }),
  ZmDecision: createNativeStackScreen({
    screen: ZmDecisionRouteScreen,
    linking: ZM_PATHS.ZmDecision,
    options: sheetRoute({ title: "Decision", detent: 0.7, maxDetent: 1, android: "card" }),
  }),
  ZmIssue: createNativeStackScreen({
    screen: ZmIssueRouteScreen,
    linking: ZM_PATHS.ZmIssue,
    options: pageRoute({ title: "" }),
  }),
  ZmAutomations: createNativeStackScreen({
    screen: ZmAutomationsRouteScreen,
    linking: ZM_PATHS.ZmAutomations,
    options: pageRoute({ title: "Automations" }),
  }),
  ZmDesk: createNativeStackScreen({
    screen: ZmDeskRouteScreen,
    linking: ZM_PATHS.ZmDesk,
    options: pageRoute({ title: "" }),
  }),
};
