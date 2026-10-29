#!/bin/zsh -l
set -euo pipefail
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
exec node scripts/stop-desktop.mjs
