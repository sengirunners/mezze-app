import { type SignInReason, signInLine } from "@t3tools/zm-client/decisions";
import { RefreshCw, UserRound } from "lucide-react";

import { Button } from "~/components/ui/button";

/**
 * Shown in place of a choice Z3 can't sign yet (zm SPEC 16 "Key approvers"): why, and a button
 * that opens the account chip's sheet, the one place a sign-in code shows.
 */
export function ZmSignInRow(props: {
  /** The machine whose Z3 holds the key, as the person names it. */
  readonly host: string;
  readonly machine: string | undefined;
  readonly reason: SignInReason;
  /** What the key is for, when it is not a choice that runs a command (a held card's release). */
  readonly line?: ((reason: SignInReason) => string) | undefined;
  /** Z3 couldn't read its key: say so rather than offer a sign-in it may not need. */
  readonly readError: string | null;
  readonly onCheck: () => void;
  readonly onSignIn: () => void;
}) {
  const unread = props.readError !== null;
  return (
    <div
      className="flex flex-col gap-1.5 rounded-md border border-warning/50 bg-warning/4 px-2 py-1.5 text-sm"
      role="note"
    >
      <p>
        {unread
          ? `${props.line ? "This needs a signed answer" : "This choice runs a command"}, so it waits for Mezze's key on ${props.host}, which Mezze can't read right now.`
          : (props.line?.(props.reason) ?? signInLine(props.machine, props.reason))}
      </p>
      {unread ? (
        <>
          <p className="text-muted-foreground text-xs">{props.readError}</p>
          <Button size="xs" variant="ghost" className="self-start" onClick={props.onCheck}>
            <RefreshCw />
            Try again
          </Button>
        </>
      ) : (
        <Button size="xs" variant="outline" className="self-start" onClick={props.onSignIn}>
          <UserRound />
          Sign in with GitHub
        </Button>
      )}
    </div>
  );
}
