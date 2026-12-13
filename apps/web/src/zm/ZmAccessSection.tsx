import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmPairMe } from "@t3tools/zm-client/access";
import { useState } from "react";

import { FoldedSettingsSection } from "~/components/settings/FoldedSettingsSection";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "~/components/settings/itemRows";
import { Button } from "~/components/ui/button";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

import { ZmPairAtAuthorityRow } from "./ZmPairAtAuthorityRow";
import { zmAccess, zmAccessRevoke } from "./state";
import { type ZmAccessRow, zmAccessRows } from "./zmAccess.logic";

/**
 * Settings > Connections > Access: who can reach this environment's zm, beside T3's own clients.
 * zm keeps each list; revoking here runs the same zm command the CLI would.
 */
export function ZmAccessSection(props: { environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const atom = zmAccess({ environmentId, input: {} });
  const access = useEnvironmentQuery(atom);
  const { refresh } = useEnvironmentQueryRefresh(atom);
  const canRevoke = useAtomValue(zmAccessRevoke.permissionAtom(environmentId));
  const revoke = useAtomCommand(zmAccessRevoke, {
    label: "zm access revoke",
    reportFailure: false,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Phone pairing codes by authority, kept while Settings is open: zm issues a new code for the
  // same phone only after the last one expires.
  const [pairings, setPairings] = useState<Readonly<Record<string, ZmPairMe | null>>>({});
  // Ages ("used 2 hours ago") as of opening the page; the list is read once per visit too.
  const [now] = useState(Date.now);
  const listed = access.data ? zmAccessRows(access.data, now) : null;

  const onRevoke = async (row: ZmAccessRow) => {
    setBusy(row.key);
    setError(null);
    const result = await revoke({ environmentId, input: row.revoke });
    setBusy(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setError(String(squashAtomCommandFailure(result)));
      return;
    }
    refresh();
  };

  return (
    <FoldedSettingsSection
      id="zm-access"
      title="zm access"
      summary={listed?.summary ?? null}
      description="Who and what can use this machine's zm, the team's task and message hub: people, runner machines, phones that approve asks, and invites. Open it to cut off one you don't use any more."
    >
      {error !== null ? (
        <div className={ITEM_ROW_CLASSNAME}>
          <p className="text-xs text-destructive">{error}</p>
        </div>
      ) : null}
      {listed === null ? (
        <p className="px-4 py-3 text-xs text-muted-foreground" role="status">
          {access.error ?? "Loading…"}
        </p>
      ) : listed.rows.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          No zm tokens, approvers or open invites on this machine.
        </p>
      ) : (
        listed.rows.map((row) => (
          <div key={row.key} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1">
                <h3 className="text-sm font-medium text-foreground">{row.title}</h3>
                <p className="text-xs text-muted-foreground">{row.detail}</p>
                {row.hint ? <p className="text-2xs text-muted-foreground/70">{row.hint}</p> : null}
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canRevoke || busy !== null}
                  onClick={() => void onRevoke(row)}
                >
                  {busy === row.key ? "Removing…" : row.action}
                </Button>
              </div>
            </div>
          </div>
        ))
      )}
      {access.data?.authorities.map((authority) => (
        <ZmPairAtAuthorityRow
          key={authority.authority}
          environmentId={environmentId}
          authority={authority}
          pairing={pairings[authority.authority] ?? null}
          onPairing={(pairing) =>
            setPairings((current) => ({ ...current, [authority.authority]: pairing }))
          }
        />
      ))}
    </FoldedSettingsSection>
  );
}
