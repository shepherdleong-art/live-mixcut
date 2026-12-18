Status: ready-for-agent
Execution: resolved
Blocked by: 10

# 生成设置、逐条进度与正式检查成片交接

[实施规格](../spec.md) · [流程说明](../全流程说明.md) · [正式剪辑保护](../editor-regression.md)

沿用正式生成、检查成片和导出体系。把已审稿及计划依据接入现有设置、进度和定位，检查页仍由现有编辑器渲染。进度状态可从当前批次找回，不能新建一条只支持原型动作的制作链路。

优先检查 FormulaGenerationSettings.tsx、FormulaProductionSettingsPanel.tsx、FormulaGenerationProgressPanel.tsx、LiveMixcutTaskPanel.tsx、BatchStepReview.tsx、BatchUnifiedReviewWorkspace.tsx、BatchStepExport.tsx 及已有制作队列。根据当前分支核对实际位置，原型只用来理解用户操作。

## 验收

- [x] 保存后进入生成设置，脚本与勾选修订一致。修改选择、回素材处理和返回后，平台、份数、外部录音、语速音色试听、BGM、画幅、字幕、包装、贴纸、封面、锁定、LUT 及手工设置不丢失。
- [x] 策划与设置共用声音方式，后改声音时解释受影响口播和重算范围。最终配镜读已审文字与现行硬约束，人工编号公式与手工锁定继续有效，不能用策划候选直接替代最终取段。
- [x] 制作进度显示就绪、等待、配镜、配音、排时间、待补镜和失败，支持已有暂停、继续、停止、单项重试和原声核对。首条就绪即可进入现有完整时间轴，其他条继续制作；切页可回看进度，不抢焦点。
- [x] 在现有工作台定位 M84/M85 方向冲突、比较、换镜和撤销，未明确采用不覆盖。只改当前条；修改后旧审核结果不能放行新版本。不得删减四区和任一原有入口。
- [x] 只导出已通过的当前版。正式渲染使用原片，导出进度与制作进度分开。失败可重试、旧正式版可访问、返修标未导出、新版成功后更新。按完整剪辑清单逐项验证。

在 scripts/ 下优先扩展 live-mixcut-generation-progress.test.ts、independent-review-editing.playwright.test.mjs、live-mixcut-export-progress.playwright.test.mjs、independent-export-versioning.playwright.test.mjs。记录命令、使用的隔离数据和未覆盖范围。

## Comments

- 2026-12-18 实施与验证完成（`summary-c/t11`，起点 `ff1c621`、领取 `b7faca9`；未推送/未建 PR/未部署）。验证记录：`docs/verification/selling-point-summary-c/t11.md`、证据 `docs/verification/selling-point-summary-c/after-t11/`（typecheck/eslint/lint-full/schema-check/unit-tests/build/build-desktop 日志，Playwright 日志/报告/截图）。未改 schema/表（ADR 0012 校验通过）；保留旧工单证据。
- 实现：新增 `lib/live-mixcut/batch-voice-mode.ts`（选题策划文档 `voiceMode` 与生成设置 `production.audio.mode` 单读写来源：读取按较新时间取共享值，写入同步另一侧为追加修订，不改历史版本/其他设置）；`topic-plan-store.ts`/`settings-store.ts`/`external-narration.ts` 接入共享与影响范围说明（已写脚本数/原声口播句数、已审正文不改、需重新配镜/配音/排时间/重新审核）；`TopicPlanningPanel` 移除前端重复同步；`FormulaGenerationSettings` 支持 t10 审稿交接时「保存生成设置」（不启动生成）、默认采用共享声音方式、未保存改动（含勾选/份数/平台/音乐/声音包装）在回素材/切页刷新时保留、显示声音/外部录音/音色语速影响提示；`progress.ts`/进度面板/`LiveMixcutTaskPanel` 增真实任务 `attemptCount`/最近进度说明与「仅重试失败项（N）」按钮；`review-guidance.ts` 为 advisory 补既有行锚点定位。未重建/裁减四区、素材池、时间轴、属性、审核或导出表单。
- 交接契约：审稿 `ViralDraftSelection` 仅 `ready`（非编辑态/非空正文标题/已保存）可进设置，`prepareViralDraftGeneration` 再次硬校验并确认六列脚本；`FormulaGenerationSettings.save()/generate()` 走既有 `persistSettings`/`saveFormulaSettings` 与生成 POST，生成仍 `formula-generation/2` → 既有 `line-matching`/声音/排时间/预览/审核/导出；最终配镜不读取策划候选，人工编号公式/override lock 仍由 `formulaLineManualChoices` 保留；旧 `original` 声音模式只读兼容。
- 真实命令与结果（最终树，隔离短 TEMP `.t11tmp/t`，Playwright 各自临时数据根/合成视频/假模型）：`npm run typecheck`=0；`npx eslint <11 个改动/新增文件>`=0（0 problems）；`npm run lint`=1（**31 errors/39 warnings**，基线 31/40，无新增 error，少 1 个旧未用函数 warning）；`node scripts/fixtures/legacy-schema/build-lean-schema-sql.ts --check`=0；`npm run build`=0（Next 16.2.7、`Standalone static assets synced.`）；`npm run build:desktop`=0；相关单测 12/12 PASS（`live-mixcut-batch-voice-mode.test.ts`、`live-mixcut-generation-progress.test.ts`、`live-mixcut-review-guidance.test.ts`、`live-mixcut-production-settings.test.ts`、`live-mixcut-settings.test.ts`、`viral-topic-plan.test.ts`、`viral-topic-plan-api.test.ts`、`viral-topic-writing.test.ts`、`viral-copy-run.test.ts`、`viral-review-confirm.test.ts`、`viral-review-edit.test.ts`、`live-mixcut-line-matching.test.ts`；另核心 6 项 `production/narration/voice/execution` PASS）；扩展 `live-mixcut-topic-writing-review.playwright.test.mjs` PASS（136s；新增写稿后 PATCH 声音方式→影响说明→GET 生成设置同值→刷新经审稿回设置→保存按钮可见→切换声音影响提示；report: writePosts=2、draftCallCount=10、errors=0）；`live-mixcut-topic-planning-ui` PASS、`viral-review-edit` PASS、`viral-review-confirm` PASS、`independent-review-editing` PASS（44s，真实渲染）、`independent-review-recheck` PASS、`independent-export-versioning` PASS（66s，6 项真实正式导出/版本/归档）、`independent-batch-status` PASS（59s）、`live-mixcut-export-progress` PASS、`independent-external-narration-v2.test.mjs` PASS（50s）。
- 已知风险/未覆盖：未新增一条把 t10 写稿+正式公式生成+真实审片+正式导出串在同一浏览器夹具的“单条全链路”e2e；本单用扩展 t10 e2e 覆盖审稿→设置/共享声音/保存入口，用既有正式生成/进度/审片/导出套件与单测覆盖其后链路；`prepareViralDraftGeneration` 的 legacy ranking→确认→`formula-generation/2` 逐句配镜路径分段覆盖（`viral-review-confirm`/`live-mixcut-generation`/`line-matching`），未对 `topic-plan` 冻结来源单独跑完整生成+导出 e2e；未连真实收费模型/生产库；正式流水线无逐条预算字段未编造（仅真实尝试计数；写稿预算仍由 t10 总览显示）；新增批量重试失败项按钮未单独 Playwright 点击（单条重试既有套件覆盖）；`live-mixcut-script-handoff`/`viral-selling-points` 既有基线失败非本单引入、未尝试修复。
