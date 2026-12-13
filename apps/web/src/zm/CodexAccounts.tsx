import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { CodexAccount } from "@t3tools/zm-client/codexAccounts";
import { CheckIcon, CopyIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  zmCodexAccountAdd,
  zmCodexAccountRemove,
  zmCodexAccountSwitch,
  zmCodexAccounts,
} from "./state";
import { UsageMeter } from "./UsageMeter";

const accountName = (account: CodexAccount) =>
  account.email ?? (account.id === "default" ? "Codex login" : `Account ${account.id}`);

export function useCodexAccounts(environmentId: EnvironmentId) {
  const query = useEnvironmentQuery(zmCodexAccounts({ environmentId, input: {} }));
  const accounts = query.data?.accounts ?? [];
  // Hidden on servers without a Codex login and on servers too old to answer.
  const visible = accounts.some((account) => account.signedIn || account.login !== undefined);
  return { query, accounts, visible };
}

export function CodexAccountsSection(props: {
  environmentId: EnvironmentId;
  codex: ReturnType<typeof useCodexAccounts>;
}) {
  const { query, accounts } = props.codex;
  const canSwitch = useAtomValue(zmCodexAccountSwitch.permissionAtom(props.environmentId));
  const canManage = useAtomValue(zmCodexAccountAdd.permissionAtom(props.environmentId));
  const switchTo = useAtomCommand(zmCodexAccountSwitch, "switch ChatGPT account");
  const add = useAtomCommand(zmCodexAccountAdd, "add ChatGPT account");
  const remove = useAtomCommand(zmCodexAccountRemove, "remove ChatGPT account");
  const [busy, setBusy] = useState<string | null>(null);
  const signingIn = accounts.some((account) => account.login !== undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server while a device-code sign-in waits on the person
  useEffect(() => {
    if (!signingIn) return;
    const timer = setInterval(query.refresh, 4_000);
    return () => clearInterval(timer);
  }, [signingIn, query.refresh]);

  const run = async (key: string, action: () => Promise<{ readonly _tag: string }>) => {
    if (busy !== null) return;
    setBusy(key);
    await action();
    setBusy(null);
    query.refresh();
  };
  const input = (id: string) => ({ environmentId: props.environmentId, input: { id } });

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 px-2 pb-1">
        <p className="flex-1 font-medium text-sm">ChatGPT accounts</p>
        {canManage ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy !== null}
            onClick={() =>
              void run("add", () => add({ environmentId: props.environmentId, input: {} }))
            }
          >
            {busy === "add" ? <Spinner className="size-3" /> : <PlusIcon />}
            Add account
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-0.5" aria-label="ChatGPT accounts">
        {accounts.map((account) => (
          <li key={account.id} className="flex items-start gap-1">
            <CodexAccountRow
              account={account}
              busy={busy === account.id}
              disabled={!canSwitch || busy !== null || !account.signedIn}
              onChoose={() => {
                if (!account.active) void run(account.id, () => switchTo(input(account.id)));
              }}
            />
            {canManage && account.id !== "default" && !account.active ? (
              <RemoveButton
                account={account}
                disabled={busy !== null}
                onRemove={() => void run(`remove:${account.id}`, () => remove(input(account.id)))}
              />
            ) : null}
          </li>
        ))}
      </ul>
      <p className="px-2 pt-1 text-muted-foreground text-xs">
        New Codex sessions Mezze starts use the selected login. Running sessions keep theirs.
      </p>
    </div>
  );
}

function RemoveButton(props: { account: CodexAccount; disabled: boolean; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const pending = props.account.login !== undefined;
  if (confirming || pending) {
    return (
      <Button
        size="xs"
        variant="ghost-destructive"
        disabled={props.disabled}
        onClick={props.onRemove}
        onBlur={() => setConfirming(false)}
      >
        {pending ? "Cancel" : "Remove"}
      </Button>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`Remove ${accountName(props.account)}`}
            disabled={props.disabled}
            onClick={() => setConfirming(true)}
          />
        }
      >
        <XIcon />
      </TooltipTrigger>
      <TooltipPopup side="right">
        Remove this login. Codex sessions still using it will need to sign in again.
      </TooltipPopup>
    </Tooltip>
  );
}

function CodexAccountRow(props: {
  account: CodexAccount;
  busy: boolean;
  disabled: boolean;
  onChoose: () => void;
}) {
  const { account } = props;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-1 rounded-md px-2 py-1.5",
        account.active ? "bg-accent" : undefined,
      )}
    >
      <button
        type="button"
        aria-current={account.active ? "true" : undefined}
        disabled={props.disabled && !account.active}
        onClick={props.onChoose}
        className="flex flex-col gap-1 rounded-sm text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-60"
      >
        <span className="flex items-center gap-2 text-sm">
          <span className="min-w-0 flex-1 truncate">{accountName(account)}</span>
          {props.busy ? <Spinner className="size-3.5" /> : null}
          {account.active ? <CheckIcon className="size-3.5 shrink-0" /> : null}
        </span>
        {account.fiveHour || account.weekly ? (
          <span className="flex gap-3">
            <UsageMeter label="5h" window={account.fiveHour} />
            <UsageMeter label="7d" window={account.weekly} />
          </span>
        ) : account.signedIn && account.usageError ? (
          <span className="text-muted-foreground text-xs">{account.usageError}</span>
        ) : null}
      </button>
      {account.login ? <DeviceLogin login={account.login} /> : null}
    </div>
  );
}

function DeviceLogin(props: { login: NonNullable<CodexAccount["login"]> }) {
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">
        Open{" "}
        <a
          href={props.login.url}
          target="_blank"
          rel="noreferrer"
          className="text-foreground underline"
        >
          {props.login.url.replace(/^https:\/\//, "")}
        </a>{" "}
        and enter this code:
      </span>
      <span className="flex items-center gap-1">
        <code className="font-mono text-sm tracking-wider">{props.login.code}</code>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Copy code"
          onClick={() => void writeTextToClipboard(props.login.code)}
        >
          <CopyIcon />
        </Button>
        <Spinner className="ml-auto size-3" />
      </span>
    </div>
  );
}
