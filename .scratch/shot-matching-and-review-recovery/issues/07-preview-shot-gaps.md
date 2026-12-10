Status: ready-for-agent
Execution: resolved

# 07 缺镜草稿可预览，同批其他成片继续

## What to build

即使编号公式尚未配齐，剪辑师也能从进度明细打开本条草稿，看到具体哪句需要处理。

## Acceptance criteria

- [x] 同批一条缺镜、一条配齐时分别推进；摘要列出逐句配镜、制作、待补和就绪。用户点「去补镜」才进入「检查成片」，定位到目标脚本和句子。
- [x] 缺镜句有稳定占位、台词、缺少的画面或不足时段。预览可跨过占位播放前后镜头和已有原声或配音；声音未就绪时仍可读台词和状态。
- [x] 服务超时或无效响应显示「匹配未完成」，提供对应重试，保留其他已配句和未决句的位置。受影响草稿从同一入口打开。
- [x] 草稿可预览编辑但不计入可审片数量；批量确认、正式导出均排除含占位的成片。同批已就绪成片可独立确认和导出。

## Comments

- 2026-12-10 缺口模型：新增 `lib/live-mixcut/formula/shot-gaps.ts`，`collectFormulaShotGaps({selection, schedule})` 合并 05 的 `selection.lineGaps` 与 06 的排时间 `lineGaps`，按 `lineIndex` 去重排序（`match_failed` 优先，排时间的 `timelineStartUs/EndUs` 原样带入）；`resolveFormulaShotGaps` / `readFormulaShotGaps` / `withoutFormulaShotGapClips` 供 08/09 复用。`arrangement.shotGaps[]` 字段：`{gapId:'gap:<lineIndex>', lineIndex, text, status, missing, reason, timelineStartUs, timelineEndUs, prevClipId, nextClipId, soundStatus}`，同时 `blockers += 'formula_shot_gap_pending'`、`productionReady=false`；缺口句不留假画面，声音与字幕保留。
- 2026-12-10 草稿可预览：`formula/schedule-output.ts` 有缺口也落草稿版本；`preview.ts` / `output-preview.ts` 能返回带缺口的预览；`BatchTimelinePreview` 与 `BatchReviewTimelineDock` 渲染缺口块（台词、句序、声音状态、相邻镜头提示），播放头可跨过缺口继续走，刷新后从同一入口打开。
- 2026-12-10 空位对齐（评审修复）：结束在缺口开始之前的合格片段保留为有效画面，只拿掉落在缺口区间里的假画面，`clips ∪ shotGaps` 首尾相接覆盖 `[0, visualDurationUs)`，不再出现「无画面也无占位」的空洞；占位原因写明「占位前 X 秒是本句已取到的合格画面」与还缺多少秒。
- 2026-12-10 入口与重试：进度明细「去补镜」带 `planId + lineIndex + gapId` 进检查成片并定位；`match_failed` 显示「匹配未完成（可重试）」并提供重试匹配按钮（复用 05 的按条重试路由），重试后缺口清零。
- 2026-12-10 资格分开：`batch-workspace` 区分 `reviewable`（可打开草稿）与 `reviewReady`/`approvable`（可审片）；含 `shotGaps` 的成片不计入可审片数量，批量确认返回 `not_ready` 并写待补镜原因，正式导出 skip 同因，同批已就绪成片仍能独立确认与导出；版本摘要显示「还有 N 处缺口」，编辑视图暴露 gaps 且不因缺口关闭编辑。
- 证据：`scripts/live-mixcut-shot-gap-draft.test.ts`（缺口版本存在、字段、blocker、无假片段、`clips ∪ shotGaps` 无缝覆盖、预览投影、ready 计数不含缺口条、确认/导出拦截、同批另一条正常、`match_failed` 可重试）；`scripts/live-mixcut-gap-preview.playwright.test.mjs`（生产构建 + 打包 Chromium：进度「去补镜」直达缺口句、缺口卡显示台词与「已有配音，声音会跨过缺口继续播放」、跨缺口播放、刷新后仍在、待补 1 / 就绪 1、重试匹配后缺口清零）。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-shot-gap-draft.test.ts scripts/live-mixcut-take-ranges.test.ts scripts/live-mixcut-output-edit.test.ts scripts/live-mixcut-output-versions.test.ts scripts/live-mixcut-execution.test.ts` 与 `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-gap-preview.playwright.test.mjs`（先 `npm run build`）均通过；`npx tsc --noEmit` 通过。
- 未做：整条全缺口的草稿没有封面（导出已被拦）；属性检查器没有单独的缺口页签（工单标为可选）。
