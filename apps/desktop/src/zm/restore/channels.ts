export const Z3_RESTORE_TAKE_CHANNEL = "z3:restore-take";

/** `window.z3Restore` in the desktop renderer. */
export interface Z3RestoreBridge {
  /** True once per launch when Z3 restarted itself (a setting or Restart to Update). */
  readonly take: () => Promise<boolean>;
}
