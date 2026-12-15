Status: ready-for-agent
Execution: resolved
Blocked by: 02, 03

# 04 接入导入预览与手动批量弹窗

依据 [功能规格](../spec.md)。

按 [原型](../batch.html) 与 [规格](../spec.md) 实现正式组件。入口见 `components/live-mixcut/viral/ViralScriptPanel.tsx` 和 `components/live-mixcut/formula/FormulaImportPanel.tsx`。复用现有控件、弹窗和只读状态。保留 AI 写脚本和独立的旧公式导入路径，旧表替换前明确提示影响范围。

Excel 预览中显示工作表、列、前三条、计数与异常行，支持调整、补齐或明确跳过。手动窗口支持条数、逐篇切换、粘贴两列、定位缺项和一次确认。成功刷新批次统计并打开已保存的审脚本表，避免跳到 AI 草稿。

## 验收条件

- [x] 从空批次或已有脚本批次都可直接打开窗口。设 40 条，填第一条，粘贴 39 条再加一条，只确认一次即可新增 41 条。
- [x] 两列粘贴支持可选表头、引号、段内空行和换行。异常格式不污染已填稿，粘贴仅填空位并按需增加。减少条数不丢已填稿。
- [x] 10 条中 7 条完整、1 条不全、2 条空白可定位补齐后提交 8 条。关闭有稿窗口需确认，保存失败留稿，提交中防双击。
- [x] 正常桌面及窄窗口下能操作长稿、滚动列表和底部按钮。验证键盘切换与关闭后焦点恢复。

## Comments

### 2026-12-15 工单 04 实施与验收

- 实现范围：新增两列 Excel 入口 `FormulaScriptIntakePanel.tsx`，调用只读 preview 接口展示工作表、列对应、前三条、可导入/空行/异常计数；多候选或无匹配展开工作表/表头行/标题列/文案列选择器与样例，前端阻止同列/越界并接受服务端校验；缺项行按原行号补齐或明确跳过，确认前显示将添加/将跳过条数；确认走 `script-append`，成功后刷新 `onSummary` 并切到审脚本表，不进入 AI 草稿。
- 手动录入：新增 `ManualScriptDialog.tsx` 与纯逻辑 `manual-script-draft.ts`；支持默认 1 条、设置条数只增补空稿/减量只删空稿、再加一条、列表与上下条切换保输入、空白/缺标题/缺文案/已填状态、有内容移除与关闭二次确认、批量粘贴两列（可选表头、引号转义、段内空行/换行、异常不污染、只填空白位并按需增加）、定位待补、一次确认提交、失败留稿、同 `requestId` 重试幂等及提交中同步防双击。
- 可访问性与响应式：主弹窗、粘贴子窗、确认子窗均使用模态语义、Tab/Shift+Tab 焦点约束、Esc 关闭和关闭后焦点返回原按钮；720×760 窄窗验证列表独立滚动、长稿正文滚动、底部统计与提交按钮在视口内。
- 旧入口与原流程：保留 AI 写脚本与独立「按原编号公式导入（旧六列表）」入口；旧表替换已有脚本前显示影响范围并必须勾选确认；未修改 `FormulaScriptReviewPanel.tsx`，仅做 `FormulaImportPanel.tsx`/`ViralScriptPanel.tsx` 必要接线。为支持真实全量追加与原行补齐，只读 preview 返回新增向后兼容字段 `importableRows`、`incompleteRows`。

### 验证命令与结果

- `npm run build`：通过（Next.js 生产构建与 standalone 资源同步成功；有既有 NFT 追踪警告，无构建失败）。
- `node scripts/live-mixcut-script-intake.playwright.test.mjs`：PASS，15 组真实生产页面/真实 SQLite 验收。关键数据：Excel 追加 5 条 → `revision=1`；手动 8 条首次响应丢失后服务端已落库 13 条，同请求重试仍为 13 条；40+39+1 一次新增 41 条至 54 条；再追加 1 条 Excel 至 55 条；窄窗 720×760 弹窗 `bottom=752`、提交按钮 `bottom=738`，列表 `scrollHeight=1336/clientHeight=120`，长稿 `scrollHeight=1136/clientHeight=211`，`pageErrors=[]`。
- `npm run typecheck`：通过。
- 定向 ESLint（新增/修改的 8 个 TS/TSX/测试文件）：通过，0 error。
- `node scripts/live-mixcut-port/run-tests.mjs ...`（manual-script-draft、script-intake-preview、preview-api、script-append、append-api、script-contract、script-review、script-readiness、import、workbook、workbook-mapping）：11/11 通过。
- Playwright 回归：`live-mixcut-import.playwright.test.mjs`、`live-mixcut-script-review.playwright.test.mjs`、`viral-selling-points.playwright.test.mjs` 均通过。

### 截图与记录

- 证据目录：`outputs/verification/17-script-intake-ui/`（本地忽略目录）。
- `01-excel-mapping-desktop.png`：多候选工作表/表头/列纠正与原始样例。
- `02a-excel-preview-top.png`：自动认列、列对应、计数与前三条预览。
- `02-excel-preview-desktop.png`：缺项原行补齐、跳过及确认前添加/跳过计数。
- `03-manual-10rows-desktop.png`：10 条定位补齐后减到 7 仍保留 8 条有内容稿。
- `04-manual-41-desktop.png`：40 条首稿 + 粘贴 39 条 + 再加 1 条。
- `05-review-after-append-desktop.png`：追加成功刷新统计并打开已保存审稿表。
- `06-manual-narrow.png`：720×760 窄窗长稿、列表滚动与固定底部按钮。
- `07-legacy-replace-warning.png`：旧六列表替换影响范围与确认勾选。
- `report.json`：布局度量、各阶段计数、重试请求标识一致性和 `pageErrors`。

### 未决项与回归说明

- 本次工单无未决功能项。
- 现有 `live-mixcut-manual-import.playwright.test.mjs` 在本工作树生产包上于素材缩略图接口返回 500（发生在脚本页之前，未触及本次改动文件）；用主仓现有构建重跑同一用例通过，脚本页回归另由本工单用例覆盖。
- `independent-material-analysis.playwright.test.mjs` 已通过其旧脚本表上传/人工修订/确认/审稿选择段（约 278–315 行），随后在无关的画面分析 FFmpeg 临时文件写入处因 Windows 路径 `Could not open file` 失败（4294967291）；未修改该链路。
