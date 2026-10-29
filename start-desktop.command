#!/bin/zsh -l
set -euo pipefail
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  print -u2 '请先安装 Mac arm64 Node.js 22，再运行此入口。'
  exit 1
fi
if [[ ! -d node_modules ]]; then npm ci --no-audit --no-fund; fi
if [[ ! -d packaging/runtime/chrome-headless-shell ]]; then npm run setup:packaging; fi
if [[ "${1:-}" == '--rebuild' ]] || ! node scripts/runtime/build-stamp.mjs check .next/standalone/.build-stamp .; then
  npm run build
fi
npm run build:desktop
unset ELECTRON_RUN_AS_NODE
exec node_modules/.bin/electron .
