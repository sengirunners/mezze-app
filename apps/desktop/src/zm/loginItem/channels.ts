export const Z3_LOGIN_ITEM_GET_CHANNEL = "z3:login-item-get";
export const Z3_LOGIN_ITEM_SET_CHANNEL = "z3:login-item-set";

export interface Z3LoginItemState {
  /** False in dev and on Linux, where it would register the wrong binary or has no API. */
  readonly supported: boolean;
  readonly openAtLogin: boolean;
}

/** `window.z3LoginItem` in the desktop renderer. */
export interface Z3LoginItemBridge {
  readonly get: () => Promise<Z3LoginItemState>;
  readonly set: (openAtLogin: boolean) => Promise<Z3LoginItemState>;
}
