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
export LIVE_MIXCUT_DATA_ROOT="${LIVE_MIXCUT_DATA_ROOT:-${CREATIVE_STUDIO_DATA_ROOT:-$HOME/Library/Application Support/LiveMixcut}}"
export CREATIVE_STUDIO_DATA_ROOT="$LIVE_MIXCUT_DATA_ROOT"
export CREATIVE_STUDIO_APPLICATION_ROOT="$PWD"
# 数据根不可用时在这里停下并说清原因；否则服务会崩在 getDb()，桌面端只剩健康检查超时。
if ! node --no-warnings scripts/runtime/data-root-check.mjs; then
  print -u2 ''
  print -u2 '实拍混剪没有启动：上面是数据目录的问题。'
  exit 1
fi
if [[ -x .venv-litellm/bin/litellm ]] && [[ -f "$LIVE_MIXCUT_DATA_ROOT/config.yaml" || -f config.yaml ]]; then
  bash scripts/start-litellm.sh || print -u2 '公司 LiteLLM 未就绪，直连供应商与实拍工作台仍可使用。'
fi
unset ELECTRON_RUN_AS_NODE
exec node_modules/.bin/electron .
