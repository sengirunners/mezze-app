// Check for Updates… on a Z3 build: T3's feed is off (bd zm-4xd5), so the menu drives the local-build
// updater instead of telling the user updates are unavailable.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ElectronDialog from "../../electron/ElectronDialog.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import { Z3_UPDATER_RESTART_REQUEST_CHANNEL } from "./channels.ts";
import { shortCommit } from "./decide.ts";
import * as Engine from "./engine.ts";

/** True when this install can update itself through the Z3 updater (packaged macOS app). */
export const z3UpdaterSupported = Effect.sync(() => Engine.readState().supported);

/**
 * Only the window sees whether an agent turn is running, so the menu asks it to restart; it asks
 * the person first, naming any turns a restart would stop (zmUpdater.ts). A window still loading has no
 * listener yet: the dialog points to the sidebar instead.
 */
const offerRestart = Effect.fn("z3.updater.menu.offerRestart")(function* () {
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const main = yield* desktopWindow.revealOrCreateMain.pipe(Effect.option);
  if (Option.isSome(main) && !main.value.webContents.isLoading()) {
    main.value.webContents.send(Z3_UPDATER_RESTART_REQUEST_CHANNEL);
    return;
  }
  const dialog = yield* ElectronDialog.ElectronDialog;
  const state = Engine.readState();
  const commit = state.readyCommit ? ` (${shortCommit(state.readyCommit)})` : "";
  yield* dialog.showMessageBox({
    type: "info",
    title: "Update ready",
    message: `A new version of Mezze${commit} is ready.`,
    detail:
      "Press Restart to update in the sidebar once the window opens. It tells you first if agent turns are running.",
    buttons: ["OK"],
  });
});

const reportResult = Effect.fn("z3.updater.menu.reportResult")(function* () {
  const dialog = yield* ElectronDialog.ElectronDialog;
  const state = Engine.readState();
  if (state.phase === "ready") return yield* offerRestart();
  if (state.phase === "failed") {
    yield* dialog.showMessageBox({
      type: "warning",
      title: "Update failed",
      message: "Mezze could not update.",
      detail: state.message ?? "An unknown error occurred. Please try again later.",
      buttons: ["OK"],
    });
    return;
  }
  // Already told by checkFromMenu: a build that outlived the last launch is still running.
  if (state.phase === "building") return;
  yield* dialog.showMessageBox({
    type: "info",
    title: "You're up to date!",
    message: `Mezze ${state.version} is the newest version.`,
    ...(state.message ? { detail: state.message } : {}),
    buttons: ["OK"],
  });
});

let inFlight = false;

/**
 * Checks fork main. When a new build is needed it says so at once (a build takes minutes), then
 * offers a restart when the build is ready. A second click while one runs does nothing.
 */
export const checkFromMenu = Effect.gen(function* () {
  if (Engine.readState().phase === "ready") return yield* offerRestart();
  if (inFlight) return;
  inFlight = true;
  yield* Effect.gen(function* () {
    const dialog = yield* ElectronDialog.ElectronDialog;
    let settled = false;
    const done = Engine.check().finally(() => {
      settled = true;
    });
    // Wait out the quick part (clone, fetch, decide); a build keeps running after this.
    while (!settled && Engine.readState().phase === "checking") {
      yield* Effect.sleep("500 millis");
    }
    // A leftover build makes check() return at once: let it settle so we can tell the cases apart.
    if (!settled) yield* Effect.sleep("100 millis");
    const state = Engine.readState();
    if (state.phase === "building" && settled) {
      // A build from before the last restart: this launch does not follow it.
      yield* dialog.showMessageBox({
        type: "info",
        title: "Update in progress",
        message: "Mezze is still building an update.",
        detail: "Choose Check for Updates again in a few minutes.",
        buttons: ["OK"],
      });
      return;
    }
    if (state.phase === "building") {
      const commit = state.message ? ` ${state.message}` : "";
      yield* dialog.showMessageBox({
        type: "info",
        title: "Update found",
        message: "A new version of Mezze is being built.",
        detail: `This takes a few minutes.${commit} Mezze will ask to restart when it's ready.`,
        buttons: ["OK"],
      });
    }
    yield* Effect.promise(() => done);
    yield* reportResult();
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        inFlight = false;
      }),
    ),
  );
}).pipe(Effect.withSpan("z3.updater.menu.check"));
