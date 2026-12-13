import { useNavigate } from "@tanstack/react-router";
import { ChartNoAxesColumn, HistoryIcon, KeyRound, type LucideIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { usePrimaryEnvironmentId, usePullRequestsSupported } from "../state/environments";
import { useOpenZmSurface } from "./nav/recentThread";
import { zmAgentsSurface } from "./ZmAgentsSurface";
import { zmAutomationsSurface } from "./ZmAutomationsSurface";
import { zmComputeSurface } from "./ZmComputeSurface";
import { zmDecisionsSurface } from "./ZmDecisionsSurface";
import { hqConnected } from "./hq/hqAdapter";
import { zmHqSurface } from "./hq/ZmHqSurface";
import { zmIssuesSurface } from "./ZmIssuesSurface";
import { zmTeamChatSurface } from "./ZmTeamChatSurface";

/** zm surfaces the palette opens in the right panel, with extra search words. */
const SURFACES = [
  { surface: zmDecisionsSurface, terms: ["decisions", "needs you", "asks", "went wrong"] },
  { surface: zmIssuesSurface, terms: ["issues", "work", "stuck"] },
  { surface: zmAgentsSurface, terms: ["agents", "waiting"] },
  { surface: zmComputeSurface, terms: ["compute", "machines", "connections", "ci"] },
  { surface: zmTeamChatSurface, terms: ["team chat", "updates", "people"] },
  { surface: zmAutomationsSurface, terms: ["automations", "jobs"] },
  ...(hqConnected
    ? [
        {
          surface: zmHqSurface,
          terms: ["move hq", "hq status", "swap", "standby", "take over", "failover", "host"],
        },
      ]
    : []),
];

/** Pages that stay pages. */
const PLACES: ReadonlyArray<{
  readonly to: string;
  readonly title: string;
  readonly icon: LucideIcon;
  readonly terms: ReadonlyArray<string>;
}> = [
  {
    to: "/settings/secrets",
    title: "Go to Sign-ins & secrets",
    icon: KeyRound,
    terms: ["sign-ins", "secrets", "github"],
  },
  {
    to: "/pull-requests",
    title: "Go to Pull requests",
    icon: PullRequestGlyph.pullRequest,
    terms: ["pull requests", "prs"],
  },
  {
    to: "/usage",
    title: "Go to Usage",
    icon: ChartNoAxesColumn,
    terms: ["usage", "tokens", "cost"],
  },
];

/**
 * The palette's zm entries: Z3's places, and bringing Claude, Codex and Pi sessions started
 * outside T3 in as threads at any time (zm-eakh.31; onboarding skips ones it already has).
 */
export function useZmPaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const navigate = useNavigate();
  const environmentId = usePrimaryEnvironmentId();
  // As the sidebar row was: only where a server can list pull requests.
  const pullRequests = usePullRequestsSupported();
  const openSurface = useOpenZmSurface();
  const places = [
    ...SURFACES.map(({ surface, terms }): CommandPaletteActionItem => ({
      kind: "action",
      value: `action:zm-open-${surface.id}`,
      searchTerms: ["open", ...terms],
      title: `Open ${surface.label}`,
      icon: <surface.icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openSurface(surface.id);
      },
    })),
    ...PLACES.filter((place) => pullRequests || place.to !== "/pull-requests").map(
      (place): CommandPaletteActionItem => ({
        kind: "action",
        value: `action:zm-go-${place.to}`,
        searchTerms: ["go", ...place.terms],
        title: place.title,
        icon: <place.icon className={ITEM_ICON_CLASS} />,
        run: async () => {
          await navigate({ to: place.to });
        },
      }),
    ),
  ];
  if (environmentId === null) return places;
  return [
    ...places,
    {
      kind: "action",
      value: "action:zm-import-agent-sessions",
      searchTerms: ["import", "sessions", "history", "claude", "codex", "vault", "resume"],
      title: "Import agent sessions",
      description: "Past Claude, Codex and Pi sessions become threads",
      icon: <HistoryIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/welcome", hash: `agents:${environmentId}` });
      },
    },
  ];
}
