#!/usr/bin/env bash
# Launch the always-on-top voice input window.
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"
unset ELECTRON_RUN_AS_NODE
export ELECTRON_DISABLE_SECURITY_WARNINGS=1
exec "$DIR/node_modules/.bin/electron" --ozone-platform=x11 "$@" "$DIR"
