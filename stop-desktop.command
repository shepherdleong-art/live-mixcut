#!/bin/zsh -l
set -euo pipefail
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
# --no-warnings：stop-desktop.mjs 直接引 lib/data-root.ts（Node 的类型擦除会警告模块类型未声明）。
exec node --no-warnings scripts/stop-desktop.mjs
