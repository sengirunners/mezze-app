export const Z3_SKIN_ICON_SET_CHANNEL = "z3:skin-icon-set";

/** `window.z3SkinIcon` in the desktop renderer. */
export interface Z3SkinIconBridge {
  /** A PNG data URL paints the dock icon; null puts the app's own icon back. */
  readonly set: (png: string | null) => Promise<void>;
}
