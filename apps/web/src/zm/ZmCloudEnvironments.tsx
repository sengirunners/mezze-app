import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CLOUD_ENVIRONMENT_NAME,
  CLOUD_ENVIRONMENT_NAME_RULE,
  cloudAccountMismatchWords,
  cloudEnvironmentSlug,
  cloudListingFailure,
  cloudProductLabel,
  type ZmCloudEnvironmentListed,
  type ZmCloudEnvironmentDiscovered,
  type ZmCloudEnvironmentList,
} from "@t3tools/zm-client/automations";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  zmCloudEnvironmentAdd,
  zmCloudEnvironmentCapture,
  zmCloudEnvironmentDiscover,
  zmCloudEnvironmentRelabel,
  zmCloudEnvironmentRemove,
  zmCloudEnvironments,
} from "./state";

/** The server's own login, which a Select item cannot hold as null. */
const SERVER_LOGIN = "";

type Adapter = ZmCloudEnvironmentList["adapters"][number];

/** What the add form says, per product: whose account, and how an environment's id is found. */
interface AdapterWords {
  readonly account: string;
  readonly serverLogin: string;
  readonly idPlaceholder: string;
  readonly discover: string;
  readonly noneFound: string;
  readonly help: string | null;
}

const WORDS: Readonly<Record<string, AdapterWords>> = {
  "claude-cloud": {
    account: "Claude account",
    serverLogin: "This server's Claude login",
    idPlaceholder: "Environment id (empty: the account's default)",
    discover: "List this account's environments",
    noneFound: "This account has no cloud environments yet. Set them up at https://claude.ai/code.",
    help: "Listing starts Claude Code as that account for a moment, and needs a project folder it trusts. If it cannot list, type an id, or in a terminal signed in to that account run claude, type /remote-env and pick the environment, then press Capture.",
  },
  "codex-cloud": {
    account: "ChatGPT account",
    serverLogin: "This server's Codex login",
    idPlaceholder: "Environment id",
    discover: "List this account's environments",
    noneFound:
      "This account has no Codex cloud environments yet. Make one at https://chatgpt.com/codex, then list again.",
    help: "Codex cloud runs as a ChatGPT sign-in in that account's Codex, and always in a named environment. Listing offers every environment the account has; if one is missing, type its id, which codex cloud in a terminal shows when you browse environments.",
  },
};

const wordsFor = (adapter: Adapter): AdapterWords =>
  WORDS[adapter.target] ?? {
    account: "Account",
    serverLogin: "This server's login",
    idPlaceholder: adapter.needsEnvironmentId ? "Environment id" : "Environment id (optional)",
    discover: "List this account's environments",
    noneFound: "This account has no environments yet.",
    help: null,
  };

const productOf = (adapter: Adapter) => adapter.product ?? cloudProductLabel(adapter.target);
type Offered = ZmCloudEnvironmentDiscovered["environments"][number];

/**
 * Automations > Cloud environments (docs/zm/cloud-runs.md): the names automation files
 * (`target: cloud:<name>`) and agents (cloud_run_launch) send cloud runs to.
 */
export function ZmCloudEnvironments(props: {
  environmentId: EnvironmentId;
  /** Opens a new automation file whose runs go to `cloud:<name>`. */
  onNewAutomation: (name: string) => void;
}) {
  const { environmentId } = props;
  const atom = zmCloudEnvironments({ environmentId, input: {} });
  const list = useEnvironmentQuery(atom);
  const { refresh } = useEnvironmentQueryRefresh(atom);
  const canWrite = useAtomValue(zmCloudEnvironmentAdd.permissionAtom(environmentId));
  if (!list.data) {
    return (
      <li className="px-1.5 py-1 text-muted-foreground text-xs" role="status">
        {list.error ?? "Loading…"}
      </li>
    );
  }
  const { adapters } = list.data;
  return (
    <>
      {list.data.environments.length === 0 ? (
        <li className="px-1.5 py-1 text-muted-foreground text-xs">
          None yet. Without one, Claude cloud runs go to the server's Claude login and its default
          environment; Codex cloud runs need one added here.
        </li>
      ) : (
        list.data.environments.map((environment) => (
          <EnvironmentRow
            key={environment.name}
            environmentId={environmentId}
            environment={environment}
            adapters={list.data!.adapters}
            canWrite={canWrite}
            onChanged={refresh}
            onNewAutomation={() => props.onNewAutomation(environment.name)}
          />
        ))
      )}
      {adapters.length > 0 && canWrite ? (
        <AddEnvironment environmentId={environmentId} adapters={adapters} onChanged={refresh} />
      ) : null}
    </>
  );
}

const loginLabel = (adapters: ReadonlyArray<Adapter>, environment: ZmCloudEnvironmentListed) => {
  const adapter = adapters.find((entry) => entry.target === environment.adapter);
  if (environment.login === null) {
    return adapter === undefined ? "This server's login" : wordsFor(adapter).serverLogin;
  }
  return (
    adapter?.logins.find((login) => login.id === environment.login)?.label ?? environment.login
  );
};

/** Runs the write, refreshes the list (a failed write may still mean it changed elsewhere). */
function useWrite(onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async <A,>(
    call: () => Promise<AtomCommandResult<A, unknown>>,
    refresh = true,
    /** Takes the failure's message in place of `error`, for one that has a place of its own. */
    onFailure?: (message: string) => void,
  ) => {
    setBusy(true);
    setError(null);
    // `.finally` rather than try/finally, which React Compiler cannot compile.
    const result = await call().finally(() => setBusy(false));
    if (refresh) onChanged();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message = error instanceof Error ? error.message : String(error);
        if (onFailure === undefined) setError(message);
        else onFailure(message);
      }
      return undefined;
    }
    return result.value;
  };
  return { busy, error, run };
}

function EnvironmentRow(props: {
  environmentId: EnvironmentId;
  environment: ZmCloudEnvironmentListed;
  adapters: ReadonlyArray<Adapter>;
  canWrite: boolean;
  onChanged: () => void;
  onNewAutomation: () => void;
}) {
  const { environmentId, environment } = props;
  const options = { reportFailure: false } as const;
  const relabel = useAtomCommand(zmCloudEnvironmentRelabel, {
    label: "zm cloud environment relabel",
    ...options,
  });
  const remove = useAtomCommand(zmCloudEnvironmentRemove, {
    label: "zm cloud environment remove",
    ...options,
  });
  const write = useWrite(props.onChanged);
  const [label, setLabel] = useState<string | null>(null);
  // Tasks that name it fail at their next run, so removing takes a second press.
  const [confirming, setConfirming] = useState(false);
  const onRename = async () => {
    if (label === null) return;
    const done = await write.run(() =>
      relabel({ environmentId, input: { name: environment.name, label } }),
    );
    if (done !== undefined) setLabel(null);
  };
  return (
    <li className="flex flex-col gap-1 px-1.5 py-1 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        {label === null ? (
          <span className="min-w-0 truncate font-medium">{environment.label}</span>
        ) : (
          <Input
            size="compact"
            aria-label={`Label for ${environment.name}`}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void onRename();
              if (event.key === "Escape") setLabel(null);
            }}
          />
        )}
        <code className="shrink-0 text-muted-foreground text-xs">cloud:{environment.name}</code>
        {props.canWrite ? (
          <div className="ml-auto flex shrink-0 gap-1">
            <Button size="xs" variant="ghost" onClick={props.onNewAutomation}>
              New automation
            </Button>
            {label === null ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={write.busy}
                onClick={() => setLabel(environment.label)}
              >
                Rename
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={write.busy}
                onClick={() => void onRename()}
              >
                Save
              </Button>
            )}
            {confirming ? (
              <Button
                size="xs"
                variant="destructive-outline"
                disabled={write.busy}
                onClick={() =>
                  void write.run(() => remove({ environmentId, input: { name: environment.name } }))
                }
              >
                Confirm remove
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={write.busy}
                onClick={() => setConfirming(true)}
              >
                Remove
              </Button>
            )}
          </div>
        ) : null}
      </div>
      {confirming ? (
        <p className="text-muted-foreground text-xs">
          Automations with target cloud:{environment.name} will fail at their next run.
        </p>
      ) : null}
      <p className="min-w-0 truncate text-muted-foreground text-xs">
        {cloudProductLabel(environment.adapter)} · {loginLabel(props.adapters, environment)} ·{" "}
        {environment.account ? `${environment.account.label} · ` : ""}
        {environment.environmentId ?? "the account's default environment"}
      </p>
      {environment.account?.matches === false ? (
        <p className="text-destructive text-xs">
          {cloudAccountMismatchWords({
            environment: environment.label,
            recorded: environment.account.label,
            now: environment.account.now ?? "another account",
          })}
        </p>
      ) : null}
      {write.error !== null ? <p className="text-destructive text-xs">{write.error}</p> : null}
    </li>
  );
}

function AddEnvironment(props: {
  environmentId: EnvironmentId;
  adapters: ReadonlyArray<Adapter>;
  onChanged: () => void;
}) {
  const { environmentId, adapters } = props;
  const [target, setTarget] = useState(adapters[0]!.target);
  const adapter = adapters.find((entry) => entry.target === target) ?? adapters[0]!;
  const words = wordsFor(adapter);
  const options = { reportFailure: false } as const;
  const add = useAtomCommand(zmCloudEnvironmentAdd, {
    label: "zm cloud environment add",
    ...options,
  });
  const capture = useAtomCommand(zmCloudEnvironmentCapture, {
    label: "zm cloud environment capture",
    ...options,
  });
  const discover = useAtomCommand(zmCloudEnvironmentDiscover, {
    label: "zm cloud environment discover",
    ...options,
  });
  const write = useWrite(props.onChanged);
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [login, setLogin] = useState(SERVER_LOGIN);
  const [id, setId] = useState("");
  // What the account's /remote-env picker offered; null until asked, and again when the account changes.
  const [offered, setOffered] = useState<ReadonlyArray<Offered> | null>(null);
  const loginOrNull = login === SERVER_LOGIN ? null : login;
  // Said while it is typed, not when Add is pressed.
  const nameProblem = name.trim() !== "" && !CLOUD_ENVIRONMENT_NAME.test(name.trim());
  const slug = cloudEnvironmentSlug(name);
  // Reading the picker takes seconds; the button says so while it does.
  const [listing, setListing] = useState(false);
  // Why the last listing failed; the form stays usable, so an id can still be typed or captured.
  const [listFailure, setListFailure] = useState<ReturnType<typeof cloudListingFailure> | null>(
    null,
  );
  const onDiscover = async () => {
    setListing(true);
    setListFailure(null);
    const found = await write
      .run(
        () => discover({ environmentId, input: { adapter: adapter.target, login: loginOrNull } }),
        false,
        (message) => setListFailure(cloudListingFailure(message)),
      )
      .finally(() => setListing(false));
    if (found !== undefined) setOffered(found.environments);
  };
  // What the last pick filled in, so a later pick or an account change replaces only that.
  const [filled, setFilled] = useState<{ name: string; label: string; id: string } | null>(null);
  const onPick = (picked: Offered) => {
    const nextName =
      name.trim() === "" || name === filled?.name ? cloudEnvironmentSlug(picked.name) : name;
    const nextLabel = label === "" || label === filled?.label ? picked.name : label;
    setId(picked.environmentId);
    setName(nextName);
    setLabel(nextLabel);
    setFilled({ name: nextName, label: nextLabel, id: picked.environmentId });
  };
  const onTargetChange = (next: string) => {
    // An id and an account are one product's: what was typed for another product goes with it.
    setTarget(next);
    setLogin(SERVER_LOGIN);
    setOffered(null);
    setListFailure(null);
    setId("");
    setFilled(null);
  };
  const onLoginChange = (next: string) => {
    setLogin(next);
    setOffered(null);
    setListFailure(null);
    // An id is one account's: what a pick filled in is cleared with it, what was typed stays.
    if (filled !== null) {
      if (id === filled.id) setId("");
      if (name === filled.name) setName("");
      if (label === filled.label) setLabel("");
      setFilled(null);
    }
  };
  const onCapture = async () => {
    const captured = await write.run(
      () => capture({ environmentId, input: { adapter: adapter.target, login: loginOrNull } }),
      false,
    );
    if (captured !== undefined) setId(captured.environmentId);
  };
  const onAdd = async () => {
    const added = await write.run(() =>
      add({
        environmentId,
        input: {
          name: name.trim(),
          label,
          adapter: adapter.target,
          login: loginOrNull,
          environmentId: id.trim() || null,
        },
      }),
    );
    if (added === undefined) return;
    setName("");
    setLabel("");
    setId("");
  };
  return (
    <li className="flex flex-col gap-1.5 px-1.5 pt-2 pb-1 text-xs">
      <span className="font-medium text-sm">Add a {productOf(adapter)} environment</span>
      {adapters.length > 1 ? (
        <Select
          value={adapter.target}
          disabled={listing}
          onValueChange={(next) => {
            if (typeof next === "string") onTargetChange(next);
          }}
        >
          <SelectTrigger size="xs" aria-label="Runs on">
            <SelectValue>{productOf(adapter)}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {adapters.map((entry) => (
              <SelectItem key={entry.target} value={entry.target}>
                {productOf(entry)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      <div className="grid grid-cols-2 gap-1.5">
        <Input
          size="compact"
          aria-label="Name"
          placeholder="Name, e.g. team-pool"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Input
          size="compact"
          aria-label="Label"
          placeholder="Label (optional)"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      </div>
      {nameProblem ? (
        <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
          <span>{CLOUD_ENVIRONMENT_NAME_RULE}</span>
          {slug !== "" && slug !== name.trim() ? (
            <Button size="xs" variant="outline" onClick={() => setName(slug)}>
              Use {slug}
            </Button>
          ) : null}
        </p>
      ) : null}
      <Select
        value={login}
        disabled={listing}
        onValueChange={(next) => onLoginChange(typeof next === "string" ? next : SERVER_LOGIN)}
      >
        <SelectTrigger size="xs" aria-label={words.account}>
          <SelectValue>
            {adapter.logins.find((entry) => entry.id === login)?.label ?? words.serverLogin}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          <SelectItem value={SERVER_LOGIN}>{words.serverLogin}</SelectItem>
          {adapter.logins.map((entry) => (
            <SelectItem key={entry.id} value={entry.id}>
              {entry.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {adapter.discovers ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={write.busy}
              onClick={() => void onDiscover()}
            >
              {listing ? "Reading…" : words.discover}
            </Button>
            {offered !== null && offered.length > 0 ? (
              <Select
                value={id}
                onValueChange={(next) => {
                  const picked = offered.find((entry) => entry.environmentId === next);
                  if (picked !== undefined) onPick(picked);
                }}
              >
                <SelectTrigger size="xs" aria-label="Environment">
                  <SelectValue>
                    {offered.find((entry) => entry.environmentId === id)?.name ?? "Pick one"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {offered.map((entry) => (
                    <SelectItem key={entry.environmentId} value={entry.environmentId}>
                      {entry.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
          </div>
          {offered !== null && offered.length === 0 ? (
            <p className="text-muted-foreground">{words.noneFound}</p>
          ) : null}
          {listFailure === null ? null : (
            <div className="flex min-w-0 flex-col gap-1" role="alert">
              {listFailure.screen === null ? (
                <p className="text-destructive">{listFailure.reason}</p>
              ) : (
                <>
                  <p className="text-destructive">
                    Could not read the list on this version of Claude Code. Type the environment's
                    id below{adapter.captures ? ", or press Capture" : ""}.
                  </p>
                  <details className="min-w-0 text-muted-foreground">
                    <summary className="cursor-pointer select-none">What it showed</summary>
                    <p className="mt-1 break-words">{listFailure.reason}</p>
                    <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono">
                      {listFailure.screen}
                    </pre>
                  </details>
                </>
              )}
            </div>
          )}
        </div>
      ) : null}
      <div className="flex items-center gap-1.5">
        <Input
          size="compact"
          aria-label="Environment id"
          placeholder={words.idPlaceholder}
          value={id}
          onChange={(event) => setId(event.target.value)}
        />
        {adapter.captures ? (
          <Button
            size="xs"
            variant="outline"
            disabled={write.busy}
            onClick={() => void onCapture()}
          >
            Capture
          </Button>
        ) : null}
      </div>
      {words.help === null ? null : <p className="text-muted-foreground">{words.help}</p>}
      <div className="flex items-center gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={
            write.busy ||
            name.trim() === "" ||
            nameProblem ||
            (adapter.needsEnvironmentId === true && !id.trim())
          }
          onClick={() => void onAdd()}
        >
          Add
        </Button>
        {write.error !== null ? <span className="text-destructive">{write.error}</span> : null}
      </div>
    </li>
  );
}
