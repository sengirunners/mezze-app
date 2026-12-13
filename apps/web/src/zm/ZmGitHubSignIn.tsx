import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { ZmProblem } from "@t3tools/zm-client/schema";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { useAtomCommand } from "~/state/use-atom-command";

import { zmGitHubStart, zmGitHubWait } from "./state";

const failed: ZmProblem = { message: "Sign-in didn't finish. Try again.", action: "retry" };

type SignIn =
  | { readonly step: "idle" }
  | { readonly step: "starting" }
  | { readonly step: "waiting"; readonly code: string; readonly url: string }
  | {
      readonly step: "linked";
      readonly github: string;
      /** Z3's key now answers as `github` at the project's authority. */
      readonly key: boolean;
      /** The authority's zm has no key sign-in yet: this only linked GitHub. */
      readonly keyless: string | undefined;
    }
  | { readonly step: "problem"; readonly problem: ZmProblem };

const openInBrowser = (url: string) => {
  void readLocalApi()
    ?.shell.openExternal(url)
    .catch(() => undefined);
};

/**
 * One button that signs in with GitHub through the device flow zm's authority runs: it opens
 * GitHub, copies the code, and finishes on its own once the person approves. In Z3 the sign-in
 * also binds Z3's key at that authority, so its cards answer as that account.
 */
export function ZmGitHubSignIn(props: {
  environmentId: EnvironmentId;
  /** A project of the asks waiting; its authority runs the sign-in. */
  project: string;
  /** This Mac's own `gh` login: a suggestion only; the link still goes through GitHub's approval. */
  suggestion?: string | undefined;
  /** What the idle row says; null for none (the row around it says why). */
  prompt?: string | null | undefined;
  /**
   * `boundKey`: the sign-in also bound Z3's key there, so signed choices answer now; `keyless`:
   * the machine whose zm only linked GitHub, too old to take the key.
   */
  onLinked: (
    github: string,
    result: { readonly boundKey: boolean; readonly keyless: string | undefined },
  ) => void;
  /** While a code is showing: the sheet around it stays open until it finishes or is cancelled. */
  onWaiting?: ((waiting: boolean) => void) | undefined;
  /** False inside a sheet that already frames it. */
  framed?: boolean | undefined;
}) {
  const framed = props.framed ?? true;
  const start = useAtomCommand(zmGitHubStart, {
    label: "start GitHub sign-in",
    reportFailure: false,
  });
  const wait = useAtomCommand(zmGitHubWait, {
    label: "finish GitHub sign-in",
    reportFailure: false,
  });
  const allowed = useAtomValue(zmGitHubStart.permissionAtom(props.environmentId));
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: namedClipboardTarget("GitHub code"),
    timeout: 0,
  });
  const [state, setState] = useState<SignIn>({ step: "idle" });
  // Bumped on cancel and unmount, so a wait in flight stops polling.
  const run = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the sign-in's long poll when the panel unmounts
  useEffect(() => () => void run.current++, []);

  if (!allowed) return null;

  const signIn = async () => {
    const mine = ++run.current;
    setState({ step: "starting" });
    await runSignIn(mine);
    if (run.current === mine) props.onWaiting?.(false);
  };

  const runSignIn = async (mine: number) => {
    const started = await start({
      environmentId: props.environmentId,
      input: { project: props.project },
    });
    if (run.current !== mine) return;
    if (started._tag !== "Success" || started.value._tag === "refused") {
      setState({
        step: "problem",
        problem:
          started._tag === "Success" && started.value._tag === "refused"
            ? started.value.problem
            : failed,
      });
      return;
    }
    const { login, userCode, verificationUri, bindsKey, authority } = started.value;
    copyToClipboard(userCode, undefined);
    openInBrowser(verificationUri);
    setState({ step: "waiting", code: userCode, url: verificationUri });
    props.onWaiting?.(true);
    while (run.current === mine) {
      const outcome = await wait({ environmentId: props.environmentId, input: { login } });
      if (run.current !== mine) return;
      if (outcome._tag !== "Success") {
        setState({ step: "problem", problem: failed });
        return;
      }
      if (outcome.value._tag === "linked") {
        const keyless = bindsKey === false ? (authority ?? "the project's authority") : undefined;
        setState({
          step: "linked",
          github: outcome.value.github,
          key: outcome.value.key !== undefined,
          keyless,
        });
        props.onLinked(outcome.value.github, {
          boundKey: outcome.value.key !== undefined,
          keyless,
        });
        return;
      }
      if (outcome.value._tag === "refused") {
        setState({ step: "problem", problem: outcome.value.problem });
        return;
      }
    }
  };

  const cancel = () => {
    run.current++;
    setState({ step: "idle" });
    props.onWaiting?.(false);
  };

  if (state.step === "linked") {
    return (
      <p className="flex items-center gap-2 px-1 text-muted-foreground text-xs">
        <Check className="size-3.5 text-success" />
        Signed in with GitHub as {state.github}.
        {state.key ? " Mezze now answers as this account." : null}
        {state.keyless
          ? ` zm on ${state.keyless} can't take Mezze's key yet, so a choice that runs something is answered on your phone.`
          : null}
        {props.suggestion && props.suggestion.toLowerCase() !== state.github.toLowerCase()
          ? ` This Mac's GitHub is ${props.suggestion}, so this is a different account.`
          : null}
      </p>
    );
  }

  if (state.step === "waiting") {
    return (
      <div className={cn("flex flex-col gap-3 text-sm", framed && "rounded-lg border bg-card p-3")}>
        <p>
          {isCopied
            ? "Your code is copied. Paste it on the GitHub page that just opened, then approve."
            : "Enter this code on the GitHub page that just opened, then approve."}
        </p>
        <div className="flex items-center gap-2">
          <span className="font-mono font-semibold text-2xl tracking-widest select-all">
            {state.code}
          </span>
          <Button
            size="xs"
            variant="ghost"
            aria-label="Copy code"
            onClick={() => copyToClipboard(state.code, undefined)}
          >
            {isCopied ? <Check /> : <Copy />}
            {isCopied ? "Copied" : "Copy"}
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <span className="flex flex-1 items-center gap-2 text-muted-foreground text-xs">
            <Spinner className="size-3.5" />
            Waiting for GitHub…
          </span>
          <Button size="xs" variant="ghost" onClick={() => openInBrowser(state.url)}>
            <ExternalLink />
            Open GitHub
          </Button>
          <Button size="xs" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-2 text-sm", framed && "rounded-lg border bg-card p-3")}>
      {state.step === "problem" ? (
        <ZmProblemNote problem={state.problem} />
      ) : props.prompt === null ? null : (
        <p>
          {props.prompt ?? "Sign in with GitHub to decide these asks."}
          {props.suggestion ? ` This Mac's GitHub is ${props.suggestion}. Link it?` : null}
        </p>
      )}
      <Button
        size="sm"
        className="self-start"
        disabled={state.step === "starting"}
        onClick={() => void signIn()}
      >
        {state.step === "starting" ? <Spinner /> : null}
        {state.step === "problem" ? "Try again" : "Sign in with GitHub"}
      </Button>
    </div>
  );
}

/** One plain sentence; zm's own words only behind Details. */
export function ZmProblemNote(props: { problem: ZmProblem; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm">{props.problem.message}</p>
      {props.children}
      {props.problem.detail ? (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer select-none">Details</summary>
          <p className="mt-1 break-words">{props.problem.detail}</p>
        </details>
      ) : null}
    </div>
  );
}
