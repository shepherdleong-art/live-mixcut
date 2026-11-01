# 01: 一键分析入口与程序底稿合并

Status: ready-for-agent
Execution: resolved

**What to build:** 剪辑师在一个面板里导入素材、勾选素材、只选一个画面分析模型，点一次「分析素材」；程序先本地读文件名和素材表，随后对非口播素材做画面分析，并把结果按字段合并到右侧详情。界面采用左侧素材清单、右侧视频预览和完整结果的布局。视频导入入口保持原样。

**Blocked by:** None (can start immediately)

依据：[规格](../spec.md)

- [x] 去掉「根据文件名整理 / 分析视频画面」两个模式，只留一个「分析素材」按钮。
- [x] 只保留画面分析模型下拉；界面写明文件名整理由程序直接读、不调用模型、不花钱。
- [x] 保留原有「选择视频」「选择文件夹」导入入口和文件限额提示；导入流程不变。
- [x] 默认勾选选中脚本用到的素材；支持全选所有素材、取消全选、逐行勾选、恢复默认；取消全选后「分析素材」禁用；预览文件和不可用文件不能勾选。
- [x] 左侧素材清单点一行，右侧视频预览、文件名、状态和完整详情同步切换；视频预览完整显示，不被顶部控制卡或底部操作条遮挡。
- [x] 程序底稿先写入；非口播画面分析后按字段合并：画面说明优先，类别/口播判断来自底稿，卖点和动作合并去重。
- [x] 程序只比对编号、口播台词、全景标记等结构化冲突；画面成功后冲突只提示，不挡自动选片；只有程序底稿时仍然挡。
- [x] 人工说明不被画面分析覆盖；运行开始后选择冻结。
- [x] 运行记录能看到整理和画面两个计数。
- [x] 现有导入、画面分析和人工说明回归通过。

## Comments

- 2026-11-01：完成。开关与合并规则见 `lib/live-mixcut/formula/material-draft.ts`；执行器改为「本地底稿 → 画面分析 → 按字段合并」，运行记录新增 `progressJson`/`providersJson`（迁移 v8），接口改为 `bindingIds` + `visionProviderId`，界面按方案 B 重写。
- 证据：
  - `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-analysis.test.ts scripts/live-mixcut-content-pipeline.test.ts scripts/live-mixcut-material-bindings.test.ts scripts/live-mixcut-replacement.test.ts scripts/live-mixcut-execution.test.ts scripts/live-mixcut-generation.test.ts` → 6/6 通过。
  - `node scripts/independent-material-analysis.playwright.test.mjs`（生产构建 + 真实浏览器）通过：一键分析、勾选范围、停止/继续、人工说明保护、重启回读。
  - `./node_modules/.bin/tsc --noEmit` 与 `./node_modules/.bin/eslint` 改动文件通过。
  - 证据文件：`outputs/verification/04-analysis/report.json`、`material-understanding.png`。
- 2026-11-01：审查问题修复完成。画面提示词只新增编号与过滤后的素材表字段；纯口播和全缓存运行允许无视觉模型；失败按阶段与原因分组；清单和详情统一按 `logicalCode && inScope` 标记参与生成；生成缺口共用即时统计函数；术语统一为“声音方式”。
  - `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-analysis.test.ts scripts/video-analysis-frames.test.ts scripts/live-mixcut-material-speech.test.ts` → 3/3 通过；`node scripts/independent-material-analysis.test.ts` 通过。
  - `node node_modules/typescript/bin/tsc --noEmit`、改动文件 ESLint、`node scripts/build-production.mjs`、`node scripts/live-mixcut-packaging-settings.playwright.test.mjs` 均通过。
  - `node scripts/independent-material-analysis.playwright.test.mjs` 通过：纯口播/全缓存无模型、口播详情、7 条失败 6 组、初始 5 组、P7 不参与生成及临时勾选不变。证据：`outputs/verification/material-analysis-review-fixes/browser-01/`。

