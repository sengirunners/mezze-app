export const Z3_UPDATER_GET_CHANNEL = "z3:updater-get";
export const Z3_UPDATER_SET_AUTO_CHANNEL = "z3:updater-set-auto";
export const Z3_UPDATER_CHECK_CHANNEL = "z3:updater-check";
export const Z3_UPDATER_RESTART_CHANNEL = "z3:updater-restart";
export const Z3_UPDATER_STATE_CHANNEL = "z3:updater-state";
export const Z3_UPDATER_HEALTHY_CHANNEL = "z3:updater-healthy";
export const Z3_UPDATER_RESTART_REQUEST_CHANNEL = "z3:updater-restart-request";

export type Z3UpdaterPhase =
  | "idle"
  | "checking"
  | "building"
  | "up-to-date"
  | "ready"
  | "installing"
  | "failed";

export interface Z3UpdaterState {
  /** False in dev and off macOS: there is no installed bundle to swap. */
  readonly supported: boolean;
  readonly auto: boolean;
  readonly version: string;
  readonly commit: string | null;
  readonly phase: Z3UpdaterPhase;
  /** Epoch ms of the last finished check, or null before the first one. */
  readonly lastCheckAt: number | null;
  /** The built update waiting for a restart. */
  readonly readyCommit: string | null;
  readonly message: string | null;
}

/** `window.z3Updater` in the desktop renderer. */
export interface Z3UpdaterBridge {
  readonly get: () => Promise<Z3UpdaterState>;
  readonly setAuto: (auto: boolean) => Promise<Z3UpdaterState>;
  readonly check: () => Promise<Z3UpdaterState>;
  readonly restart: () => Promise<Z3UpdaterState>;
  readonly onState: (listener: (state: Z3UpdaterState) => void) => () => void;
  /** The app menu's Check for Updates found a ready build: the renderer restarts as its button does. */
  readonly onRestartRequest: (listener: () => void) => () => void;
  /**
   * The renderer drew the app shell and kept it up: only then does this launch count as a good
   * install. A build that crashes on load never calls it, so a pending swap rolls it back.
   */
  readonly reportHealthy: () => Promise<void>;
}
