import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type ZmKeyGroupView, type ZmKeyView } from "@t3tools/zm-client/keyGroups";
import { useState } from "react";

import { FoldedSettingsSection } from "~/components/settings/FoldedSettingsSection";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "~/components/settings/itemRows";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  zmKeyGroupAdd,
  zmKeyGroupClientKey,
  zmKeyGroupImport,
  zmKeyGroupRemove,
  zmKeyGroupReorder,
  zmKeyGroupSetEnabled,
  zmKeyGroupSetOneShot,
  zmKeyGroups,
} from "./state";
import {
  zmImportSummary,
  zmKeyGroupBaseUrl,
  zmKeyState,
  zmMovedKeyIds,
  zmVisibleGroups,
} from "./zmKeyGroups.logic";

const ENV_FILE = "~/.config/mezze-anthropic.env";

/**
 * Settings > Connections > API key pool (docs/zm/key-groups.md): Anthropic keys served as one pool
 * by this server's proxy. A key's value is typed once and never shown again; the list carries a
 * masked tail only, and the client key reaches the clipboard without being rendered.
 */
export function ZmKeyGroupsSection(props: { environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const atom = zmKeyGroups({ environmentId, input: {} });
  const keyGroups = useEnvironmentQuery(atom);
  const { refresh } = useEnvironmentQueryRefresh(atom);
  const canWrite = useAtomValue(zmKeyGroupAdd.permissionAtom(environmentId));
  const groups = keyGroups.data ? zmVisibleGroups(keyGroups.data) : null;
  const keyCount = groups?.reduce((total, group) => total + group.keys.length, 0) ?? 0;

  return (
    <FoldedSettingsSection
      id="zm-key-groups"
      title="API key pool"
      description="Anthropic API keys shared as one pool, for jobs that call the API directly. You'd open it to add a key, retire one that ran out, or switch on Mezze's one-shot calls."
      summary={groups === null ? null : `${keyCount} ${keyCount === 1 ? "key" : "keys"}`}
    >
      <div className={ITEM_ROW_CLASSNAME}>
        <p className="text-xs text-muted-foreground">
          Your subscription stays the default for every agent session. The pool is only for code
          that calls the Anthropic API directly (evals, one-shot calls, scheduled or farm jobs);
          chat sessions never use it.
        </p>
      </div>
      {groups === null || keyGroups.data === undefined ? (
        <p className="px-4 py-3 text-xs text-muted-foreground" role="status">
          {keyGroups.error ?? "Loading…"}
        </p>
      ) : (
        groups.map((group) => (
          <KeyGroupBlock
            key={group.group}
            environmentId={environmentId}
            view={group}
            port={keyGroups.data!.port}
            canWrite={canWrite}
            onChanged={refresh}
          />
        ))
      )}
    </FoldedSettingsSection>
  );
}

function KeyGroupBlock(props: {
  environmentId: EnvironmentId;
  view: ZmKeyGroupView;
  port: number;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const { environmentId, view, port, canWrite, onChanged } = props;
  const group = view.group;
  const options = { reportFailure: false } as const;
  const add = useAtomCommand(zmKeyGroupAdd, { label: "zm key group add", ...options });
  const remove = useAtomCommand(zmKeyGroupRemove, { label: "zm key group remove", ...options });
  const setEnabled = useAtomCommand(zmKeyGroupSetEnabled, {
    label: "zm key group set enabled",
    ...options,
  });
  const reorder = useAtomCommand(zmKeyGroupReorder, { label: "zm key group reorder", ...options });
  const setOneShot = useAtomCommand(zmKeyGroupSetOneShot, {
    label: "zm key group set one-shot",
    ...options,
  });
  const importKeys = useAtomCommand(zmKeyGroupImport, { label: "zm key group import", ...options });
  const clientKey = useAtomCommand(zmKeyGroupClientKey, {
    label: "zm key group client key",
    ...options,
  });
  const [label, setLabel] = useState("");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Cool-downs are read against the moment the page was opened; the list refetches per visit.
  const [now] = useState(Date.now);

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("client key"),
    timeout: 2000,
    onError: () => setError("Couldn't copy; the browser blocked the clipboard."),
  });

  // The list refetches after every write, failed ones too, so a stale row (a key removed
  // elsewhere, a rejected reorder) corrects itself. Reads of a secret change nothing.
  const run = async <A,>(
    call: () => Promise<AtomCommandResult<A, unknown>>,
    refresh = true,
  ): Promise<A | undefined> => {
    setBusy(true);
    setError(null);
    // `.finally` rather than try/finally, which React Compiler cannot compile.
    const result = await call().finally(() => setBusy(false));
    if (refresh) onChanged();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setError(String(squashAtomCommandFailure(result)));
      return undefined;
    }
    return result.value;
  };

  const onAdd = async () => {
    const added = await run(() =>
      add({ environmentId, input: { group, label: label.trim() || "key", value: value.trim() } }),
    );
    if (added !== undefined) {
      setLabel("");
      setValue("");
      setNote(null);
    }
  };

  const onImport = async () => {
    const result = await run(() => importKeys({ environmentId, input: { group } }));
    if (result !== undefined) setNote(zmImportSummary(result));
  };

  const onCopyClientKey = async () => {
    const result = await run(() => clientKey({ environmentId, input: { group } }), false);
    if (result !== undefined) copyToClipboard(result.clientKey, undefined);
  };

  const disabled = !canWrite || busy;
  return (
    <>
      <div className={ITEM_ROW_CLASSNAME}>
        <div className={ITEM_ROW_INNER_CLASSNAME}>
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-sm font-medium text-foreground">{group}</h3>
            <p className="break-all font-mono text-xs text-muted-foreground">
              {zmKeyGroupBaseUrl(port, group)}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
            <Button size="xs" variant="outline" disabled={disabled} onClick={() => void onImport()}>
              Import from {ENV_FILE}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={disabled || view.keys.length === 0}
              onClick={() => void onCopyClientKey()}
            >
              {isCopied ? "Copied" : "Copy client key"}
            </Button>
          </div>
        </div>
        {note !== null ? <p className="mt-2 text-xs text-muted-foreground">{note}</p> : null}
        {error !== null ? <p className="mt-2 text-xs text-destructive">{error}</p> : null}
      </div>
      <div className={ITEM_ROW_CLASSNAME}>
        <div className={ITEM_ROW_INNER_CLASSNAME}>
          <div className="min-w-0 flex-1 space-y-1">
            <h4 className="text-sm font-medium text-foreground">Use for Mezze's one-shot calls</h4>
            <p className="text-xs text-muted-foreground">
              Off by default. Live-lane suggestions and question reviews then call the API through
              this pool instead of your subscription. Agent sessions never use the pool, and with no
              usable key these calls fall back to your subscription.
            </p>
          </div>
          <Switch
            checked={view.oneShot}
            disabled={disabled || view.keys.length === 0}
            aria-label="Use for Mezze's one-shot calls"
            onCheckedChange={(checked) =>
              void run(() =>
                setOneShot({ environmentId, input: { group, enabled: Boolean(checked) } }),
              )
            }
          />
        </div>
      </div>
      {view.keys.map((key, index) => (
        <KeyRow
          key={key.id}
          keyView={key}
          hint={
            index === 0
              ? "A pool key is one Anthropic API key. Calls use the first one that's ready and move to the next when it runs out. Reorder, disable or remove keys here."
              : undefined
          }
          now={now}
          disabled={disabled}
          canMoveUp={index > 0}
          canMoveDown={index < view.keys.length - 1}
          onToggle={() =>
            void run(() =>
              setEnabled({
                environmentId,
                input: { group, keyId: key.id, enabled: !key.enabled },
              }),
            )
          }
          onRetry={() =>
            void run(() =>
              setEnabled({ environmentId, input: { group, keyId: key.id, enabled: true } }),
            )
          }
          onRemove={() =>
            void run(() => remove({ environmentId, input: { group, keyId: key.id } }))
          }
          onMove={(delta) => {
            const keyIds = zmMovedKeyIds(view.keys, index, delta);
            if (keyIds !== null)
              void run(() => reorder({ environmentId, input: { group, keyIds } }));
          }}
        />
      ))}
      <div className={ITEM_ROW_CLASSNAME}>
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-center"
          onSubmit={(event) => {
            event.preventDefault();
            void onAdd();
          }}
        >
          <Input
            size="sm"
            aria-label="Key label"
            placeholder="Label"
            autoComplete="off"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
          <Input
            size="sm"
            type="password"
            aria-label="Anthropic API key"
            placeholder="sk-ant-…"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <Button size="xs" type="submit" disabled={disabled || value.trim() === ""}>
            Add key
          </Button>
        </form>
      </div>
    </>
  );
}

function KeyRow(props: {
  keyView: ZmKeyView;
  hint: string | undefined;
  now: number;
  disabled: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggle: () => void;
  onRetry: () => void;
  onRemove: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  const { keyView, now, disabled } = props;
  const state = zmKeyState(keyView, now);
  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <h4 className="text-sm font-medium text-foreground">{keyView.label}</h4>
          <p className="text-xs text-muted-foreground">
            <span className="font-mono">{keyView.masked}</span> · {state.label} · {keyView.requests}{" "}
            {keyView.requests === 1 ? "request" : "requests"}
          </p>
          {props.hint ? <p className="text-2xs text-muted-foreground/70">{props.hint}</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || !props.canMoveUp}
            onClick={() => props.onMove(-1)}
          >
            Move up
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={disabled || !props.canMoveDown}
            onClick={() => props.onMove(1)}
          >
            Move down
          </Button>
          {state.kind === "failed" ? (
            <Button size="xs" variant="outline" disabled={disabled} onClick={props.onRetry}>
              Retry
            </Button>
          ) : null}
          <Button size="xs" variant="outline" disabled={disabled} onClick={props.onToggle}>
            {keyView.enabled ? "Disable" : "Enable"}
          </Button>
          <Button
            size="xs"
            variant="destructive-outline"
            disabled={disabled}
            onClick={props.onRemove}
          >
            Remove
          </Button>
        </div>
      </div>
    </div>
  );
}
