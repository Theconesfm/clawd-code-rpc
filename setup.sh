#!/bin/sh
# Set up Clawd Code (Discord status for Claude Code). Run: ./setup.sh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is needed. Install it from https://nodejs.org (LTS), then run this again."
  exit 1
fi
exec node setup.js
