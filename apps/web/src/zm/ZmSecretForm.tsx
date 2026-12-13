import {
  type SecretTarget,
  type ZmSecretKeyList,
  secretKeyView,
  secretRefusalLine,
} from "@t3tools/zm-client/secretDrop";
import { KeyRound, Send, Server } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";

/**
 * A secret card's action: which machine (and job) gets the value, the key it is sealed to and
 * whether this machine trusts it yet, and the value typed once. The value lives only in this
 * field until the press hands it on; it is never shown, copied, stored or put in the answer.
 */
export function ZmSecretForm(props: {
  target: SecretTarget;
  /** The environment whose zm seals it. */
  sealer: string;
  /** Reaching the sealer would carry the value over the network unencrypted. */
  plainRoute: boolean;
  /** zm's listing of the machine's key; undefined while it is read. */
  keys: ZmSecretKeyList | undefined;
  /** Why the listing could not be read at all. */
  keysError: string | undefined;
  onCheckAgain: () => void;
  /** Approves the card with the value, sealed only to the key shown; resolves false when nothing was held (the value stays typed). */
  onSend:
    | ((value: string, key: { fingerprint: string; trustFirst: boolean }) => Promise<boolean>)
    | undefined;
  sending: boolean;
}) {
  const { target, sealer } = props;
  const [value, setValue] = useState("");
  const [compared, setCompared] = useState<string | null>(null);
  const inputId = useId();
  const view = props.keys
    ? props.keys.refusal
      ? { kind: "refused" as const, refusal: props.keys.refusal }
      : secretKeyView(props.keys.keys, target.machine)
    : undefined;
  const refusal = view?.kind === "refused" ? secretRefusalLine(view.refusal, target.machine) : null;
  const trusted = view?.kind === "ready" && (!view.firstTrust || compared === view.fingerprint);
  const ready =
    view?.kind === "ready" && !props.plainRoute && props.onSend !== undefined && !props.sending;
  const send = async () => {
    if (!ready || !trusted || value === "" || !props.onSend) return;
    const typed = value;
    setValue("");
    const key = { fingerprint: view.fingerprint, trustFirst: view.firstTrust };
    if (!(await props.onSend(typed, key))) setValue(typed);
  };
  return (
    <form
      aria-label={`Send ${target.label} to ${target.machine}`}
      className="flex flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <p className="flex items-center gap-1.5 text-sm">
        <Server aria-hidden className="size-3.5 shrink-0" />
        <span className="break-words">
          Goes to {target.machine}, kept there as {target.label}
          {target.job ? ` (asked for ${target.job}; any job there can pick it up)` : ""}
        </span>
      </p>
      {view === undefined ? (
        <p className="text-muted-foreground text-xs">
          {props.keysError
            ? `Mezze couldn't read ${target.machine}'s key: ${props.keysError}`
            : `Reading ${target.machine}'s key…`}
        </p>
      ) : view.kind === "ready" ? (
        <div className="flex flex-col gap-0.5 text-xs">
          <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
            <KeyRound aria-hidden className="size-3.5 shrink-0" />
            Sealed to its key
            <code className="font-mono text-foreground [overflow-wrap:anywhere]">
              {view.fingerprint}
            </code>
          </p>
          {view.firstTrust ? (
            <label className="flex items-center gap-2 text-muted-foreground">
              <Checkbox
                checked={compared === view.fingerprint}
                disabled={!ready}
                onCheckedChange={(checked) =>
                  setCompared(checked === true ? view.fingerprint : null)
                }
              />
              First secret to {target.machine}: I compared this fingerprint with zm secret keys on{" "}
              {target.machine}, and {sealer} will trust it from now on.
            </label>
          ) : (
            <p className="text-muted-foreground">
              {sealer} already trusts {target.machine}'s key.
            </p>
          )}
        </div>
      ) : null}
      {props.plainRoute ? (
        <div role="alert" className="flex flex-col gap-1 text-sm">
          <p>
            Mezze reaches {sealer} over an unencrypted connection, so the secret would cross the
            network before zm seals it.
          </p>
          <p className="text-muted-foreground text-xs">
            Send it from Mezze on {sealer} itself, or connect to {sealer} over https.
          </p>
        </div>
      ) : null}
      {refusal ? (
        <div role="alert" className="flex flex-col gap-1 text-sm">
          <p>{refusal.line}</p>
          {refusal.next ? <p className="text-muted-foreground text-xs">{refusal.next}</p> : null}
        </div>
      ) : null}
      {props.plainRoute ||
      (view === undefined && props.keysError === undefined) ? null : view?.kind !== "ready" ? (
        <Button size="xs" variant="outline" className="self-start" onClick={props.onCheckAgain}>
          Check again
        </Button>
      ) : (
        <>
          <label htmlFor={inputId} className="font-medium text-xs">
            The secret (zm on {sealer} seals it before it goes to {target.machine})
          </label>
          <Input
            id={inputId}
            size="sm"
            // A CSS-masked text field still exposes its value to screen readers.
            type="password"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            value={value}
            disabled={!ready}
            onChange={(event) => setValue(event.currentTarget.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={!ready || !trusted || value === ""}>
              <Send />
              Send to {target.machine}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}
