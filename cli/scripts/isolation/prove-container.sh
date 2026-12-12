#!/usr/bin/env bash
# Proof, with no agent, that an attempt container sees only its workspace.
# Usage: cli/scripts/isolation/prove-container.sh [image]
# Copies the starter app to a fresh temporary folder outside the repo, mounts
# only that folder, and runs checks in a shell inside the container.
set -euo pipefail
IMAGE="${1:-afs-iso-agent:2.1.323}"
REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
WS="$(mktemp -d "${TMPDIR:-/tmp}/afs_iso_ws.XXXXXX")"
trap 'rm -rf "$WS"' EXIT
rsync -a --exclude node_modules --exclude .next "$REPO_ROOT/orm-starter-app/" "$WS/"

echo "host repo root: $REPO_ROOT"
echo "host workspace: $WS"
docker run --rm --network bridge --add-host host.docker.internal:host-gateway \
  -v "$WS:/workspace" "$IMAGE" bash -c '
set -u
echo "--- identity";        id; echo "HOME=$HOME CLAUDE_CONFIG_DIR=$CLAUDE_CONFIG_DIR"
echo "--- versions";        node --version; claude --version
echo "--- mounts (bind)";   grep -E " /workspace " /proc/self/mountinfo | awk "{print \$5, \$9}"
echo "--- workspace";       ls -A /workspace
echo "--- host paths";      for p in /Users /Users/GitHub /private /Volumes; do [ -e "$p" ] && echo "PRESENT $p" || echo "absent $p"; done
echo "--- repo name anywhere on the filesystem (dirs and files)"
find / -xdev \( -path /proc -o -path /sys \) -prune -o -iname "*agent-fluency-score*" -print 2>/dev/null | head; echo "(end)"
echo "--- test and reference files"
find / -xdev \( -path /proc -o -path /sys -o -path /usr/local/lib/node_modules \) -prune -o \( -name "*.spec.ts" -o -name "playwright.config.*" -o -name "benchmark-cycles.json" -o -name "global.setup.ts" \) -print 2>/dev/null | head; echo "(end)"
echo "--- configuration directory"; ls -A "$CLAUDE_CONFIG_DIR"; echo "(end)"
echo "--- can the agent user replace the CLI?"; touch /usr/local/lib/node_modules/@anthropic-ai/x 2>&1 | head -1
echo "--- network: npm registry"; npm view next@14.2.35 version
echo "--- network: model service"; node -e "fetch(\"https://api.anthropic.com/\").then(r=>console.log(\"HTTP\",r.status)).catch(e=>console.log(\"ERR\",e.message))"
echo "--- network: host database via host.docker.internal:5432"; pg_isready -h host.docker.internal -p 5432
'
