import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { CswapAccount } from "@t3tools/zm-client/schema";
import { ArrowLeftRightIcon, CheckIcon } from "lucide-react";
import { useState } from "react";

import { SidebarMenuButton, SidebarMenuItem } from "~/components/ui/sidebar";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";

import { CodexAccountsSection, useCodexAccounts } from "./CodexAccounts";
import { GrokUsageSection, useGrokUsage } from "./GrokUsage";
import { zmCswapAccounts, zmCswapAutoSwitchSet, zmCswapRotationSet, zmCswapSwitch } from "./state";
import { UsageMeter } from "./UsageMeter";

/** Sidebar footer glyph for Claude, ChatGPT and Grok logins; hidden when none has any. */
export function CswapSwitcher() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <CswapSwitcherFor environmentId={environmentId} />;
}

const accountName = (account: CswapAccount) => account.alias ?? account.email;

function CswapSwitcherFor(props: { environmentId: EnvironmentId }) {
  const accounts = useEnvironmentQuery(
    zmCswapAccounts({ environmentId: props.environmentId, input: {} }),
  );
  const canSwitch = useAtomValue(zmCswapSwitch.permissionAtom(props.environmentId));
  const switchTo = useAtomCommand(zmCswapSwitch, "switch Claude account");
  const setAutoSwitch = useAtomCommand(
    zmCswapAutoSwitchSet,
    "turn Claude auto-switching on or off",
  );
  const setRotation = useAtomCommand(zmCswapRotationSet, "change Claude auto-rotation");
  const [switching, setSwitching] = useState<number | null>(null);
  // A requested switch position holds until a refresh newer than the click lands, so it never snaps back.
  const [pending, setPending] = useState<{
    readonly key: "auto" | number;
    readonly value: boolean;
    readonly asOf: number;
  } | null>(null);
  const live = pending !== null && pending.asOf === accounts.dataUpdatedAt ? pending : null;
  const codex = useCodexAccounts(props.environmentId);
  const grok = useGrokUsage(props.environmentId);
  const list = accounts.data?.accounts ?? [];
  const { failure } = accounts;
  const claudeVisible = !(
    (failure !== null && "reason" in failure && failure.reason === "not_installed") ||
    (accounts.data !== null && list.length === 0) ||
    (accounts.data === null && accounts.error === null)
  );
  if (!claudeVisible && !codex.visible && grok.length === 0) return null;
  const active = list.find((account) => account.active);
  const label = claudeVisible
    ? active
      ? `Claude account: ${accountName(active)}`
      : "Claude accounts"
    : codex.visible
      ? "ChatGPT accounts"
      : "Grok accounts";

  const choose = async (account: CswapAccount) => {
    if (account.active || switching !== null) return;
    setSwitching(account.number);
    const result = await switchTo({
      environmentId: props.environmentId,
      input: { number: account.number },
    });
    setSwitching(null);
    if (result._tag === "Success") accounts.refresh();
  };

  const toggleAuto = async (enabled: boolean) => {
    setPending({ key: "auto", value: enabled, asOf: accounts.dataUpdatedAt });
    const result = await setAutoSwitch({ environmentId: props.environmentId, input: { enabled } });
    if (result._tag !== "Success") setPending(null);
    accounts.refresh();
  };

  const toggleRotation = async (account: CswapAccount, inRotation: boolean) => {
    setPending({ key: account.number, value: inRotation, asOf: accounts.dataUpdatedAt });
    const result = await setRotation({
      environmentId: props.environmentId,
      input: { number: account.number, inRotation },
    });
    if (result._tag !== "Success") setPending(null);
    accounts.refresh();
  };
  // Servers that report the toggle also take the rotation command; older ones would refuse it.
  const autoSwitch = accounts.data?.autoSwitch;

  return (
    <SidebarMenuItem className="shrink-0">
      <Popover
        onOpenChange={(open) => {
          if (!open) return;
          accounts.refresh();
          codex.query.refresh();
        }}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <PopoverTrigger render={<SidebarMenuButton aria-label={label} size="icon" />}>
                <ArrowLeftRightIcon />
              </PopoverTrigger>
            }
          />
          <TooltipPopup side="top">{label}</TooltipPopup>
        </Tooltip>
        <PopoverPopup side="top" align="start" className="w-80">
          {claudeVisible ? (
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-2 px-2 pb-1">
                <p className="flex-1 font-medium text-sm">Claude accounts</p>
                {autoSwitch?.state === "on" || autoSwitch?.state === "off" ? (
                  <AutoSwitchToggle
                    checked={live?.key === "auto" ? live.value : autoSwitch.state === "on"}
                    busy={live?.key === "auto"}
                    disabled={!canSwitch || live !== null}
                    onChange={(enabled) => void toggleAuto(enabled)}
                  />
                ) : null}
              </div>
              {accounts.data === null ? (
                <p className="px-2 text-muted-foreground text-xs">{accounts.error}</p>
              ) : (
                <ul className="flex flex-col gap-0.5" aria-label="Claude accounts">
                  {list.map((account) => (
                    <li key={account.number} className="flex items-center gap-1">
                      <AccountRow
                        account={account}
                        busy={switching === account.number}
                        disabled={!canSwitch || switching !== null}
                        onChoose={() => void choose(account)}
                      />
                      {autoSwitch ? (
                        <RotationToggle
                          account={account}
                          checked={live?.key === account.number ? live.value : !account.disabled}
                          disabled={!canSwitch || live !== null}
                          onChange={(inRotation) => void toggleRotation(account, inRotation)}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              <p className="px-2 pt-1 text-muted-foreground text-xs">
                New Claude sessions on this machine use the selected login. Running sessions keep
                theirs until they restart.
              </p>
            </div>
          ) : null}
          {claudeVisible && codex.visible ? <hr className="my-2 border-border" /> : null}
          {codex.visible ? (
            <CodexAccountsSection environmentId={props.environmentId} codex={codex} />
          ) : null}
          {grok.length > 0 ? (
            <>
              {claudeVisible || codex.visible ? <hr className="my-2 border-border" /> : null}
              <GrokUsageSection accounts={grok} />
            </>
          ) : null}
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}

function AutoSwitchToggle(props: {
  checked: boolean;
  busy: boolean;
  disabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-muted-foreground text-xs">
      {props.busy ? <Spinner className="size-3" /> : null}
      Auto-switch
      <Switch
        size="sm"
        checked={props.checked}
        disabled={props.disabled}
        onCheckedChange={props.onChange}
      />
    </label>
  );
}

function RotationToggle(props: {
  account: CswapAccount;
  checked: boolean;
  disabled: boolean;
  onChange: (inRotation: boolean) => void;
}) {
  const label = `${accountName(props.account)} in auto-rotation`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Switch
            size="sm"
            aria-label={label}
            checked={props.checked}
            disabled={props.disabled}
            onCheckedChange={props.onChange}
          />
        }
      />
      <TooltipPopup side="right">In auto-rotation</TooltipPopup>
    </Tooltip>
  );
}

function AccountRow(props: {
  account: CswapAccount;
  busy: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const { account } = props;
  return (
    <button
      type="button"
      aria-current={account.active ? "true" : undefined}
      disabled={props.disabled && !account.active}
      onClick={props.onChoose}
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-1 rounded-md px-2 py-1.5 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        account.active ? "bg-accent" : "hover:bg-accent/60 disabled:opacity-60",
      )}
    >
      <span className="flex items-center gap-2 text-sm">
        <span className="w-4 shrink-0 text-muted-foreground text-xs tabular-nums">
          {account.number}
        </span>
        <span className="min-w-0 flex-1 truncate">{accountName(account)}</span>
        {props.busy ? <Spinner className="size-3.5" /> : null}
        {account.active ? <CheckIcon className="size-3.5 shrink-0" /> : null}
      </span>
      {account.usageStatus === "ok" ? (
        <span className="flex gap-3 pl-6">
          <UsageMeter label="5h" window={account.fiveHour} />
          <UsageMeter label="7d" window={account.sevenDay} />
        </span>
      ) : (
        <span className="pl-6 text-muted-foreground text-xs">
          {account.usageStatus.replaceAll("_", " ")}
        </span>
      )}
      {account.disabled ? (
        <span className="pl-6 text-muted-foreground text-xs">out of auto-rotation</span>
      ) : null}
    </button>
  );
}
