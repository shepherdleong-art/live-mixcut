Status: ready-for-agent
Execution: resolved
Blocked by: 03

# 05 贯通标题搜索、改稿和重新打开

依据 [功能规格](../spec.md)。

检查 `lib/live-mixcut/formula/script-review.ts`、`script-rewrite.ts`、`app/api/live-mixcut/batches/[id]/formula/script-rewrite/route.ts` 及 `components/live-mixcut/formula/FormulaScriptReviewPanel.tsx`。贯穿类型、接口、保存和显示。处理切换页签时尚未保存的选择，不静默丢失用户修改。

## 验收条件

- [x] 列表优先显示独立标题，旧稿回退正文首句。序号、标题、正文均能检索。两条同名稿可独立选中和修改。
- [x] 保存标题或正文后重开仍一致。仅改标题不改变正文、已有镜头和配音依据。正文修改遵守相应稿件的配镜策略。
- [x] 分别通过 Excel 和批量窗口录入同一篇，审稿全文、换行和标题一致。旧六列表改稿、AI 稿审阅回归通过。

## Comments

### 2026-12-15 工单 05 实现与验证

- 审稿读取与显示：`lib/live-mixcut/formula/script-review.ts` 在存在当前已确认脚本的修订草稿时返回草稿内容，并补 `fixedCopiesOne` 按稿标记；`FormulaScriptReviewPanel.tsx` 列表与阅读头优先显示 `displayTitle`（旧稿无标题仍回退正文首句），按序号、独立标题、回退标题和正文搜索；两条同名稿按稳定 `key`/`scriptId` 独立选中、显示和编辑。
- 独立标题：新增 `saveFormulaScriptTitle`（`script-rewrite.ts`）与 `POST script-rewrite` 的 `action: 'title'` 分支；两字段/手写稿走 `editFormulaManuscriptRow`，旧六列与 AI 稿走 `editFormulaScriptRow` 的独立 `title` 字段，只改标题不改正文、已有镜头/编号公式和逐句映射；旧标题修订未改正文时外部整篇配音记录随确认迁移并保持有效，正文变化时同一条配音记录保留并标为过期。
- 正文改稿与兼容：`rewriteFormulaScriptFullText` 同时识别 `preview.manuscripts` 与 `preview.scriptInputs`，已追加会话（无 workbook `scriptInputs`）的手写稿可直接改稿；手写稿只更新正文、保留独立标题/`origin='manuscript'`/`requiresLineMatching=true`/空编号且不产生固定公式或待配镜阻断，旧六列与 AI 稿继续走逐句对齐、删句移镜、移句带镜和新增句待配镜。`reviseFormulaScriptImport` 不再把手写稿误判为需要重读原工作簿；`script-rewrite` GET 读取修订草稿的逐行映射。
- 修订与并发：标题和正文保存共用修订版本校验，过期 `expectedDraftRevision` 返回冲突；`import-store.ts` 在修订确认时迁移外部配音记录；`FormulaImportPanel.tsx` 仅做最小接线：切到准备脚本时刷新待确认修订、已追加手写稿的“修改脚本”跳至审稿表对应稿件，并把未保存选择状态传给父组件提示；审稿面板为全选、取消全选、勾选、份数变化都记录未保存状态，切换页签后安全保留选择（列表变化时明确提示已刷新）。
- AI 批次份数：`script-contract.ts` 新增 `formulaScriptFixedCopiesOne`，`settings-store.ts` 暴露 `fixedCopiesOneKeys` 并只对 AI 稿强制单份；`FormulaGenerationSettings.tsx` 与审稿面板按稿显示/提交份数。追加到 AI 确认批次的手写成稿可独立设置 2/3 份，旧 AI 稿设置 2 份仍被拒绝，修订确认后约束保持按稿生效。
- 测试与命令：
  - `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-review.test.ts scripts/live-mixcut-script-rewrite.test.ts scripts/live-mixcut-script-editing.test.ts scripts/live-mixcut-script-contract.test.ts scripts/live-mixcut-script-append.test.ts scripts/live-mixcut-script-append-api.test.ts scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-script-line-shots.test.ts scripts/live-mixcut-script-line-align.test.ts scripts/live-mixcut-script-review-edit.test.ts scripts/live-mixcut-script-ai-mixed-copies.test.ts scripts/live-mixcut-script-review-edit-api.test.ts scripts/live-mixcut-script-intake-preview.test.ts scripts/live-mixcut-script-intake-preview-api.test.ts scripts/live-mixcut-import-session.test.ts scripts/live-mixcut-settings.test.ts scripts/live-mixcut-input-revision.test.ts`
    结果：`17/17 通过`（真实临时 SQLite；含新增审稿改稿、AI 混批份数、HTTP 路由回归）。
  - `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-review-edit.test.ts scripts/live-mixcut-script-review-edit-api.test.ts scripts/live-mixcut-script-ai-mixed-copies.test.ts scripts/live-mixcut-script-review.test.ts scripts/live-mixcut-script-rewrite.test.ts scripts/live-mixcut-script-editing.test.ts scripts/live-mixcut-script-append.test.ts scripts/live-mixcut-external-narration.test.ts scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-script-line-shots.test.ts scripts/live-mixcut-settings.test.ts`
    结果：`11/11 通过`（包含外部配音迁移回归）。
  - `npm.cmd run typecheck`
    结果：退出码 0，`tsc --noEmit` 无错误。
  - `node ..\..\node_modules\eslint\bin\eslint.js`（本次改动文件，15 个文件）
    结果：退出码 0，无错误或告警。
  - `node scripts/build-production.mjs` 后运行 `node scripts/live-mixcut-script-review-edit.playwright.test.mjs` 与 `node scripts/live-mixcut-script-review.playwright.test.mjs`
    结果：两项 Playwright 均通过。新增浏览器用例实际覆盖同名稿列表标题、按序号/标题/正文搜索、独立勾选与改标题、手写稿全文改稿、草稿刷新、确认重开保留 `scriptId`/标题/正文，以及取消全选后切换页签未保存选择保留并显示提示；旧用例覆盖三页签、共享选择与窄屏布局。
- 关键证据（隔离临时 SQLite，不触碰生产批次）：
  - 追加两条同名手写稿：`scriptId` 独立且 `origin=manuscript`/`requiresLineMatching=true`/`codes=[]`；只改第一篇标题后正文和另一篇不变，过期标题保存被拒绝；草稿与确认重开均保留标题、正文与 `scriptId`；正文改稿后标题不并入正文，新段落规范化换行、无固定公式与待配镜行；标题确认后外部配音记录仍有效，正文确认后旧配音仍保留并标记过期。
  - 两列 Excel 预览样例与手动批量追加同一篇：审稿标题、正文、换行、来源与自动配镜策略一致；旧六列稿改标题保留 `【M11】【M12】` 与逐句映射，正文移动/新增后对齐为 `M12,M11,新句待配镜`；AI 稿改标题后保留 `origin=ai_script`/`requiresLineMatching=true`/`【M31】`，正文修订后新句待配镜，再次开修订保留 `scriptId`/标题/正文。
  - HTTP 路由：`script-append` → `GET script-review` → `POST script-rewrite action=title` → 正文改稿 → 过期草稿 `409 conflict` → 确认 → 重开，标题/正文/`scriptId` 一致，响应带 `Cache-Control: no-store`。
  - AI 确认批次追加手写稿：`fixedCopiesOneKeys` 仅含旧 AI 稿；旧 AI 稿选 2 份返回“固定 1 份”，手写稿选 2 份保存成功，开修订确认后手写稿可保存 3 份而 AI 稿仍保持单份。
- 备注/既有环境风险：宽回归另跑 `viral-review-confirm`、`viral-review-edit`、`generation`、`output-two-versions`、`external-narration`、`manual-replacement`、`automatic-detail-shots` 均通过（7/8；`script-handoff` 失败于其既有小红书“缺少皮面近景”素材跳过断言）；`import-into-gap` 在其既有镜头缺口构造处返回 0 个缺口（0 !== 2），均不经过本次改动模块。`script-review` 页面测试所需生产构建在本工作树通过主仓库依赖 junction 运行，未修改生产数据。
