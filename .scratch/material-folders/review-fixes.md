# 素材文件夹代码审查修复

- 日期：2026-11-13
- 集成分支：`codex/material-folders`
- 修复分支：`ticket/material-folders-review-fixes`
基线：`1c93b5e`

## 审查缺口与修复

1. **人工资料跨来源保护**
   - 同一素材的说明、类别、卖点、动作和口播判断改为按素材身份逐字段选择人工值，不再被另一来源后来的 AI profile 整份覆盖。
   - 说明仍保留可追溯的 `descriptionBindingId/descriptionProfileId`；详情保存以素材身份级有效值为基线，只锁定本次真正改动的字段。

2. **统一资料版本**
   - 新增 `bumpFormulaCollectionRevision()`。
   - 人工说明、分析结果、自动归类（包括用途不变但归类状态变化）、人工用途、批量用途、撤销、类型/平台/编号/有效片段、原声引用写入均推进同一个集合 revision。
   - 旧请求的核验能通过版本与输入指纹发现说明修改，不依赖导入版本。

3. **旧绑定资料兼容**
   - `getFormulaMaterialIndex()` 不再用文件名解析覆盖旧绑定的非空 `voLine/wide/wideExperience`。
   - 兼容布尔、`0/1`、`true/false` 旧值；只有缺失时才回落到文件名。

4. **平台限制按来源判断**
   - AI 判断池、补镜/替代池、定声音和排时间按脚本平台选择具体来源，并返回该来源的平台限制。
   - 按平台读取素材清单时，编号、文件名和平台限制都来自符合平台的实际来源；不再由素材级平台并集或另一份来源放宽。

## 验证结果

针对性数据/接口回归：

```text
17 个文件通过
```

覆盖 `material-view`、文件夹保存、批量撤销、资料详情、自动归类、原始口播引用、脚本交接、冻结快照、迁移兼容、平台素材清单、配镜、绑定、分析、原声、生成、导入与分析并发。新增回归包括：

- 跨来源人工说明 + 迟到 AI。
- 旧绑定非空 `wide/wideExperience/voLine`。
- 用途、说明、自动归类及归类状态推进统一版本。
- 同素材、不同来源平台和不同编号时，按平台选中正确来源。
- 同一素材一份来源抖音、一份来源小红书时，判断池、定声音和排时间均按选中来源判断。

浏览器回归（生产构建 + 临时数据根 + 真实 SQLite/媒体）：

```text
scripts/live-mixcut-material-folders.playwright.test.mjs
scripts/live-mixcut-material-auto-classify.playwright.test.mjs
scripts/live-mixcut-material-details.playwright.test.mjs
scripts/live-mixcut-script-handoff.playwright.test.mjs
scripts/independent-single-output.playwright.test.mjs
5/5 通过
```

质量门：

- `npm run typecheck`：通过。
- 相关改动文件 `npx eslint`：0 error / 0 warning。
- `git diff --check`：通过。
- `npm run build`：通过；仅有项目既有的两条 Turbopack NFT tracing 警告。

## 未验证与未执行

- 真实模型归类质量：未调用真实付费 AI/ASR/TTS，不用可控替身结果宣称准确率。
- 真实用户素材的真人画面、取段、原声与字幕观感：未执行真人复核。
- 正式导出、部署、推送、PR：均未执行。
- 父任务 01 保持原样，未修改或关闭。
