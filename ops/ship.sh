#!/usr/bin/env bash
# Run on the laptop: push main to GitHub and to the server, then deploy it there.
#   ops/ship.sh [wait-minutes]
set -euo pipefail
cd "$(dirname "$0")/.."
SSH="ssh -i $HOME/.ssh/max_studio_vps root@134.209.111.12"
SHA=$(git rev-parse HEAD)
git push origin main
git push live main
$SSH "git --git-dir=/opt/goldsignal/repo.git show $SHA:ops/deploy.sh > /tmp/gs-deploy.sh && git --git-dir=/opt/goldsignal/repo.git show $SHA:ops/flat-check.sh > /tmp/flat-check.sh && bash /tmp/gs-deploy.sh $SHA ${1:-30}"
