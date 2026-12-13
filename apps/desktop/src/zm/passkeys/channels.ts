export const Z3_PASSKEY_UNAVAILABLE_CHANNEL = "z3:passkey-unavailable";

export interface Z3PasskeyUnavailable {
  /** The browser tab's page, which the default browser can open instead. */
  readonly url: string;
}

/** `window.z3Passkeys` in the desktop renderer. */
export interface Z3PasskeysBridge {
  readonly onUnavailable: (listener: (event: Z3PasskeyUnavailable) => void) => () => void;
}
