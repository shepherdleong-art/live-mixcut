# 04: 性能收尾与 300 条验收

Status: ready-for-agent
Execution: resolved

**What to build:** 300 条素材的完整流程能跑完；大文件核验不再成为瓶颈；运行中进度轮询不拖慢页面；全量回归和生产浏览器验收通过。

**Blocked by:** 03 — 口播原声区间与生成前检查

依据：[规格](../spec.md)

- [x] 托管副本原片核验改成一次 SHA-256 + 文件身份复核；外部链接原片保持两遍。
- [x] 同一素材本轮只核验一次；数据库写入用单写队列并批量提交。
- [x] 运行中轮询只取轻量进度，结束后再取完整素材列表。
- [x] 300 条合成素材跑完，最多 4 条在飞，不被总超时掐断。
- [x] 左侧清单点行、右侧视频预览和详情切换在浏览器里验证通过。
- [x] 生产构建、类型检查、相关回归和生产浏览器验收通过；记录证据，不调用真实收费模型。

## Comments

- 2026-11-01 验收完成，`node scripts/live-mixcut-port/run-tests.mjs --all`：56/56 通过。
- 原片核验：`lib/live-mixcut/formula/candidate-media.ts` 托管副本只做一次 SHA-256 再复核文件身份，外部链接保持两遍；`scripts/live-mixcut-material-analysis-concurrency.test.ts` 用同一素材两份来源断言托管副本本轮只哈希一次。
- 同一素材本轮只核验一次：`lib/live-mixcut/formula/candidate-cache.ts`；分析运行与原声阶段统一走 `verifyFormulaCandidateCached` / `recheckFormulaCandidateCached`。
- 单写队列与批量提交：`lib/live-mixcut/formula/material-notes.ts` 分析结果每 8 条一批提交；300 条用例断言 `succeeded === 300`、画面进度 300/300、最多 4 条同时在飞，整轮不被总超时中断。
- 轻量进度：运行时轮询 `GET /api/live-mixcut/batches/[id]/formula/material-notes?progress=1`，结束后再取完整素材列表。
- 浏览器验收：`node scripts/independent-material-analysis.playwright.test.mjs` 通过；左侧点行切换右侧视频预览（`G1_正面.mp4` → `P7_细节.mp4`），预览高度大于 100px 完整显示。
- 类型检查 `node node_modules/typescript/bin/tsc --noEmit` 通过；`node node_modules/eslint/bin/eslint.js` 0 error（4 个既有 warning）；`node scripts/build-production.mjs` 成功；`node scripts/independent-material-analysis.test.ts` 三个公共接口用例通过。
- 全过程外部模型、识别与配音均为测试桩，没有调用真实收费模型。
- 2026-11-01 审查修复后最终复验：
  - `node scripts/live-mixcut-port/run-tests.mjs --all` → 56/56 通过；并发用例覆盖等待者取消、共享核验超时、限流恢复和 300 条素材。
  - `node node_modules/typescript/bin/tsc --noEmit` 通过；`node node_modules/eslint/bin/eslint.js` → 0 error、4 个既有 warning。
  - `node scripts/build-production.mjs` 成功；`node scripts/independent-material-analysis.test.ts` 与 `node scripts/live-mixcut-packaging-settings.playwright.test.mjs` 通过。
  - 最终生产浏览器 `node scripts/independent-material-analysis.playwright.test.mjs` 通过：无视觉模型的纯口播/全缓存运行、口播详情、7 条失败 6 组、P7 范围标记、停止/继续、人工说明保护与重启回读。
  - 最终证据：`outputs/verification/material-analysis-review-fixes/browser-final/report.json`、`error-groups.png`、`material-understanding.png`；页面错误和 fixture 错误均为空。
