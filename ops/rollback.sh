#!/usr/bin/env bash
# Go back to the release that was live before the last deploy (same safety: waits until flat).
set -euo pipefail
PREV=$(cat /opt/goldsignal/previous)
exec bash "$(cd "$(dirname "$0")" && pwd)/deploy.sh" "$(git -C "$PREV" rev-parse HEAD)" "${1:-30}"
