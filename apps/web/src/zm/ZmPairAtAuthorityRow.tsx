import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmAccessAuthority, ZmPairMe } from "@t3tools/zm-client/access";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { QrCodeIcon } from "lucide-react";
import { useState } from "react";

import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "~/components/settings/itemRows";
import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { QRCodeSvg } from "~/components/ui/qr-code";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmApproverPairMe } from "./state";

const listed = (items: ReadonlyArray<string>) =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

const expiresAt = (at: string) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const isAre = (items: ReadonlyArray<string>) => (items.length === 1 ? "is" : "are");

function mineText({ authority, mine }: ZmAccessAuthority) {
  if (mine === undefined) {
    return `The approvers above are paired on this machine only; pair your phone at ${authority} to answer these asks from it.`;
  }
  if (mine.active.length > 0) {
    return `${listed(mine.active)} ${isAre(mine.active)} paired there for you, so you can answer these asks from ${mine.active.length === 1 ? "it" : "them"}.`;
  }
  return mine.waiting.length > 0
    ? ""
    : "No phone is paired there for you yet, so you can't answer these asks from one.";
}

/**
 * One machine that decides asks for team projects this one joined. Approvers listed above are
 * paired on this machine's zm only, so a phone answers those asks only once paired there too.
 */
export function ZmPairAtAuthorityRow(props: {
  readonly environmentId: EnvironmentId;
  readonly authority: ZmAccessAuthority;
  /** Held by the parent, which stays mounted while the section is folded. */
  readonly pairing: ZmPairMe | null;
  readonly onPairing: (pairing: ZmPairMe | null) => void;
}) {
  const { environmentId, authority, pairing, onPairing } = props;
  const canPair = useAtomValue(zmApproverPairMe.permissionAtom(environmentId));
  const pairMe = useAtomCommand(zmApproverPairMe, {
    label: "zm approver pair-me",
    reportFailure: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [showWaiting, setShowWaiting] = useState(false);
  const waiting = authority.mine?.waiting ?? [];
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const showCode = async () => {
    if (pairing !== null && Date.parse(pairing.expires) > Date.now()) return;
    onPairing(null);
    setCreating(true);
    setError(null);
    const result = await pairMe({
      environmentId,
      input: { project: authority.projects[0]! },
    });
    setCreating(false);
    if (result._tag === "Success") onPairing(result.value);
    else if (!isAtomCommandInterrupted(result)) {
      setError(String(squashAtomCommandFailure(result)));
    }
  };

  return (
    <div className={ITEM_ROW_CLASSNAME}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="text-sm font-medium text-foreground">
            Asks decided at {authority.authority}
          </h3>
          <p className="text-xs text-muted-foreground">
            Asks for {listed(authority.projects)} are decided on {authority.authority}, not on this
            machine, so a phone must be paired there to answer them. {mineText(authority)}
          </p>
          {waiting.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {waiting.length} {waiting.length === 1 ? "device is" : "devices are"} waiting for
              someone at {authority.authority} to tap Confirm.{" "}
              <button
                type="button"
                aria-expanded={showWaiting}
                className="rounded-sm underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => setShowWaiting((open) => !open)}
              >
                {showWaiting ? "Hide details" : "Show details"}
              </button>
            </p>
          ) : null}
          {showWaiting && waiting.length > 0 ? (
            <p className="break-all font-mono text-2xs text-muted-foreground/80">
              {waiting.join(", ")}
            </p>
          ) : null}
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
          <Popover
            onOpenChange={(open) => {
              if (open) void showCode();
            }}
          >
            <PopoverTrigger render={<Button size="xs" variant="outline" disabled={!canPair} />}>
              <QrCodeIcon />
              {authority.mine?.active.length ? "Pair another phone" : "Pair your phone"}
            </PopoverTrigger>
            <PopoverPopup align="end">
              <div className="flex max-w-64 flex-col items-center gap-3">
                <PopoverTitle>Pair your phone at {authority.authority}</PopoverTitle>
                {pairing ? (
                  <>
                    <div className="rounded-lg bg-white p-1.5">
                      <QRCodeSvg
                        value={pairing.url}
                        size={168}
                        level="M"
                        marginSize={1}
                        title={`Pairing page at ${authority.authority}. Scan to open on your phone`}
                      />
                    </div>
                    <p className="text-center text-xs text-muted-foreground">
                      On your phone, signed in to the tailnet, scan this and add the page to your
                      Home Screen. Code {pairing.code}, works until {expiresAt(pairing.expires)}.
                      {pairing.confirm
                        ? ` Then someone already paired at ${authority.authority} taps Confirm.`
                        : ""}
                    </p>
                    {pairing.note ? (
                      <p className="text-center text-xs text-warning">{pairing.note}</p>
                    ) : null}
                    <Button size="xs" variant="ghost" onClick={() => copyToClipboard(pairing.url)}>
                      {isCopied ? "Copied" : "Copy link"}
                    </Button>
                  </>
                ) : (
                  <p
                    className={error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
                  >
                    {creating ? "Making a code…" : (error ?? "")}
                  </p>
                )}
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      </div>
    </div>
  );
}
