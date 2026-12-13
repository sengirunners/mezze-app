// Scripts the updater writes beside its state, embedded so the bundled main carries them.

/**
 * The end of build.sh and fetch.sh: unpacks the zip in `$ZIP`, checks it holds exactly one app
 * with this app's identity, and stages it as `$DIR/staged` for `$COMMIT`.
 */
const STAGE_ZIP = `# Z3_UPDATER_NODE: the app's own binary, run as node, for a Mac that has none (fetch.sh).
# ELECTRON_NO_ASAR: Electron's fs otherwise opens the built app.asar as a folder, and verify fails.
run_node() {
  if [ -n "\${Z3_UPDATER_NODE:-}" ]; then ELECTRON_RUN_AS_NODE=1 ELECTRON_NO_ASAR=1 "$Z3_UPDATER_NODE" "$@"; else node "$@"; fi
}
rm -rf "$DIR/staged.tmp"
mkdir -p "$DIR/staged.tmp"
ditto -x -k "$ZIP" "$DIR/staged.tmp"
set -- "$DIR/staged.tmp"/*.app
if [ "$#" -ne 1 ] || [ ! -d "$1/Contents/MacOS" ]; then echo "The build did not make exactly one app."; exit 1; fi
run_node "$DIR/verify-build.cjs" "$1" "$DIR/build-identity.json"
printf '%s\\n' "$COMMIT" > "$DIR/staged.tmp/commit"
rm -rf "$DIR/staged"
mv "$DIR/staged.tmp" "$DIR/staged"
echo "Staged $COMMIT"
`;

/**
 * `fetch.sh <dir> <repo> <tag> <asset> <sha256> <commit>`: downloads a nightly's zip from the
 * private release (through gh, as the person who runs Z3), checks its checksum, and stages it
 * as build.sh does. Nothing is compiled on this machine.
 */
export const FETCH_SCRIPT = `#!/bin/sh
emulate sh 2>/dev/null || true
set -eu
DIR=$1; REPO=$2; TAG=$3; ASSET=$4; SHA256=$5; COMMIT=$6
export PATH="$PATH:$HOME/go/bin:$HOME/.local/bin:/opt/homebrew/bin"
rm -rf "$DIR/download"
mkdir -p "$DIR/download"
trap 'rm -rf "$DIR/download"' EXIT
gh release download "$TAG" -R "$REPO" -p "$ASSET" -D "$DIR/download" --clobber
ZIP="$DIR/download/$ASSET"
got=$(shasum -a 256 "$ZIP" | cut -d' ' -f1)
if [ "$got" != "$SHA256" ]; then echo "The download does not match the release's checksum."; exit 1; fi
${STAGE_ZIP}`;

/**
 * `build.sh <dir> <src> <commit> <arch>`: builds `commit` in the updater's clone as Z3 is built by
 * hand (a login shell, so node and pnpm resolve as in Terminal), with the settings in
 * `<dir>/build-env.sh`, and stages its one `.app` as `<dir>/staged` once verify-build.cjs agrees.
 */
export const BUILD_SCRIPT = `#!/bin/sh
emulate sh 2>/dev/null || true
set -eu
DIR=$1; SRC=$2; COMMIT=$3; ARCH=$4
# Login shells skip .zshrc, where zm and user tools often join PATH.
export PATH="$PATH:$HOME/go/bin:$HOME/.local/bin:/opt/homebrew/bin"
# After the shell's startup files, so an export there cannot change the app being built.
. "$DIR/build-env.sh"
cd "$SRC"
git checkout --quiet --force --detach "$COMMIT"
rm -rf release
lease() {
  if [ -n "\${Z3_UPDATER_BUILD_LEASE_PROJECT:-}" ]; then
    zm -P "$Z3_UPDATER_BUILD_LEASE_PROJECT" lease "$Z3_UPDATER_BUILD_LEASE" "$@"
  else
    zm lease "$Z3_UPDATER_BUILD_LEASE" "$@"
  fi
}
if [ -n "\${Z3_UPDATER_BUILD_LEASE:-}" ]; then
  if ! command -v zm >/dev/null 2>&1; then
    echo "The updater config names a build lease, but zm is not on PATH."
    exit 1
  fi
  n=0
  until lease --ttl 2400 --note "App update build" >/dev/null 2>&1; do
    n=$((n + 1))
    if [ "$n" -ge 60 ]; then echo "Another build held the build lease for an hour."; exit 1; fi
    echo "Waiting for the build lease."
    sleep 60
  done
  trap 'lease --release >/dev/null 2>&1 || true' EXIT
fi
pnpm install --frozen-lockfile --config.confirmModulesPurge=false
nice -n 10 pnpm run "dist:desktop:dmg:$ARCH"
ZIP=$(ls -t release/*-"$ARCH".zip | head -n 1)
${STAGE_ZIP}`;

/**
 * `verify-build.cjs <app> <identity.json>`: exits 1 naming every identity value the built app does
 * not carry: its folder name, its Info.plist bundle id and schemes, and the identity compiled
 * into its main and server bundles, read from its app.asar.
 */
export const VERIFY_SCRIPT = String.raw`"use strict";
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");

const [app, identityFile] = process.argv.slice(2);
const want = JSON.parse(fs.readFileSync(identityFile, "utf8"));
const problems = [];

if (path.basename(app) !== want.productName + ".app") {
  problems.push("the app is named " + path.basename(app) + ", not " + want.productName + ".app");
}

const plistPath = path.join(app, "Contents", "Info.plist");
const plistBytes = fs.readFileSync(plistPath);
const plist = plistBytes.subarray(0, 6).toString() === "bplist"
  ? childProcess.execFileSync("plutil", ["-convert", "xml1", "-o", "-", plistPath], { encoding: "utf8" })
  : plistBytes.toString("utf8");
const bundleId = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(plist);
if (!bundleId || bundleId[1] !== want.appId) {
  problems.push("its bundle id is " + (bundleId ? bundleId[1] : "missing") + ", not " + want.appId);
}
const schemes = [...plist.matchAll(/<key>CFBundleURLSchemes<\/key>\s*<array>([\s\S]*?)<\/array>/g)]
  .flatMap((match) => [...match[1].matchAll(/<string>([^<]*)<\/string>/g)].map((s) => s[1]));
if (!schemes.includes(want.urlScheme)) {
  problems.push("it opens " + (schemes.join(", ") || "no") + " links, not " + want.urlScheme);
}

const asarPath = path.join(app, "Contents", "Resources", "app.asar");
const fd = fs.openSync(asarPath, "r");
const read = (position, length) => {
  const buffer = Buffer.alloc(length);
  fs.readSync(fd, buffer, 0, length, position);
  return buffer;
};
const headerSize = read(4, 4).readUInt32LE(0);
const headerPickle = read(8, headerSize);
const header = JSON.parse(headerPickle.toString("utf8", 8, 8 + headerPickle.readUInt32LE(4)));
const entryAt = (file) =>
  file.split("/").reduce((node, part) => (node && node.files ? node.files[part] : undefined), header);
const readEntry = (file) => {
  const entry = entryAt(file);
  if (!entry || entry.size === undefined) return null;
  if (entry.unpacked) return fs.readFileSync(path.join(asarPath + ".unpacked", file), "utf8");
  return read(8 + headerSize + Number(entry.offset), entry.size).toString("utf8");
};

const KEYS = Object.keys(want);
// identity.ts encodeCompiledIdentity: a prefix and URI-encoded JSON, the same in any quote style.
const compiledIn = (code) => {
  const found = [];
  for (const match of code.matchAll(/z3-brand-identity:([A-Za-z0-9\-_.!~*()%]+)/g)) {
    try {
      const value = JSON.parse(decodeURIComponent(match[1]));
      if (value && KEYS.every((key) => typeof value[key] === "string")) found.push(value);
    } catch {}
  }
  return found;
};
const checkBundle = (label, files) => {
  const found = files.flatMap((file) => compiledIn(readEntry(file) || ""));
  if (found.length === 0) problems.push("its " + label + " carries no compiled identity");
  for (const identity of found) {
    for (const key of KEYS) {
      if (identity[key] !== want[key]) {
        problems.push("its " + label + " has " + key + " " + JSON.stringify(identity[key]) + ", not " + JSON.stringify(want[key]));
      }
    }
  }
};
checkBundle("main bundle", ["apps/desktop/dist-electron/main.cjs"]);
const serverDir = entryAt("apps/server/dist");
checkBundle(
  "server bundle",
  Object.keys((serverDir && serverDir.files) || {})
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => "apps/server/dist/" + name),
);

if (problems.length > 0) {
  console.log("The build came out as another app, so it was not staged: " + [...new Set(problems)].join("; ") + ".");
  process.exit(1);
}
`;

/**
 * `swap.sh <dir> <target.app> <pid> <commit> [wait-seconds]`: once Z3 quits, puts the one staged
 * app (any name; zero or several is a refusal) at the installed path by renames beside it, and
 * puts the previous app back if the new one never writes `<dir>/launched` (`markHealthy`).
 * Outcome: `<dir>/swap-result`, written before any relaunch. `Z3_UPDATER_OPEN` replaces `open`.
 */
export const SWAP_SCRIPT = `#!/bin/sh
set -u
DIR=$1; TARGET=$2; PID=$3; COMMIT=$4; WAIT=\${5:-120}
NAME=$(basename "$TARGET")
# Beside the target, so putting an app in place or back is a rename on one volume.
INCOMING="$TARGET.incoming"
OUTGOING="$TARGET.outgoing"
BROKEN="$TARGET.failed"
MARKER="$DIR/launched"
log() { printf '%s %s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$DIR/swap.log"; }
launch() {
  if [ -n "\${Z3_UPDATER_OPEN:-}" ]; then $Z3_UPDATER_OPEN "$1"; else env -u ELECTRON_RUN_AS_NODE open -n "$1"; fi
}
# The relaunched app reads the outcome at startup, so it is written first.
report() { printf '%s\\n' "$1" > "$DIR/swap-result"; log "$1"; }
end() { report "$1"; launch "$TARGET"; exit "$2"; }
refuse() {
  rm -rf "$DIR/failed"
  mkdir -p "$DIR/failed"
  mv "$DIR/staged" "$DIR/failed/staged" 2>/dev/null || rm -rf "$DIR/staged"
  end "refused $COMMIT: $1" 1
}
# The new app goes back to staged, so Restart can try again.
unstage() { mv "$INCOMING" "$STAGED" 2>/dev/null || rm -rf "$INCOMING"; }
# Swaps two folders in one atomic step (renameatx_np with RENAME_SWAP, syscall 488; AT_FDCWD is -2),
# so a SIGKILL or power loss never finds the installed path empty, as two renames would. It fails
# on a volume that cannot do it (not APFS), and the swap then falls back to two renames: a kill
# between those two still leaves no app at the installed path, which nothing running can repair.
exchange() {
  \${Z3_UPDATER_PERL:-/usr/bin/perl} -e 'exit(syscall(488, -2, $ARGV[0], -2, $ARGV[1], 2) == 0 ? 0 : 1)' "$1" "$2" 2>/dev/null
}
# Pids of the processes run from inside the app at $1 (its helpers too), by exact path.
app_pids() {
  ps -axo pid=,command= | awk -v p="$1/Contents/" '{ pid = $1; sub(/^ *[0-9]+ +/, ""); if (index($0, p) == 1) print pid }'
}
# Those that were not already running when the new app was opened: a command line tool started
# from the same install earlier (a t3 server) is not the new app.
BEFORE=
new_app_pids() {
  for pid in $(app_pids "$1"); do
    case " $BEFORE " in *" $pid "*) ;; *) printf '%s ' "$pid" ;; esac
  done
}
# Stops the new app, which would otherwise run on beside the old one when it is slow to start or
# waiting on a prompt.
stop_app() {
  for sig in TERM KILL; do
    pids=$(new_app_pids "$1")
    [ -n "$pids" ] || return 0
    kill -$sig $pids 2>/dev/null || true
    n=0
    while [ "$n" -lt 50 ]; do
      [ -z "$(new_app_pids "$1")" ] && return 0
      n=$((n + 1))
      sleep 0.1
    done
  done
}

# One swap at a time: a second would clear the first one's apps beside the target. The lock is a
# symlink to the holder's pid, so it is never seen without one. A holder that is gone (or is no
# longer a swap, after a reboot reused its pid) is replaced by one swap at a time: whoever holds
# the takeover folder re-reads the lock before removing it, so a fresh lock is never removed.
LOCK="$DIR/swap.lock"
TAKEOVER="$DIR/swap.lock.takeover"
is_swap() { [ -n "$1" ] && ps -p "$1" -o command= 2>/dev/null | grep -qF "swap.sh"; }
# The holder's pid: the link's target, or the pid file in the folder an older swap.sh used.
lock_holder() {
  if [ -L "$LOCK" ]; then readlink "$LOCK" 2>/dev/null || true
  elif [ -d "$LOCK" ]; then cat "$LOCK/pid" 2>/dev/null || true
  fi
}
# ln would put its link inside an older script's folder instead of failing.
try_lock() {
  if [ -d "$LOCK" ] && [ ! -L "$LOCK" ]; then return 1; fi
  ln -s "$$" "$LOCK" 2>/dev/null
}
take_over() {
  seen=$1
  if ! mkdir "$TAKEOVER" 2>/dev/null; then
    # A takeover that died holding its folder is cleared after a minute.
    [ -n "$(find "$TAKEOVER" -maxdepth 0 -mmin +1 2>/dev/null)" ] || return 1
    rmdir "$TAKEOVER" 2>/dev/null
    mkdir "$TAKEOVER" 2>/dev/null || return 1
  fi
  now=$(lock_holder)
  if [ "$now" = "$seen" ] && ! is_swap "$now"; then rm -rf "$LOCK"; fi
  try_lock
  got=$?
  rmdir "$TAKEOVER" 2>/dev/null
  return $got
}
release() { [ "$(readlink "$LOCK" 2>/dev/null || true)" = "$$" ] && rm -f "$LOCK"; return 0; }
if ! try_lock; then
  holder=$(lock_holder)
  if is_swap "$holder"; then
    log "another swap ($holder) is running, so this one changed nothing"
    echo "another swap ($holder) is running, so this one changed nothing" >&2
    # Z3 quit for this swap too. That one opens an app when it ends; if it dies first, this does.
    waited=0
    while is_swap "$holder" && [ "$waited" -lt $((WAIT + 150)) ]; do
      waited=$((waited + 1))
      sleep 1
    done
    # Z3 may still be quitting for this swap: opening it before it is gone would only bring it forward.
    waited=0
    while kill -0 "$PID" 2>/dev/null && [ "$waited" -lt 150 ]; do
      waited=$((waited + 1))
      sleep 1
    done
    # No -n: an app that is already running is brought forward, not opened twice.
    if [ -n "\${Z3_UPDATER_OPEN:-}" ]; then $Z3_UPDATER_OPEN "$TARGET"; else env -u ELECTRON_RUN_AS_NODE open "$TARGET"; fi
    exit 3
  fi
  if ! take_over "$holder"; then
    log "another swap took the lock, so this one changed nothing"
    exit 3
  fi
fi
trap release EXIT
STATE=
STAGED=
# A stop signal (a logout, a shutdown) must not leave no app at the installed path, or an app
# that never proved itself with the one it replaced kept aside.
on_signal() {
  trap '' HUP INT TERM
  if [ ! -d "$TARGET" ] && [ -d "$OUTGOING" ]; then
    mv "$OUTGOING" "$TARGET" && unstage
    report "failed $COMMIT: the swap was stopped"
    exit 1
  fi
  if [ "$STATE" = waiting ] && [ -d "$OUTGOING" ]; then
    if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$COMMIT" ]; then
      mkdir -p "$DIR/previous"
      rm -rf "$DIR/previous/$NAME"
      mv "$OUTGOING" "$DIR/previous/$NAME" || true
      report "installed $COMMIT"
      exit 0
    fi
    stop_app "$TARGET"
    if mv "$TARGET" "$BROKEN"; then
      if mv "$OUTGOING" "$TARGET"; then
        rm -rf "$DIR/failed"
        mkdir -p "$DIR/failed"
        mv "$BROKEN" "$DIR/failed/$NAME" || rm -rf "$BROKEN"
        report "rolled back $COMMIT"
        exit 2
      fi
      mv "$BROKEN" "$TARGET"
    fi
  fi
  exit 1
}
trap on_signal HUP INT TERM

i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 1200 ]; then report "failed $COMMIT: Mezze did not quit"; exit 1; fi
  sleep 0.1
done
if [ ! -d "$DIR/staged" ]; then end "failed $COMMIT: no staged build" 1; fi
set -- "$DIR/staged"/*.app
if [ ! -d "$1" ]; then refuse "the staged build has no app"; fi
if [ "$#" -gt 1 ]; then refuse "the staged build has $# apps"; fi
STAGED=$1
# mv onto a folder that survived would move into it.
for leftover in "$INCOMING" "$OUTGOING" "$BROKEN"; do
  rm -rf "$leftover"
  if [ -e "$leftover" ]; then end "failed $COMMIT: could not clear $leftover" 1; fi
done
if ! mv "$STAGED" "$INCOMING"; then
  rm -rf "$INCOMING"
  refuse "could not copy the new app beside the current one"
fi
# Names the new build for as long as the previous app might sit at $INCOMING: after a kill in that
# window the app tells (by its own commit) whether the exchange happened, and recover.ts files
# the previous app as $OUTGOING.
EXCHANGING="$DIR/exchanging"
rm -f "$EXCHANGING"
printf '%s\n' "$COMMIT" > "$EXCHANGING"
if exchange "$INCOMING" "$TARGET"; then
  # The new app is at the installed path and the previous one is at $INCOMING; there was no
  # moment with nothing at $TARGET.
  if ! mv "$INCOMING" "$OUTGOING"; then
    if exchange "$INCOMING" "$TARGET"; then
      rm -f "$EXCHANGING"
      unstage
      end "failed $COMMIT: could not move the current app aside" 1
    fi
    end "failed $COMMIT: could not move the current app aside; it is at $INCOMING" 1
  fi
  rm -f "$EXCHANGING"
else
  rm -f "$EXCHANGING"
  if ! mv "$TARGET" "$OUTGOING"; then
    unstage
    end "failed $COMMIT: could not move the current app aside" 1
  fi
  if ! mv "$INCOMING" "$TARGET"; then
    if ! mv "$OUTGOING" "$TARGET"; then
      end "failed $COMMIT: could not move the new app in or the previous app back; they are at $INCOMING and $OUTGOING" 1
    fi
    unstage
    end "failed $COMMIT: could not move the new app in" 1
  fi
fi
# Taken as soon as the new app is in place, before anything slow lets someone open it.
BEFORE=$(app_pids "$TARGET" | tr '\\n' ' ')
rm -rf "$DIR/staged"
xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null || true
rm -f "$MARKER"
STATE=waiting
launch "$TARGET"
i=0
while [ "$i" -lt $((WAIT * 10)) ]; do
  if [ -f "$MARKER" ] && [ "$(cat "$MARKER")" = "$COMMIT" ]; then
    STATE=
    mkdir -p "$DIR/previous"
    rm -rf "$DIR/previous/$NAME"
    if [ -e "$DIR/previous/$NAME" ] || ! mv "$OUTGOING" "$DIR/previous/$NAME"; then
      log "kept the previous app at $OUTGOING"
    fi
    report "installed $COMMIT"
    exit 0
  fi
  i=$((i + 1))
  sleep 0.1
done
STATE=
LOST="failed $COMMIT: it did not start, and the previous app could not be put back; it is at $OUTGOING"
stop_app "$TARGET"
if ! mv "$TARGET" "$BROKEN"; then end "$LOST" 1; fi
if ! mv "$OUTGOING" "$TARGET"; then
  if mv "$BROKEN" "$TARGET"; then end "$LOST" 1; fi
  end "$LOST, and the new one at $BROKEN" 1
fi
report "rolled back $COMMIT"
launch "$TARGET"
rm -rf "$DIR/failed"
mkdir -p "$DIR/failed"
mv "$BROKEN" "$DIR/failed/$NAME" || rm -rf "$BROKEN"
exit 2
`;
