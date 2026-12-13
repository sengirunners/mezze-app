#!/usr/bin/env bash
# The one setup entry every agent host calls: a Claude or Codex cloud environment,
# Codespaces, a Potluck VM, or a farm box.
# Installs the vp toolchain if missing, then dependencies. Safe to rerun.
set -euo pipefail

cd "$(dirname "$0")/../../.."

if ! command -v vp >/dev/null 2>&1; then
  # Pin the install dirs (all absolute, set together) so the lookup below does not
  # depend on the installer's XDG defaults, which have moved between releases.
  export VP_BIN_DIR="${VP_BIN_DIR:-$HOME/.local/share/vite-plus/bin}"
  export VP_DATA_DIR="${VP_DATA_DIR:-$HOME/.local/share/vite-plus}"
  export VP_CACHE_DIR="${VP_CACHE_DIR:-$HOME/.cache/vite-plus}"
  if [ ! -x "$VP_BIN_DIR/vp" ]; then
    # Hosts without Node get it from vp; a host that brings its own sets VP_NODE_MANAGER=no.
    export VP_NODE_MANAGER="${VP_NODE_MANAGER:-yes}"
    # Download first: a curl failure inside a pipe would run an empty script and pass.
    installer=$(mktemp)
    trap 'rm -f "$installer"' EXIT
    curl -fsSL https://vite.plus -o "$installer"
    bash "$installer"
    test -x "$VP_BIN_DIR/vp"
  fi

  # The agent's later shells are often non-login and never source the profile the
  # installer edits, so link vp (and node shims the host lacks) onto a default PATH.
  link_dir=/usr/local/bin
  if [ ! -w "$link_dir" ]; then
    link_dir="$HOME/.local/bin"
    mkdir -p "$link_dir"
  fi
  for tool in "$VP_BIN_DIR"/*; do
    name=$(basename "$tool")
    if [ -x "$tool" ] && ! command -v "$name" >/dev/null 2>&1; then
      ln -sf "$tool" "$link_dir/$name"
    fi
  done
  case ":$PATH:" in
    *":$link_dir:"*) ;;
    *) echo "agent-setup: add $link_dir to PATH so later shells find vp" >&2 ;;
  esac
  # Last, so this run uses the same node as later shells, which see the host's first.
  export PATH="$PATH:$VP_BIN_DIR"
fi

# Closed stdin and pnpm's --yes keep it unattended; a stale lockfile fails instead of rewriting.
vp i --frozen-lockfile -- --yes </dev/null
