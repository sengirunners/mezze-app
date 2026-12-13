// oxlint-disable effecttsgo/node-builtin-import -- imported first in the Electron main, before any config is read.
// Defaults Z3's own home and port, and turns off T3's updater and telemetry, through the env
// knobs the desktop already reads. Explicit values (dev-runner, a user's shell) still win.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { Z3 } from "./index.ts";

process.env.T3CODE_HOME ??= NodePath.join(NodeOS.homedir(), Z3.homeDirName);
process.env.T3CODE_PORT ??= String(Z3.port);
process.env.T3CODE_TELEMETRY_ENABLED = "false";
process.env.T3CODE_DISABLE_AUTO_UPDATE = "1";
