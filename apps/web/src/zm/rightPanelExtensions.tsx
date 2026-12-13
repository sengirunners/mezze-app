import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Blocks, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";

import { type ExtensionSurface } from "./extensionSurface";

export { keyedExtensionId } from "./extensionSurface";
import { zmAgentsSurface } from "./ZmAgentsSurface";
import { zmAutomationsSurface } from "./ZmAutomationsSurface";
import { zmComputeSurface } from "./ZmComputeSurface";
import { zmConnectionsSurface } from "./ZmConnectionsSurface";
import { zmDecisionsSurface } from "./ZmDecisionsSurface";
import { zmHqSurface } from "./hq/ZmHqSurface";
import { zmIssueTab } from "./ZmIssueTab";
import { zmSettingsSurface } from "./settingsDock/ZmSettingsSurface";
import { zmIssuesSurface } from "./ZmIssuesSurface";
import { zmTeamChatSurface } from "./ZmTeamChatSurface";
import { ZmSurfaceBadge } from "./zmSurfaceCounts";
import { SkinPanelFrame } from "./skinStage/SkinBanner";

/**
 * Fork seam: a surface a downstream package adds to the right panel's "Open a surface"
 * menu. Upstream files reach this module only through the seams in ZM-SEAMS.md.
 */
export interface RightPanelExtension {
  /** Persisted in surface ids; never rename. */
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  /** One letter, unused by upstream surfaces (B T F D P L M S). Absent: not in the menu. */
  readonly shortcut?: string;
  /** A keyed tab's title, such as one issue's id. */
  readonly title?: (key: string) => string;
  readonly Content: ComponentType<RightPanelExtensionContentProps>;
}

export interface RightPanelExtensionContentProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  /** Set for a keyed tab (extension id `<id>/<key>`): which record it shows. */
  readonly surfaceKey?: string | undefined;
}

// The left sidebar is for sessions; every zm surface lives in this menu.
// The left sidebar holds sessions; zm's places are these menu rows.
const RIGHT_PANEL_EXTENSIONS: readonly RightPanelExtension[] = [
  zmDecisionsSurface,
  zmIssuesSurface,
  zmAgentsSurface,
  zmComputeSurface,
  zmTeamChatSurface,
  zmAutomationsSurface,
  zmSettingsSurface,
  zmConnectionsSurface,
  zmHqSurface,
  zmIssueTab,
];

const parseExtensionId = (extensionId: string) => {
  const slash = extensionId.indexOf("/");
  return slash === -1
    ? { id: extensionId, key: undefined }
    : { id: extensionId.slice(0, slash), key: extensionId.slice(slash + 1) };
};

// Tabs saved before these rows were folded in (2026-11-16) open their replacement.
const FOLDED: Readonly<Record<string, string>> = {
  "zm-home": "zm-decisions",
  "zm-work": "zm-issues",
  "zm-team": "zm-compute",
};

const findExtension = (extensionId: string) => {
  const { id } = parseExtensionId(extensionId);
  const current = FOLDED[id] ?? id;
  return RIGHT_PANEL_EXTENSIONS.find((extension) => extension.id === current);
};

/** Menu and launcher entries, in the shape RightPanelTabs gives its own surfaces. */
export function extensionSurfaceActions(onOpen: ((extensionId: string) => void) | undefined) {
  if (!onOpen) return [];
  return RIGHT_PANEL_EXTENSIONS.flatMap((extension) =>
    extension.shortcut === undefined
      ? []
      : [
          {
            label: extension.label,
            icon: extension.icon,
            shortcut: extension.shortcut,
            badge: <ZmSurfaceBadge extensionId={extension.id} />,
            available: true,
            disabledReason: "",
            onClick: () => onOpen(extension.id),
          },
        ],
  );
}

export function extensionSurfaceTitle(surface: ExtensionSurface) {
  const extension = findExtension(surface.extensionId);
  const { key } = parseExtensionId(surface.extensionId);
  if (key !== undefined && extension?.title) return extension.title(key);
  return extension?.label ?? "Surface";
}

export function ExtensionSurfaceIcon(props: { surface: ExtensionSurface }) {
  const Icon = findExtension(props.surface.extensionId)?.icon ?? Blocks;
  return <Icon className="size-3 shrink-0" />;
}

export function ExtensionSurfaceContent(
  props: RightPanelExtensionContentProps & { surface: ExtensionSurface },
) {
  const extension = findExtension(props.surface.extensionId);
  if (!extension) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyTitle>Surface unavailable</EmptyTitle>
          <EmptyDescription>This build no longer includes this surface.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const { Content } = extension;
  return (
    <SkinPanelFrame panel={extension.id}>
      <Content
        environmentId={props.environmentId}
        threadRef={props.threadRef}
        visible={props.visible}
        surfaceKey={parseExtensionId(props.surface.extensionId).key}
      />
    </SkinPanelFrame>
  );
}
