import { ProviderInstanceId } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Maximize2Icon, PanelRightOpen, Settings2Icon } from "lucide-react";
import type { ComponentType } from "react";

import { ProviderSettingsPanel } from "~/components/settings/ProviderSettingsPanel";
import { ScheduledTasksSettings } from "~/components/settings/ScheduledTasksSettings";
import { validateScheduledTasksSearch } from "~/components/settings/scheduledTasksSettings.logic";
import { SettingsPageContainer } from "~/components/settings/settingsLayout";
import { validateSettingsRouteSearch } from "~/components/settings/settingsScopeNavigation";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "~/components/settings/SettingsScopeContext";
import { SETTINGS_DEVICE_ONLY_PATHS } from "~/components/settings/SettingsScopeSentence";
import {
  SETTINGS_SECTION_LABELS,
  settingsNavGroups,
  type SettingsPath,
} from "~/components/settings/settingsSearch";
import {
  useHasMcpGatewayEnvironment,
  useHasSecretProvidersEnvironment,
} from "~/components/settings/useAvailableSettingsSearchItems";
import { useCloseAppModal } from "~/components/sidebar/mainAppLocation";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { ScrollArea } from "~/components/ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { ZmDockedSettingsPath } from "./dockedSettingsPath";
import type { RightPanelExtension, RightPanelExtensionContentProps } from "../rightPanelExtensions";
import {
  dockZmSettings,
  setDockedZmSettingsHref,
  undockZmSettings,
  useZmSettingsDock,
  zmSettingsDockThread,
  ZM_SETTINGS_SURFACE_ID,
} from "./settingsDock";

const splitHref = (href: string) => {
  const url = new URL(href, "http://z3.invalid");
  return { pathname: url.pathname, search: Object.fromEntries(url.searchParams) };
};

const withSearch = (pathname: string, search: Record<string, string | undefined>) => {
  const params = new URLSearchParams(
    Object.entries(search).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
};

// These two read their route's search, which has no match outside the settings route.
function DockedProviders(props: { search: Record<string, string> }) {
  const { environment, scope } = useSettingsScope();
  if (!environment) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        Connect an environment to set up its providers.
      </p>
    );
  }
  return (
    <ProviderSettingsPanel
      environmentId={environment.environmentId}
      {...(props.search.instanceId
        ? { instanceId: ProviderInstanceId.make(props.search.instanceId) }
        : {})}
      projectIds={
        scope.kind === "project" || scope.kind === "checkout"
          ? scope.members
              .filter((member) => member.environmentId === environment.environmentId)
              .map((member) => member.id)
          : []
      }
      scoped
    />
  );
}

const DOCKED_OVERRIDES: Partial<Record<string, ComponentType<{ search: Record<string, string> }>>> =
  {
    "/settings/providers": DockedProviders,
    "/settings/scheduled-tasks": (props) => (
      <ScheduledTasksSettings {...validateScheduledTasksSearch(props.search)} />
    ),
  };

function DockedSection(props: { pathname: string; search: Record<string, string> }) {
  const router = useRouter();
  const { scope, connectedEnvironments } = useSettingsScope();
  const Override = DOCKED_OVERRIDES[props.pathname];
  const Route = router.looseRoutesById[`/_chat${props.pathname}`]?.options.component as
    | ComponentType
    | undefined;
  const scoped = !SETTINGS_DEVICE_ONLY_PATHS.has(props.pathname);
  if (scoped && scope.kind === "unavailable") {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">{scope.message}</p>
      </SettingsPageContainer>
    );
  }
  if (scoped && scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          Reconnect {scope.label} to change its settings.
        </p>
      </SettingsPageContainer>
    );
  }
  if (Override) return <Override search={props.search} />;
  if (Route) return <Route />;
  return <p className="p-4 text-sm text-muted-foreground">This page is not in this build.</p>;
}

function ZmSettingsContent(props: RightPanelExtensionContentProps) {
  const [dock] = useZmSettingsDock();
  const navigate = useNavigate();
  const { pathname, search } = splitHref(dock.href);
  const label = SETTINGS_SECTION_LABELS[pathname as SettingsPath] ?? "Settings";
  const scopeSearch = validateSettingsRouteSearch(search);
  const navGroups = settingsNavGroups(
    useHasSecretProvidersEnvironment(),
    useHasMcpGatewayEnvironment(),
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1.5">
        <Select
          value={pathname}
          onValueChange={(next) => {
            if (next) setDockedZmSettingsHref(withSearch(next, { ...scopeSearch }));
          }}
        >
          <SelectTrigger size="sm" aria-label="Settings page" className="min-w-0 flex-1">
            <SelectValue>{label}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {navGroups.map((group) => (
              <SelectGroup key={group.paths[0]}>
                {group.heading ? <SelectGroupLabel>{group.heading}</SelectGroupLabel> : null}
                {group.paths.map((path) => (
                  <SelectItem key={path} value={path}>
                    {SETTINGS_SECTION_LABELS[path]}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectPopup>
        </Select>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Open Settings full page"
                onClick={() => {
                  undockZmSettings(props.threadRef, dock.href);
                  void navigate({ href: dock.href });
                }}
              />
            }
          >
            <Maximize2Icon />
          </TooltipTrigger>
          <TooltipPopup>Open full page</TooltipPopup>
        </Tooltip>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <ZmDockedSettingsPath value={pathname}>
          <SettingsScopeProvider
            search={scopeSearch}
            singleEnvironment={
              pathname === "/settings/providers" || pathname === "/settings/secrets"
            }
            onChange={(next) => setDockedZmSettingsHref(withSearch(pathname, { ...next }))}
          >
            <DockedSection key={dock.href} pathname={pathname} search={search} />
          </SettingsScopeProvider>
        </ZmDockedSettingsPath>
      </ScrollArea>
    </div>
  );
}

/** On the full Settings page: move Settings into the thread's right panel. */
export function ZmSettingsDockButton(props: { href: string }) {
  const closeAppModal = useCloseAppModal();
  const available = zmSettingsDockThread() !== null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Dock Settings in the right panel"
            disabled={!available}
            onClick={() => {
              if (dockZmSettings(props.href)) void closeAppModal();
            }}
          />
        }
      >
        <PanelRightOpen />
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {available
          ? "Dock in the right panel, beside the chat"
          : "Open a thread to dock Settings beside it"}
      </TooltipPopup>
    </Tooltip>
  );
}

export const zmSettingsSurface: RightPanelExtension = {
  id: ZM_SETTINGS_SURFACE_ID,
  label: "Settings",
  icon: Settings2Icon,
  shortcut: "G",
  Content: ZmSettingsContent,
};
