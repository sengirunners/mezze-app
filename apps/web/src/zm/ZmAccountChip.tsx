import type { EnvironmentId } from "@t3tools/contracts";
import { type AccountChip, accountLines, SIGN_IN_CODE_WARNING } from "@t3tools/zm-client/decisions";
import * as Schema from "effect/Schema";
import { CircleAlert, RefreshCw, UserRound } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { formatRelativeTimeLabel } from "~/timestampFormat";

import { ZmGitHubSignIn } from "./ZmGitHubSignIn";

/** Key sets the person marked as all theirs, newest first (`AccountChip.keySet`). */
const KnownKeys = Schema.Array(Schema.String);

const loginOf = (chip: AccountChip) =>
  chip.kind === "signed-in" || chip.kind === "replaced" || chip.kind === "ended"
    ? chip.login
    : chip.kind === "linked"
      ? chip.login
      : undefined;

/** GitHub's own avatar for a login the authority reported; a plain icon when it can't load. */
function Avatar(props: { login: string | undefined; muted: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!props.login || failed === props.login) {
    return <UserRound aria-hidden className="size-4 text-muted-foreground" />;
  }
  return (
    <img
      alt=""
      src={`https://github.com/${encodeURIComponent(props.login)}.png?size=40`}
      className={cn("size-5 rounded-full bg-muted", props.muted && "opacity-50 grayscale")}
      onError={() => setFailed(props.login ?? null)}
    />
  );
}

/**
 * Whom Z3 answers as, pinned bottom right of Decisions: the signed-in GitHub account, or why it
 * can't answer. Its sheet is the only place a sign-in code shows (zm SPEC 16 "Key approvers").
 */
export function ZmAccountChip(props: {
  /** Where the sign-in runs: the environment that answers this list's cards. */
  readonly environmentId: EnvironmentId;
  /** A project of the cards waiting; its authority runs the sign-in. None: no sign-in offered. */
  readonly project: string | undefined;
  readonly chip: AccountChip;
  /** This Mac's own `gh` login, offered as a suggestion only. */
  readonly suggestion: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** A sign-in code is showing: the sheet stays open and its sign-in stays where it is. */
  readonly waiting: boolean;
  readonly onWaiting: (waiting: boolean) => void;
  readonly onSignedIn: (
    github: string,
    result: { readonly boundKey: boolean; readonly keyless: string | undefined },
  ) => void;
  readonly onRetry: () => void;
}) {
  const [needsNewer, setNeedsNewer] = useState<string | undefined>(undefined);
  const [knownKeys, setKnownKeys] = useLocalStorage("zm:decisions:known-keys", [], KnownKeys);
  const { chip } = props;
  const offersSignIn =
    props.project !== undefined && chip.kind !== "reading" && chip.kind !== "unread";
  const lines = accountLines(chip, (iso) => formatRelativeTimeLabel(iso), {
    needsNewer,
    canSignIn: offersSignIn,
    knownKeys,
  });
  const login = loginOf(chip);
  const signedIn = chip.kind === "signed-in";
  const warn = lines.alarm || chip.kind === "replaced";
  return (
    <Popover
      open={props.open}
      onOpenChange={(open) => {
        // A code that is still showing keeps the sheet open; with no sign-in shown, nothing holds it.
        if (!open && props.waiting && offersSignIn) return;
        props.onOpenChange(open);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant={warn ? "warning-outline" : "outline"}
            aria-label={`Deciding as: ${lines.label}`}
          />
        }
        data-zm-account-chip
      >
        {chip.kind === "reading" ? (
          <Spinner className="size-3.5" />
        ) : warn ? (
          <CircleAlert />
        ) : (
          <Avatar login={login} muted={!signedIn} />
        )}
        <span className="max-w-40 truncate">{lines.label}</span>
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" width="md">
        <div className="flex flex-col gap-3 text-sm">
          <div className="flex items-center gap-2">
            <Avatar login={login} muted={!signedIn} />
            <PopoverTitle>
              {signedIn && login ? `Deciding as @${login}` : "Who decides here"}
            </PopoverTitle>
          </div>
          <p className={cn(warn ? "text-warning-foreground" : "text-muted-foreground")}>
            {lines.line}
          </p>
          {chip.kind === "signed-in" && lines.alarm ? (
            <Button
              size="xs"
              variant="ghost"
              className="self-start"
              onClick={() => setKnownKeys([chip.keySet, ...knownKeys].slice(0, 20))}
            >
              They're all mine
            </Button>
          ) : null}
          {chip.kind === "unread" ? (
            <>
              {chip.error ? <p className="text-muted-foreground text-xs">{chip.error}</p> : null}
              <Button size="xs" variant="ghost" className="self-start" onClick={props.onRetry}>
                <RefreshCw />
                Try again
              </Button>
            </>
          ) : null}
          {offersSignIn && props.project ? (
            <p className="text-muted-foreground text-xs">{SIGN_IN_CODE_WARNING}</p>
          ) : null}
          {offersSignIn && props.project ? (
            <ZmGitHubSignIn
              environmentId={props.environmentId}
              project={props.project}
              suggestion={signedIn ? undefined : props.suggestion}
              prompt={
                signedIn
                  ? "Signed in on another account? Sign in again to switch."
                  : props.suggestion
                    ? ""
                    : null
              }
              framed={false}
              onWaiting={props.onWaiting}
              onLinked={(github, result) => {
                setNeedsNewer(result.keyless);
                props.onSignedIn(github, result);
              }}
            />
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
