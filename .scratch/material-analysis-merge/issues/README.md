# 素材分析合并与并发 · 交接与任务索引

Status: ready-for-agent

日期：2026-11-01
仓库：`/Users/liangpeijian/for-cc/实拍混剪-AI-movie-cutting`
分支：`integration/live-mixcut-extraction`
最近提交：`8ea2f7e docs: 记录任务 08 已合入集成分支`

## 任务列表

| 编号 | 任务 | 前置依赖 | 状态 |
| --- | --- | --- | --- |
| 01 | [一键分析入口与程序底稿合并](./01-combined-analysis-panel.md) | 无 | resolved |
| 02 | [并发、超时和失败隔离](./02-concurrency-timeout.md) | 01 | resolved |
| 03 | [口播原声区间与生成前检查](./03-voiceover-speech-range.md) | 02 | resolved |
| 04 | [性能收尾与 300 条验收](./04-performance-verification.md) | 03 | resolved |

依赖顺序：01 → 02 → 03 → 04。按 issue tracker 约定，领取时在对应文件写 `Execution: claimed`，验收完成后写 `Execution: resolved`。

## 当前状态

- 4 张 tickets 全部 `Execution: resolved`，实现与验收证据见各 ticket 的 `## Comments`。
- 全量实拍回归 56/56 通过；类型检查、lint、生产构建、生产浏览器验收均通过。
- 当前工作树有大量与本功能无关的既有修改；不要回退或清理它们。
- 本功能新增文件都在 `.scratch/material-analysis-merge/`（未跟踪），生产代码改动按各 ticket 记录。

## 权威文件

- [规格](../spec.md)
- 任务：[01](./01-combined-analysis-panel.md)、[02](./02-concurrency-timeout.md)、[03](./03-voiceover-speech-range.md)、[04](./04-performance-verification.md)
- [原型](../prototype.html)（一次性、假数据、不接后端；同级 `sample-preview.mp4` 是 41KB 示例视频，仅供原型播放）
- 旧约定：`../../实拍混剪新规矩/spec.md`。本规格取代其中「去掉根据文件名整理」和「口播余量 0.12 秒」两项。

## 已确认、容易做错的决定

1. **文件名整理不调用模型。** 由程序本地读文件名和素材表；界面只保留一个「画面分析模型」下拉。不要重新引入文字模型选择器或文字模型调用。
2. **界面采用原型方案 B。** 左侧素材清单表格，右侧视频预览 + 完整详情；点左侧行切换右侧。视频预览不能被顶部控制卡或底部操作条遮挡。
3. **导入入口保持原样。** 顶部保留「选择视频」「选择文件夹」和原有文件限额、重复跳过提示；不改导入流程。
4. **选择操作：** 全选所有素材 / 取消全选 / 恢复默认。默认是选中脚本用到的素材；取消全选后「分析素材」禁用；手动选择只影响本次分析，不影响生成前检查。
5. **冲突：** 只做程序可核对的结构化冲突（编号、口播台词、全景标记）；不再自动检测「双人位 vs 三人位」这类语义冲突。画面成功后冲突只提示、不挡自动选片；只有程序底稿时仍然挡。
6. **口播：** 入出点以原声识别为准，实际说话优先于文件名台词；有效片段 = 实际说话起止各加 0.2 秒，夹在倒数和结尾口令之外，不超出素材时长。原 0.12 秒改为 0.2 秒，生成设置里的默认边距同步改 200ms。
7. **生成前检查：** 原声＋配音模式下，选中脚本用到的口播缺区间要拦生成；统一配音模式不拦；非口播缺画面分析仍按现有规则拦。
8. **并发：** 画面和口播共用一个 4 路工作池；单条超时（画面 3 分钟、口播 10 分钟）；去掉整轮 15 分钟总超时；429 退避降速；保留「同一模型最多两批同时分析」。
9. **性能：** 托管副本原片核验改成一次 SHA-256 + 文件身份复核；外部链接原片保持两遍；同一素材本轮只核验一次；数据库单写队列、批量提交；运行中轮询只取轻量进度。

## 相关代码入口

- 素材分析执行器：`lib/live-mixcut/formula/material-notes.ts`
  - 单入口：程序底稿 → 画面分析 → 口播识别；画面与口播共用一个 4 路工作池；单条超时；结果每 8 条批量提交。
- 画面分析缓存：`lib/live-mixcut/formula/material-analysis.ts`
- 原片核验（托管副本一次哈希、外部链接两次）：`lib/live-mixcut/formula/candidate-media.ts`、`candidate-cache.ts`
- 口播原声识别与清洗：`lib/live-mixcut/formula/source-speech.ts`、`speech-store.ts`、`speech-provider.ts`、`lib/live-mixcut/source-speech-clean.ts`
- 分析范围（默认选中脚本用到的编号）：`lib/live-mixcut/formula/analysis-scope.ts`
- 素材可用性/冲突：`lib/live-mixcut/formula/material-content.ts`（画面分析成功后冲突只提示，不挡自动选片）
- 当前导入/分析界面：`components/live-mixcut/formula/FormulaVideoImportPanel.tsx`
- 生成设置与生成前检查：`components/live-mixcut/formula/FormulaGenerationSettings.tsx`
- 口播余量：`lib/live-mixcut/scheduling/arrange-time.ts`（`SPEECH_MARGIN_US = 200_000`）与 `lib/live-mixcut/formula/timing-settings.ts`（默认 200）
- 现有回归：`scripts/live-mixcut-material-analysis.test.ts`、`scripts/independent-material-analysis.playwright.test.mjs`、`scripts/live-mixcut-content-pipeline.test.ts`

## 下一步

1. 功能已按 01 → 04 全部完成并验收，无需继续拆分任务。
2. 如需提交，先由用户确认提交范围；不要把工作树里与本功能无关的修改一起提交。

## Suggested skills

- `tdd`：本仓库有同名测试和红绿习惯，实施 01–04 时优先测试先行。
- `TRAE-browseruse`：生产浏览器验收界面时使用；现有仓库也有 Playwright 用例，可先用 Playwright。
- `code-review`：每个 ticket 完成后做一次规格/标准审查。
- `diagnosing-bugs`：遇到难以静态定位的运行时问题再用。
- 不需要再调用 `to-spec` / `to-tickets`；规格和 tickets 已存在。

## 注意事项

- 用户是中文沟通；回复和代码注释用中文。
- 用户偏好极简界面、不要重复控件；按钮文案要简短（主按钮就叫「分析素材」）。
- 不要提交或清理工作树里与本功能无关的修改；本功能只动 `.scratch/material-analysis-merge/` 和后续按 tickets 指定的生产代码。
- 原型是设计参考，不是生产代码；不要把原型直接搬进项目，按规格重写。
- 测试不要调用真实收费模型；外部模型用可控响应，FFmpeg/SQLite/媒体真实执行。
- 没有需要保留的密钥或个人信息；不要把 `.env.local` 内容写进任何文档。
