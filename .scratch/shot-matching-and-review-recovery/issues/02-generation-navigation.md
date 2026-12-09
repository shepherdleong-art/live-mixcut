Status: ready-for-agent
Execution: resolved

# 02 生成后留在设置页

## What to build

剪辑师从「生成设置」启动制作，继续查看输入和进度，等成片就绪后自行进入审片。

## Acceptance criteria

- [x] 点击一次生成后保持在当前批次的生成设置；零条就绪时不会跳到空白的「检查成片」。
- [x] 制作中显示一行数量，详细列表按需打开。明细很长或桌面窗口较矮时，三个脚本页签和下方设置仍可到达，查看冻结设置不会修改本轮任务。
- [x] 能按需查看逐条状态，原有暂停、继续、停止、重试入口可用。部分成片就绪后，「查看已就绪成片」可进入有内容的预览。
- [x] 在隔离批次用受控后台任务从零条就绪推进到部分就绪，检验停留页签、实际可见的控件及用户主动审片，无须额外点击才能启动制作。

## Comments

- 2026-12-10 停留页签：`LiveMixcutTaskPanel.tsx` 的 `onGenerated` 只刷新数据，不再无条件 `setActiveStep(2)`——这是「零条就绪也跳空白审片页」的唯一原因。生成设置提示同步改成「已开始制作，用进度里的『查看已就绪成片』进检查成片」。
- 2026-12-10 一行数量与按需明细：`FormulaGenerationProgressPanel.tsx` 摘要固定一行「共 N 条 · 配镜 a · 制作 b · 待补 c · 就绪 d」；逐条明细 `<details>` 默认收起；进度卡片 `max-h-[min(24rem,55vh)]` 且自身可滚动，不再用明细把下方设置挤出屏幕。`FormulaImportPanel.tsx` 去掉第二步的 `md:overflow-hidden`，第二步成为唯一滚动容器，设置区不再被压成 0 高。
- 2026-12-10 计数：`lib/live-mixcut/formula/progress.ts` 新增 `counts{matching,producing,needsReview,ready}`（四数之和恒等于总数），保留原 `ready/needsAttention/pending` 兼容；`batch-workspace.ts` 新增 `reviewReady`（制作检查与封面成立，与批次控制态无关），`approvable` 继续保留停止门禁。05 的「匹配未完成（可重试）/retryMatching」与 06/07 的 `shotGaps` 并入同一份摘要。
- 2026-12-10 审片入口：`review-ready-outputs` 去掉「停止批次后禁用」，部分就绪即可进入有画面的预览；停止后已就绪成片仍可审。
- 证据：`scripts/live-mixcut-generation-progress.test.ts`（四类归并、总和守恒、待补为缺口/需处理并集）通过；`scripts/independent-batch-status.playwright.test.mjs`（生产构建 + 打包 Chromium）覆盖：点击生成后 `script-tab-settings` 仍为当前页签、`generation-progress` 可见、无 `batch-unified-review-screen`；四数摘要文本；明细默认 `open=false`；1280×620 下展开明细后逐个切三个页签、设置区可滚到「保存生成设置」且落在视口内；部分就绪（就绪 1 / 待补 1）从「查看已就绪成片」进入有画面的审片；停止批次后「就绪 N」仍可进审片；轮询期间页签不被切走。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-generation-progress.test.ts`、`node scripts/live-mixcut-port/run-tests.mjs scripts/independent-batch-status.playwright.test.mjs`（需先 `npm run build`），均通过。
- 未做：`activeStep`/`scriptTab` 未做刷新后的持久化（工单未要求）；明细很长（>10 条）只用高度上限与内部滚动兜底，没有专门的大批量夹具。
