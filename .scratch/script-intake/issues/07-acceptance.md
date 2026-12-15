Status: ready-for-agent
Execution: resolved
Blocked by: 04, 05, 06

# 07 验证两条录入路径与旧流程回归

依据 [功能规格](../spec.md)。

使用 [实测依据](../sharpen.md) 和规格中的样表路径。真实样表只读，测试数据用隔离批次。优先复用 `scripts/live-mixcut-script-review.playwright.test.mjs`、`live-mixcut-script-handoff.playwright.test.mjs` 及 workbook、script-readiness、generation、line-matching 同类测试。独立读取原表作为预期值，不能用待测解析器生成预期。

## 验收条件

- [x] 样表保存重开后逐行比对全部 40 对标题和正文，顺序、段落、内容差异为 0。覆盖正文以标题开头和不开头的两类稿。
- [x] 正式页面完成 Excel 导入 40 条后手动追加 1 条，以及手动批量后再导表。核验取消、失败重试、勾选、份数、改稿、搜索及刷新。
- [x] 混合批次实际走到生成请求与逐句配镜，旧公式导入和 AI 写脚本回归通过。明确区分模拟验证与实机结果。
- [x] 记录命令、运行环境、实测数量和差异、界面证据、未通过项及原因。真实样表不可用时照常运行合成用例，真实验收项保持未勾选。

## Comments

### 2026-12-15 工单 07 独立验收与实现记录

#### 运行环境与范围

- 环境：Windows 10.0.19045（win32），Node v22.22.3，npm 10.9.8，Python 3.14.3，openpyxl 3.1.5；隔离工作树 `I:\实拍混剪工作台-PUIKIN\.worktrees\t07-acceptance`，分支 `t07/acceptance`，基线 `3e9a572`（含 01～06）。全部测试使用临时隔离 SQLite/临时数据根，未触碰生产批次。
- 真实样表只读路径：`P:\06 品牌部\14 X美工策划盘\【16】内容摄制组\【2】2026年\【1】项目\【6】AI项目\【5】1品多条实拍测试\XM1A-抖音合拍项目\XM1A抖音AI混剪40条脚本-标题+文案-V3-含钩子口令-反馈.xlsx`。独立 Python/openpyxl 读取器 `scripts/live-mixcut-script-intake-real-oracle.py` 只读「40条抖音脚本」B2:C41，按原行号取 40 对标题/正文，只统一 CRLF/CR→LF，不调用待测解析器生成预期；正文未输出到报告或提交到仓库。实测工作簿三页 `40条抖音脚本/数值口径校准/口令使用说明`，40 行均有内容，正文 4～13 行，26 篇正文以标题原文开头；第 2 行有标题前缀，第 18 行无前缀。
- 模拟验证边界：混合批次逐句配镜使用本机回环可复现测试模型 `fixture-acceptance/1`（`fixture-local-key`，不调用真实收费模型）；它只证明生成请求、平台筛选、正文/干扰列边界、配镜接收、落库与选片交接，不代表真实配镜质量。合成 40 条回退表/移动表头交换列/双正文候选用于合成工作簿与 API 用例；真实样表运行结果单独记录。

#### 新增与修改

- `scripts/live-mixcut-script-intake-acceptance.playwright.test.mjs`：生产构建 + 隔离 SQLite 的全链路页面验收。真实样表可访问时只读导入真实样本；不可访问时自动改用同结构 40 条合成表，并在 `report.json` 标记 `sample.mode=synthetic`、`status=unavailable`。
- `scripts/live-mixcut-script-intake-acceptance.test.ts`：不依赖 P 盘的合成工作簿 + 公共 API 验收，含自动预览、保存/重开 40/40、表头第 3 行交换列别名、双正文候选手选、取消零写入、过期版本/缺标题拒绝与同 requestId 幂等重试。
- `scripts/live-mixcut-script-intake-real-oracle.py`：独立的只读 openpyxl 预期值读取器（不提交样表内容）。
- `lib/live-mixcut/visual-detail.ts` + `scripts/live-mixcut-visual-detail.test.ts`：修复 `live-mixcut-script-handoff` 第 409 行基线失败。最小根因是 `showsSurfaceContact` 不认“手指划过皮面”，导致「沙发 P3」视觉摘要无法作为皮面句近景依据而跳过小红书成片；补入“划过”并增加直接回归测试。道具猫爪划过仍不认作手部接触。
- `components/live-mixcut/formula/ManualScriptDialog.tsx`：修复工单 04 页面回归稳定暴露的焦点竞争：点击“再加一条”后 rAF 延迟聚焦标题，会在快速输入时把刚进入正文框的焦点抢回标题，导致 40/41 且正文内容落入标题框。现仅当焦点尚未进入标题/正文编辑器时才自动聚焦新标题。

#### 真实样表与合成用例结果

- 真实样表验收（`node scripts/live-mixcut-script-intake-acceptance.playwright.test.mjs`，PASS，`sample.mode=real`）：正式页面导入 40 条 → 保存 → 手动追加 1 条共 41 条 → 停止并重启生产服务、重新打开页面/批次 → 逐行比对全部 40 对标题与正文。前后两次比对均为 40 行、`titleDiffs=0`、`bodyDiffs=0`、`orderDiffs=0`、`prefixDiffs=0`、`diffCount=0`。第 2 行标题前缀保留且出现次数为 1（与 oracle 一致），第 18 行正文不以标题开头；顺序和段落逐行一致，第 41 条手动稿重启后仍为「验收手添01」。
- 合成工作簿/API（`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-intake-acceptance.test.ts`，PASS）：不读取 P 盘，使用手写 40 行字面 fixture 作 oracle；自动认列 40/40；表头移到第 3 行、`发布标题`/`正文` 别名且两列交换后仍 40/40；双正文候选（`文案`/`口播文案`）不自动拼接、手选前 0 写入、手选后只取指定列；预览/取消不改 revision/不留草稿；过期 revision 409、缺标题 400 均零写入；同 requestId 重试仅新增一次，41 条重开逐行与 oracle 0 差异。所有预期来自独立手写值，不用待测解析器生成预期。

#### 正式页面端到端（工单 07 验收脚本）

- 批次 A（真实样表）：Excel 40 条导入/确认 → 手动追加 1 条 → 重启重开；标题/正文/顺序 0 差异，标题“验收手添01”可搜索，正文完整显示。
- 批次 B（合成变体）：另建批次 Excel 预览取消零写入；手动批量 3 条首次响应被模拟丢失（服务端已落库 3 条），弹窗保留输入，原 requestId 重试共 2 次请求仍为 3 条；随后 Excel 导入 2 条共 5 条。改标题「手批标题01改」与全文「手批正文01改稿第一段/第二段」确认后刷新仍一致、scriptId 不变；只勾选第 1、3 条、份数 2/3 保存后刷新仍为 2 条 5 份，复选框/份数控件状态一致；改后标题与另一篇正文均可搜索。
- 批次 C（混合批次）：页面导入旧六列稿（序号 10、平台抖音、公式 D1/D2，保留 `formula_table`/`requiresLineMatching=false`），再两列导入 2 篇手写稿（原稿仅取标题/文案，钩子/反馈/生成口令干扰列不进入；共 3 条）。只勾选旧稿与「混合手写稿一」（序号 10、11），未选「未选新稿T07」（序号 12）。
- 缺平台统一选择浏览器实测：进入生成设置时统一平台为空，所选脚本表显示旧稿“抖音”、新稿“待选择”，出现「所选脚本缺少平台，请在生成设置中统一选择平台后再生成。」且「生成」禁用、就绪为 2 条中 1 条可生成/1 条缺口。选择统一平台「小红书」后（未修改数据库中新稿自身平台），就绪即时变为可生成 2 条、缺口 0，旧稿仍保持“抖音”，新稿显示“小红书（统一）”；选择已配置的配音供应商/音色后「生成」启用。此时 API 读新稿仍无自身平台。
- 实际生成与逐句配镜：点击「生成」发出真实 `POST /formula/generation` 返回 200（`outputCount=2`）。冻结请求 `settings.platform=小红书`、旧稿平台 `抖音`、新稿平台 `小红书`；未选稿不在请求。后台任务实际完成选片后，旧稿固定配镜文档为 `D1,D2`、`modelIdentity=null`（未调配镜模型）、选片 `selected`；新稿为 `X1,X2`、两行 `matched`、模型 `fixture-acceptance/1`、选片 `selected`。可复现模型仅收到 1 次逐句配镜调用，提示中平台为小红书、素材仅 `X1/X2`、正文仅两行手写正文；独立标题、未选稿、旧公式稿及钩子/反馈/口令标记均未进入提示。证据只证明交接与接收结果，不证明真实模型配镜质量。

#### 回归命令与结果

- 定向 Node 套件：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-workbook.test.ts scripts/live-mixcut-workbook-mapping.test.ts scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-generation-material-snapshot.test.ts scripts/live-mixcut-line-matching.test.ts scripts/live-mixcut-script-generation.test.ts scripts/live-mixcut-script-review.test.ts scripts/live-mixcut-script-review-edit.test.ts scripts/live-mixcut-script-handoff.test.ts scripts/live-mixcut-script-intake-preview.test.ts scripts/live-mixcut-script-intake-preview-api.test.ts scripts/live-mixcut-script-append.test.ts scripts/live-mixcut-script-append-api.test.ts scripts/live-mixcut-script-contract.test.ts scripts/live-mixcut-automatic-detail-shots.test.ts scripts/live-mixcut-visual-detail.test.ts scripts/live-mixcut-script-intake-acceptance.test.ts` → `18/18 通过`（含修复后的 `live-mixcut-script-handoff.test.ts`）。
- 补充 AI/旧流程 Node 套件：`node scripts/live-mixcut-port/run-tests.mjs scripts/viral-review-confirm.test.ts scripts/viral-review-edit.test.ts scripts/viral-copywriter.test.ts scripts/live-mixcut-script-rewrite.test.ts scripts/live-mixcut-script-ai-mixed-copies.test.ts scripts/live-mixcut-settings.test.ts scripts/live-mixcut-input-revision.test.ts scripts/live-mixcut-external-narration.test.ts scripts/live-mixcut-import.test.ts scripts/live-mixcut-import-session.test.ts scripts/live-mixcut-script-line-shots.test.ts scripts/live-mixcut-script-line-align.test.ts scripts/live-mixcut-generation-boundary-snapshot-v2.test.ts` → `13/13 通过`。
- Playwright：`node scripts/live-mixcut-script-intake-acceptance.playwright.test.mjs` → PASS（真实样表，3 组全链路）；`live-mixcut-script-intake.playwright.test.mjs` → PASS（15 组，修复手动弹窗焦点后复测）；`live-mixcut-script-review.playwright.test.mjs` → PASS；`live-mixcut-script-review-edit.playwright.test.mjs` → PASS；`live-mixcut-import.playwright.test.mjs` → PASS。
- 静态/构建：`node scripts/build-production.mjs` 退出码 0（仅既有 2 条 Turbopack NFT 追踪警告）；`node ../../node_modules/typescript/bin/tsc --noEmit` 退出码 0；定向 ESLint（上述改动/新增文件）退出码 0。
- `live-mixcut-script-handoff` 第 409 行判定：先在同一测试的临时分离基线工作树 `c061a99` 复现同样失败，再在 HEAD 复现；`git diff c061a99..HEAD` 显示相关配镜/视觉逻辑未被 01～06 改写，确认是基线既有问题。根因与最小修复见上；修复后 `live-mixcut-script-handoff.test.ts` 全量通过，AI 写稿→配镜→确认链路恢复可回归。

#### 界面证据（本地忽略目录，不入库）

- 目录：`outputs/verification/18-script-intake-acceptance/`。
- 07 主证据：`report.json`、`01-real-xlsx-preview.png`、`02-import-40-plus-manual.png`、`03-reopen-diff0.png`、`04-manual-failure-retained.png`、`05-manual-batch-then-excel.png`、`06-batchB-edited.png`、`07-batchB-refreshed-selection.png`、`08-mixed-legacy-import.png`、`09-mixed-manuscripts-imported.png`、`10-mixed-platform-missing.png`、`11-mixed-platform-selected.png`、`12-mixed-generation-started.png`、`server.log`。
- 工单 04 回归证据：`04-intake-ui/`（8 张截图与 `report.json`）。
- AI 写稿浏览器交接运行日志：`ai-script-handoff/`（含 `01-material-pool.png`、`draft-review.png`、`failure.txt`、`failure.png`、`server.log`）。

#### 未通过项与说明

- 本功能无未决失败项；真实样表在主工作树可只读访问并已完成 40/40 真实验收，若后续在无 P 盘环境复跑，同一脚本会自动改用同结构合成表并记录 `sample.mode=synthetic`，不会伪报真实样表已验。
- 既有 `scripts/live-mixcut-script-handoff.playwright.test.mjs` 在点击「生成」后于第 472 行断言“生成开始前不请求排序模型”失败，日志显示 `ranking` 被 `prepareViralDraftGeneration` 调用。核对 `git diff c061a99..HEAD`：该调用链、确认路由和此测试文件均未被 01～06 改动，`prepareViralDraftGeneration` 现行实现会在确认前调用 `scheduleViralReview` 准备公式；这是基线旧断言与现行生成确认链路的既有不一致，不是本功能回归，也不是 AI 写稿链路不可用（Node `live-mixcut-script-handoff`、viral-review-confirm/edit、viral-copywriter 与混合批次页面均通过）。建议另行处理该既有 Playwright 旧断言，未在本单掩盖或改写它。

### 2026-12-15 代码评审修复与最终完整回归

- 代码评审后已完成并合入 `t08/review-fixes`：无预估时长按实际声音排时间（不再被排时间阻断）；多篇同平台新稿逐稿校验平台；主片规则不再扫描低分候选越权；旧冻结 AI 请求缺单稿字段时保留历史回退；手动与 Excel 两个入口的 409 冲突支持保留输入后“刷新版本并重试”；抽取共享请求限长与脚本会话复制助手。
- 最终完整 Node 套件命令：`npm test`（隔离集成工作树，Windows 10.0.19045、Node v22.22.3）。首次运行 179/185：4 项失败仅因新工作树未带忽略目录 `packaging/node_modules` 与 `packaging/runtime`；补齐到主工作区既有资源后，这 4 项（`live-mixcut-narration-stage`、`live-mixcut-output-packaging`、`packaging-render`、`packaging-runtime-assets`）复跑全部通过。
- 完整套件暴露本功能一处旧平台兼容回归：`live-mixcut-video-formats` 使用旧六列平台名“本地验收”，新稿平台必填校验误拦。已用最小修复保持旧六列表“非空但不在四平台内的历史平台名”按旧的不限平台规则放行，同时新自动稿缺平台仍须统一选择；补入 `live-mixcut-script-readiness.test.ts` 回归后，`live-mixcut-video-formats` 与相关就绪/生成测试 `7/7` 复跑通过。
- 第 185 项 `live-mixcut-take-ranges.test.ts` 在隔离基线工作树 `3c405c2` 同样于第 300 行 `'B1' !== 'B2'` 失败，确认是既有基线问题，与本次改动无关；未在本单修改该无关模块。
- 最终生产构建与浏览器回归：`node scripts/build-production.mjs` 退出码 0（仅既有 2 条 Turbopack NFT 追踪警告）；`live-mixcut-script-intake.playwright.test.mjs`（18 组）、`live-mixcut-script-intake-acceptance.playwright.test.mjs`（`sample.mode=real`，3 组全链路）、`live-mixcut-script-review.playwright.test.mjs`、`live-mixcut-script-review-edit.playwright.test.mjs`、`live-mixcut-import.playwright.test.mjs` 全部通过；`live-mixcut-script-handoff.playwright.test.mjs` 复验仍到达既有基线断言第 472 行“生成开始前不请求排序模型”（同一调用链与测试未由 01～06 改动）；`node ../../node_modules/typescript/bin/tsc --noEmit` 与最终改动 ESLint 退出码 0。

### 2026-12-15 代码评审修复（工单 01–07 联合回归）

- 范围与基线：在隔离工作树 `I:\实拍混剪工作台-PUIKIN\.worktrees\t08-review-fixes`（分支 `t08/review-fixes`，基线 `887e4e6`）按评审确认项修复；未改动任何已有验收勾选项，也未扩大 `lib/live-mixcut/visual-detail.ts` 的改动。

#### 逐项处理

1. **无预估时长排时间**：`timeline-store.ts` 不再对缺 `targetDurationSec` 且有默认空覆盖的新稿抛错，冻结目标写为 `null`；`duration.ts` / `timeline.ts` / `timeline-ranges.ts` 在无目标时按实际原声/配音读完决定正文长度，静音槽位保留既有 13 帧最短规则，不按 15 秒等任意值补长，结果 `duration.target=null` 且不产生虚构目标偏差。新增 `live-mixcut-manuscript-timeline.test.ts` 用真实手写成稿链、真实素材与 6.4 秒 WAV 走 `queueFormulaTimeline` → timeline 阶段：正文 160 帧、总长 180 帧（7.2 秒）、目标为 `null`、完整配音 6.4 秒和两条字幕均在；`live-mixcut-timeline.test.ts` 另验无目标静音槽位为 13 帧、1 秒配音结果恰为 25 帧。
2. **多篇同平台自动稿范围**：`analysis-scope.ts` 改为逐稿校验有效平台，再对去重后的有效平台集合收集可用候选编号；两篇同为小红书时不再因平台数小于稿数退回整批素材。新增 `live-mixcut-analysis-scope.test.ts`：2 篇小红书自动稿 + 1 个抖音可用素材 + 1 个抖音废片，范围只返回 `['X1']`。
3. **主片规则不越权**：`line-matching.ts` 删除“扫描全部候选找主片”的回退，主片只对排序首名编号或固定 `lineCode` 生效。`live-mixcut-line-matching.test.ts` 回归验证低分编号主片不能抢走首名 `A1`，而首名 `B1` 命中主片时仍锁定指定文件。
4. **旧冻结 AI 请求兼容**：`generation.ts` 新增共享判定：缺少 `requiresLineMatching` 布尔字段的旧请求回退到 `captured.sessions` 的 `AI脚本-` 文件名或 `live_mixcut_viral_confirmations` 修订链；显式布尔字段严格按单稿优先。`matchingScripts`、`stage-executor.ts`、按条重试和续跑筛选均使用同一判定。新增 `live-mixcut-frozen-request-compat.test.ts` 覆盖文件名、确认修订链和单稿严格 true/false；`live-mixcut-script-generation.test.ts` 用缺失新契约字段的旧空槽 AI 冻结请求，验证仍能后台逐句配镜、选片为 `X1/X1` 并按条重试到 revision 2。
5. **409 版本冲突可恢复**：`FormulaImportPanel.tsx` 提供只读 `onRefreshRevision`（GET 重新读取 inputs、刷新统计并返回最新 revision）；`ManualScriptDialog.tsx` 与 `FormulaScriptIntakePanel.tsx` 收到 409 后保留全部输入/预览/补齐/跳过状态，显示“刷新版本并重试”，同步互斥防重复提交，刷新后携同一批内容重试；刷新后若仍有待确认草稿或其他冲突，保留内容并显示可恢复错误。`live-mixcut-script-intake.playwright.test.mjs` 新增 3 组：手动稿外部变更→409→刷新重试、Excel 外部变更→409→刷新重试、刷新后仍遇待确认草稿保留输入与提示；确认最终条数无重复且两次请求携带相同 scripts。
6. **重复实现收敛**：新增 `lib/live-mixcut/formula/request-body.ts`，preview/append 两个路由复用同一流式限长读取（不依赖 content-length 单独判断，保留原错误文案）；新增 `lib/live-mixcut/formula/script-session-copy.ts`，`script-append.ts` 与 `import-store.ts` 共用序号收集、逐句映射复制和外部配音复制，模块不反向导入二者，无循环依赖，复制仍在调用方既有事务内执行。
7. **visual-detail 范围**：保留基线已有的“手指划过皮面”最小修复（`showsSurfaceContact` 仅将“划过”纳入接触动词），不再扩展。`live-mixcut-visual-detail.test.ts` 与既有 `live-mixcut-script-handoff.test.ts` 均通过。

#### 复验命令与结果

- 主 Node 回归：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-analysis-scope.test.ts scripts/live-mixcut-duration.test.ts scripts/live-mixcut-timeline.test.ts scripts/live-mixcut-manuscript-timeline.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-script-generation.test.ts scripts/live-mixcut-script-append.test.ts scripts/live-mixcut-script-append-api.test.ts scripts/live-mixcut-script-ai-mixed-copies.test.ts scripts/live-mixcut-frozen-request-compat.test.ts scripts/live-mixcut-script-intake-preview.test.ts scripts/live-mixcut-script-intake-preview-api.test.ts scripts/live-mixcut-script-intake-acceptance.test.ts scripts/live-mixcut-script-handoff.test.ts scripts/live-mixcut-visual-detail.test.ts scripts/live-mixcut-settings.test.ts scripts/live-mixcut-line-matching.test.ts scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-script-contract.test.ts scripts/live-mixcut-script-review.test.ts scripts/live-mixcut-import-session.test.ts scripts/live-mixcut-external-narration.test.ts` → `22/22 通过`。
- 补充改稿/修订回归：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-review-edit.test.ts scripts/live-mixcut-script-review-edit-api.test.ts scripts/live-mixcut-input-revision.test.ts scripts/live-mixcut-script-editing.test.ts scripts/live-mixcut-script-rewrite.test.ts scripts/live-mixcut-timing.test.ts` → `6/6 通过`。
- 静态检查：`npm.cmd run typecheck` 退出码 0；改动/新增 TS/TSX/MJS 文件 ESLint 退出码 0；`git diff --check` 无问题。
- 生产构建与页面回归：`node scripts/build-production.mjs` 退出码 0（仅既有 Turbopack NFT 追踪警告）；`node scripts/live-mixcut-script-intake.playwright.test.mjs` → PASS，18 组（含 409 刷新重试和待确认草稿恢复提示）；`node scripts/live-mixcut-script-review.playwright.test.mjs` → PASS；`node scripts/live-mixcut-script-intake-acceptance.playwright.test.mjs` → PASS，真实样表 3 组全链路。

#### 残留风险

- 本次评审项无未决失败；生产构建仍只有既有 Turbopack NFT 追踪警告。`live-mixcut-script-handoff.playwright.test.mjs` 的既有旧断言不一致仍按上节保留说明，未在本单改写。
