import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Switch } from "~/components/ui/switch";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/state/query";

interface LoginItemState {
  readonly supported: boolean;
  readonly openAtLogin: boolean;
}

/** `window.z3LoginItem`, exposed by `apps/desktop/src/zm/loginItem/preload.ts`. */
interface LoginItemBridge {
  readonly get: () => Promise<LoginItemState>;
  readonly set: (openAtLogin: boolean) => Promise<LoginItemState>;
}

class LoginItemLoadError extends Schema.TaggedError<LoginItemLoadError>()("LoginItemLoadError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Could not read Open at login.";
  }
}

const loginItemBridge = (): LoginItemBridge | null =>
  typeof window === "undefined"
    ? null
    : ((window as unknown as { z3LoginItem?: LoginItemBridge }).z3LoginItem ?? null);

const loginItemStateAtom = Atom.make(
  Effect.tryPromise({
    try: () => loginItemBridge()?.get() ?? Promise.resolve(null),
    catch: (cause) => new LoginItemLoadError({ cause }),
  }),
).pipe(
  // Re-read on mount: the user can also change it in System Settings > Login Items.
  Atom.swr({ staleTime: 0, revalidateOnMount: true }),
  Atom.withLabel("z3:login-item"),
);

export function ZmOpenAtLoginRow() {
  const bridge = loginItemBridge();
  const query = useEnvironmentQuery(bridge ? loginItemStateAtom : null);
  const [pending, setPending] = useState(false);
  const state = query.data;
  if (!bridge || !state?.supported) return null;

  const change = (openAtLogin: boolean) => {
    setPending(true);
    void bridge
      .set(openAtLogin)
      .then(() => appAtomRegistry.refresh(loginItemStateAtom))
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not change Open at login",
            description: error instanceof Error ? error.message : "Something went wrong.",
          }),
        );
      })
      .finally(() => setPending(false));
  };

  return (
    <SettingsRow
      title="Open at login"
      description="Start Mezze when you log in, so asks and mail reach you."
      control={
        <Switch
          checked={state.openAtLogin}
          disabled={pending}
          onCheckedChange={(checked) => change(Boolean(checked))}
          aria-label="Open at login"
        />
      }
    />
  );
}
