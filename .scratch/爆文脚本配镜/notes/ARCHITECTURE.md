# AI 写脚本：实施架构与协作约定

日期：2026-11-09。规格：[../spec.md](../spec.md)；任务索引：[../issues/README.md](../issues/README.md)。

本文件是实施期的共享约定。**规格是唯一功能依据**，这里只补「文件放哪、谁拥有、怎么接」，
避免多个实施代理改同一处。有冲突时以规格为准，并在任务 Comments 里记下偏离。

## 1. 分支与工作树

- 集成分支：`integration/viral-script`，基线提交 `8b4ea9b`。
- 主检出目录（保留未提交的无关修改，不要动、不要提交）：
  `/Users/liangpeijian/for-cc/实拍混剪-AI-movie-cutting`
- 集成工作树：主检出目录下 `.worktrees/integration`。
- 每个任务一个分支 + 一个工作树，**分支基于 `integration/viral-script`**：

```sh
cd /Users/liangpeijian/for-cc/实拍混剪-AI-movie-cutting
git worktree add .worktrees/ticket-02 -b ticket/02-material-catalog integration/viral-script
ln -sfn ../../node_modules .worktrees/ticket-02/node_modules
```

- `.worktrees/` 已在本地 `.git/info/exclude`、`eslint.config.mjs` 忽略；**不要提交它**。
- 开工前确认工作树基线：`git -C .worktrees/ticket-NN log --oneline -1` 应是集成分支或更新的合入提交；
  不是就从集成分支重开分支（任务文件里的 `Execution: claimed` 先写）。
- 完成前把集成分支最新提交合进自己的分支（`git merge integration/viral-script`），解决冲突后再报告。
- 只提交本任务范围内的文件；工作树里与任务无关的既有修改不要回退、不要一起提交。

## 2. 跑法

```sh
cd .worktrees/ticket-NN
node scripts/<同名测试>.test.ts        # 单元/阶段测试：真实 SQLite、文件、FFmpeg；外部模型用假回答
npx tsc --noEmit                       # 类型检查（仓库约定改哪个文件先跑同名测试）
npx eslint <改动文件>                  # 提交前
npm run build                          # 生产浏览器测试前要构建
```

生产浏览器测试（Playwright）先 `npm run build`，再 `node scripts/xxx.playwright.test.mjs`，
测试自己启动 `.next/standalone/server.js`。**不调用真实收费模型**；外部模型一律本机回环替代。

## 3. 数据模型（已建好，不要重复建表）

基础提交已加迁移 v10：`lib/live-mixcut/schema-v10-sql.ts`（在 `schema.ts` 注册），包含本功能全部表：

- 应用级：`live_mixcut_viral_template_libraries`（版本）、`..._template_entries`（条目/状态/停用）、
  `..._template_style_cache`（文风分析缓存）。
- 任务级：`..._detail_images`（详情页图片）、`..._selling_point_libraries`（卖点库版本）、
  `..._selling_points`（卖点/限定/勾选）、`..._extract_runs`（提取运行）、
  `..._comparisons`（卖点对照素材、口播对照；kind 区分）。
- 批次级：`..._write_runs`（写脚本运行）、`..._scripts`（AI 脚本/份次/文案行/配镜/标记）、
  `..._rankings`（每行相关度缓存）、`..._script_edits`（编辑记录）、`..._confirmations`（确认）。

用法约定：

- JSON 字段用 `json_valid` 约束；复杂结构放 JSON（`linesJson`、`arrangementJson`、`flagsJson` 等），
  不要为每个小结构加表。
- 版本号：任务级按 `UNIQUE(projectId, revision)`，应用级按 `UNIQUE(revision)`，当前版本取最大 revision。
- 确认 AI 脚本时**必须**复用现有脚本导入会话：用 `createFormulaImportSession` + `confirmFormulaImportSession`
  （在内存里用 exceljs 生成六列 xlsx 再走导入），不要新写一套给下游读的脚本存储。
- **只有确实需要加列/加表时**才追加迁移，且用任务的预留版本号：
  04→v11、05→v12、06→v13、07→v14、08→v15、09→v16。新增迁移文件 + 在 `schema.ts` 里按版本升序注册；
  不要改已合入的 v10。

## 4. 文件所有权（避免并发冲突）

| 任务 | 主要新增/修改的文件 |
| --- | --- |
| 01 | `docs/adr/0003-*.md`、`GLOSSARY.md`（只改文档） |
| 02 | `lib/live-mixcut/formula/parse.ts`（文件名解析）、新增 `lib/live-mixcut/viral/material-catalog.ts`、`lib/live-mixcut/viral/platforms.ts`；`components/live-mixcut/formula/FormulaVideoImportPanel.tsx`（显示分组/平台）；`app/api/live-mixcut/batches/[id]/formula/materials/route.ts` 只加字段；测试 `scripts/viral-material-catalog.test.ts` |
| 03 | 新增 `lib/live-mixcut/viral/planner.ts`、`lib/live-mixcut/viral/planner-types.ts`、`lib/live-mixcut/viral/copy-check.ts`；测试 `scripts/viral-planner.test.ts`、`scripts/viral-copy-check.test.ts`。**只写纯函数，不读库、不调 AI、不碰文件** |
| 04 | 新增 `lib/live-mixcut/viral/templates.ts`、`lib/live-mixcut/viral/template-import.ts`；`app/api/viral-templates/**`；`components/settings/ViralTemplateSettings.tsx`、`app/settings/page.tsx`（加一节）；测试 `scripts/viral-templates.test.ts`、小 xlsx 夹具 |
| 05 | 新增 `lib/live-mixcut/viral/detail-page.ts`、`lib/live-mixcut/viral/selling-points.ts`、`lib/live-mixcut/viral/tiling.ts`；`app/api/live-mixcut/viral/detail-pages/**`、`app/api/live-mixcut/viral/selling-points/**`；新增 `components/live-mixcut/viral/ViralScriptPanel.tsx`（来源二选一的外壳 + 详情页/卖点 UI）、`SellingPointPanel.tsx`；`components/live-mixcut/formula/FormulaImportPanel.tsx` 接外壳；测试 `scripts/viral-selling-points.test.ts` |
| 06 | 新增 `lib/live-mixcut/viral/comparisons.ts`；`ViralScriptPanel`/`SellingPointPanel` 内加显示；API 加在 05 的路由下；测试 |
| 07 | 新增 `lib/live-mixcut/viral/copywriter.ts`、`lib/live-mixcut/viral/copy-run.ts`、`components/live-mixcut/viral/WriteScriptPanel.tsx`；`ViralScriptPanel` 内挂载；测试 |
| 08 | 新增 `lib/live-mixcut/viral/schedule.ts`（调 03）、`review.ts`、`confirm.ts`、`components/live-mixcut/viral/ScriptReviewTable.tsx`；`ViralScriptPanel` 内挂载；测试 |
| 09 | 在 08 的文件上做编辑能力（改文案/换镜头/删除/补写/修订），新增 `lib/live-mixcut/viral/review-edit.ts` |

跨任务共享的**类型约定**（实现时按实际需要扩展，但别改语义）：

```ts
// 平台：'淘宝信息流' | '抖音' | '小红书' | '详情页'
// 文件名平台标注：'抖快'→抖音；'淘宝信息流'/'小红书'/'详情页'照原名；'全平台'或没写 = 不限
// 素材分组：文件名第 3 段（如「悬念-抗造」）；平台标注=第 4 段；不是这个格式时分组为空、平台不限、不报错

interface ViralMaterialItem {              // 02 产出，07/08 消费
  assetId: string; contentFingerprint: string;
  logicalCode: string; category: string;   // G / GB / P / S / VO …
  group: string;                            // 素材分组
  platforms: string[];                      // [] = 不限
  fileName: string;
  description: string;                      // 画面描述
  sellingPoints: string[]; actions: string[];
  usableInUs: number | null; usableOutUs: number | null;
  voiceOver: boolean; voLine: string | null; // 文件名里的口播台词
  speechText: string | null;                 // 清洗后的实际原声
  missing: string[];                         // 缺画面分析/原声识别时写缺什么
}

interface ViralCopyLine {                  // 07 产出，03/08 消费
  index: number; text: string;
  paragraph: 'hook' | 'pain' | 'selling_point' | 'cta' | string;
  sellingPointIds: string[];
  isVoiceOver: boolean; voIndex: number | null; // 逐字写着某句口播台词时的台词序号
}
```

## 5. 界面挂载

- 第一步（`activeStep === 0`）的脚本区在 `FormulaImportPanel` 的 `step === 1` 卡片。
- 新增「脚本来源」二选一：`导入脚本表`（现有流程原样保留）/ `AI 写脚本`。
  二选一的外壳由 **05** 建在 `components/live-mixcut/viral/ViralScriptPanel.tsx`，
  并在 `FormulaImportPanel` 里挂载；07/08/09 只在这个外壳里加自己的区块（各自新建组件）。
- 设置页新增「爆文模板库」一节由 **04** 加在 `app/settings/page.tsx`，组件放 `components/settings/`。

## 6. 测试与验收

- 外部模型：测试里用假回答；绝不调用真实收费模型。SQLite、文件、FFmpeg 真实执行。
- 先红后绿：先写失败测试，再实现。测试文件名与模块同名，放 `scripts/`。
- 每个任务完成时：验收项全勾、证据写进任务文件 `## Comments`、`Execution: resolved`。
- 不用真实业务数据、真实详情页和真实文案进仓库；测试用编造内容。
- 生产浏览器测试：按 04/05/07/09 的验收跑；没有 `page.route` 替身业务 API。

## 7. 风险提醒

- 下游**一律不改**：确认后的 AI 脚本就是现有六列脚本行；选片、定声音、配音、排时间、审片、导出不动。
- ADR-0001/0002 不变；AI 脚本每行固定 1 份（多出的份数已经是独立行）。
- 不搬 creative studio 的标准生成、痛点 15 秒、知识库、受众画像、卖点提炼层；运行时不读它的数据/配置/代码。
  开发期可以参考 `~/for-cc/creative-studio` 的源码，但不要复制成运行期依赖。

## 8. 下游事实（08 用得上，免得走弯路）

- 生成时每条脚本的份数来自 `live_mixcut_formula_settings` 的 `selections`（`FormulaGenerationSettings.tsx`
  对新脚本默认 `copies: 1`）。AI 脚本确认成普通脚本行后，默认就是 1 份，不需要改下游。
- 「确认」最省事、也最能保证「和导入一份同样内容的脚本表完全一样」的做法：
  在内存里用 exceljs 生成六列（序号、平台、镜头数、预估时长(s)、画面分镜(逻辑镜号组合)、脚本文案）的 xlsx，
  再走 `createFormulaImportSession` + `confirmFormulaImportSession`，最后把 `live_mixcut_viral_confirmations`
  记一行。下游读到的就是普通 `live_mixcut_formula_import_sessions`。
- 生成前检查已经在 `captureInput` 里：有待确认预览、素材没分析完、原声缺区间都会拦；
  AI 脚本没确认时按没有脚本导入处理，第二步自然不能生成。
- 口播台词逐字写进行：`FormulaScriptRow` 只存整段 `bodyText`，行级是下游 `splitBatchScriptSentences`
  再切的；所以 AI 脚本的 `bodyText` 必须是最终成句文本，口播台词那一句要和素材文件名里的台词逐字一致，
  08 不要在下游再做改写。
- `copyIndex` / `scriptNumber` 由公式生成按脚本行分配；AI 脚本的多份已经拆成独立行，确认时每行只写一条。

## 9. 文本模型与测试范式（06/07/08 用得上）

- 文本模型统一走 `lib/media-core/adapters/text-json.ts`：
  - `listTextJsonModels()` 拿模型身份；`resolveTextJsonModel(providerId, { projectId, refType, refId })` 得到
    `TextJsonModel { id; name; model; complete({ systemPrompt, userPrompt, signal }): Promise<unknown> }`。
  - 需要结构化 JSON 时让它返回 JSON，并在自己的模块里做严格解析：只认白名单字段，对不上号的行号/编号/assetId
    丢掉，不报错；整体结构不对才算失败、可重试一次（照 `lib/live-mixcut/formula/judgment.ts` 的写法）。
  - 缓存键：`sha256(JSON.stringify({ 版本号, providerId, model, 排序后的输入 }))`，存表（本功能用
    `live_mixcut_viral_comparisons` / `_rankings` / `_template_style_cache`）。同样的输入和模型不再调用模型。
- 假模型测试范式（不要起 HTTP 服务）：测试里直接构造
  `{ id, name, model, async complete({ systemPrompt, userPrompt }) { calls.push(...); return replies.shift(); } }`
  传给被测函数；模块只依赖接口，不自己 resolve 真实 provider。参考 `scripts/live-mixcut-judgment.test.ts`。
- 句子与时长：下游用 `splitBatchScriptSentences`（`lib/live-mixcut/script-sentences.ts`）按 `。！？!?；;` 或换行切句。
  AI 脚本的 `bodyText` 必须一行一句（换行分隔），口播台词那一行要和文件名台词逐字一致，不要在下游再改写。
  字数口径按规格每秒约 4 字（写文案），配镜估算按每秒 4.1 字（工单 03）。
- 回归：`node scripts/live-mixcut-port/run-tests.mjs --all` 跑全部 `live-mixcut-*.test.ts`，每个独立临时数据根；
  改完共享模块后必跑。`npx tsc --noEmit`、`npx eslint <改动文件>` 照旧。
