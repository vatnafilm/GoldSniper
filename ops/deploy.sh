#!/usr/bin/env bash
# Deploy a commit to the live server with git worktrees.
#   deploy.sh <ref> [wait-minutes]
# 1. Makes /opt/goldsignal/releases/<sha> from repo.git (data/ and node_modules are links).
# 2. Checks the code (node --check).
# 3. Waits until no trade is open (flat-check.sh), up to wait-minutes (default 30); gives up otherwise.
# 4. Points /opt/goldsignal/current at the new release, restarts, checks the site answers.
#    If it does not, it switches back to the old release and restarts again.
set -euo pipefail
BASE=/opt/goldsignal
REPO=$BASE/repo.git
REL=$BASE/releases
SVC=goldsignal
REF=${1:?usage: deploy.sh <ref> [wait-minutes]}
WAIT_MIN=${2:-30}
HERE=$(cd "$(dirname "$0")" && pwd)
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$BASE/deploys.log"; }

SHA=$(git --git-dir="$REPO" rev-parse --verify "$REF^{commit}")
DIR=$REL/${SHA:0:12}
mkdir -p "$REL" "$BASE/modules"

if [ ! -d "$DIR" ]; then
  git --git-dir="$REPO" worktree add --detach "$DIR" "$SHA" >/dev/null
fi
ln -sfn "$BASE/data" "$DIR/data"

# node_modules: one install per package-lock, shared by releases that use the same lock.
H=$(sha256sum "$DIR/package-lock.json" | cut -c1-16)
MODS=$BASE/modules/$H
if [ ! -d "$MODS/node_modules" ]; then
  log "installing node_modules $H"
  mkdir -p "$MODS.tmp" && cp "$DIR/package.json" "$DIR/package-lock.json" "$MODS.tmp/"
  (cd "$MODS.tmp" && npm ci --omit=dev --no-audit --no-fund >/dev/null)
  rm -rf "$MODS" && mv "$MODS.tmp" "$MODS"
fi
ln -sfn "$MODS/node_modules" "$DIR/node_modules"

for f in "$DIR"/server/*.js "$DIR"/shared/*.js; do node --check "$f"; done

OLD=$(readlink -f "$BASE/current" 2>/dev/null || true)
if [ "$OLD" = "$DIR" ]; then log "already live: ${SHA:0:12}"; exit 0; fi

# Exness rate limit: no two restarts within 3 minutes.
LAST=$(cat "$BASE/.last-restart" 2>/dev/null || echo 0)
GAP=$(( $(date +%s) - LAST ))
if [ "$GAP" -lt 180 ]; then log "waiting $((180 - GAP))s (last restart too recent)"; sleep $((180 - GAP)); fi

DEADLINE=$(( $(date +%s) + WAIT_MIN * 60 ))
until bash "$HERE/flat-check.sh"; do
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then log "ABORT ${SHA:0:12}: not flat after ${WAIT_MIN} min, nothing changed"; exit 2; fi
  sleep 20
done

switch() { ln -sfn "$1" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"; date +%s > "$BASE/.last-restart"; systemctl restart "$SVC"; }
healthy() { for _ in $(seq 1 30); do curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:3000/api/bot" && return 0; sleep 2; done; return 1; }

[ -n "$OLD" ] && echo "$OLD" > "$BASE/previous"
switch "$DIR"
if healthy; then
  log "LIVE ${SHA:0:12} (was ${OLD##*/})"
else
  log "FAILED ${SHA:0:12}: site did not answer; rolling back to ${OLD##*/}"
  [ -n "$OLD" ] && switch "$OLD"
  exit 1
fi

# Keep the 5 newest releases plus current and previous.
PREV=$(cat "$BASE/previous" 2>/dev/null || true)
ls -1dt "$REL"/*/ 2>/dev/null | sed 's:/$::' | tail -n +6 | while read -r d; do
  [ "$d" = "$DIR" ] || [ "$d" = "$PREV" ] || git --git-dir="$REPO" worktree remove --force "$d"
done
git --git-dir="$REPO" worktree prune
