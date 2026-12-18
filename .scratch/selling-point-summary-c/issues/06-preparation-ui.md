Status: ready-for-agent
Execution: resolved
Blocked by: 05

# 准备素材页的双导入入口与进度反馈

[实施规格](../spec.md) · [交互基线](../prototype.md)

把详情页管理和提取控制从准备脚本的条件分支中拆出。准备素材保留原素材库、筛选、检查器和模型选择。复用单一运行状态，切回脚本页不重复挂载提取控制器。

优先检查 `components/live-mixcut/formula/{FormulaImportPanel,FormulaVideoImportPanel,PreviewProxyDialog}.tsx、components/live-mixcut/viral/{DetailPageSection,SellingPointPanel,ViralScriptPanel}.tsx`。文件位置用于导航，实施前核对当前分支。

## 验收

- [x] 首页保留店铺、型号、剪辑师、新建或复制批次。实拍使用「选择视频／选择文件夹」，详情页使用「选择详情页图片」，支持顺序、增删及已有库复用；展示任务共享和本批专属的边界。
- [x] 就绪后展示产品概括、可查看的卖点库及到准备脚本的入口。保留原脚本来源切换，无详情页可进入自备稿路径。09 负责把入口接到真实人群与策划服务，不得在本工单用模拟结果占位。

- [x] 可先导入任一侧、追加和管理。主动作与当前输入相符，一次开始即可运行。没有详情页仍可分析和手动录入，已有版本可复用。不会因选择图片或切页开始付费调用。
- [x] 三项进度能看出谁在工作、谁在等待，含已复用、失败、待处理、当前代理及下一条。对照中不提前显示完成或缺镜。展开明细可单独重试与继续。
- [x] 保留原生选择器、原路径登记、只读、追加去重、重连、停止、代理开关和分析范围。挂载及轮询不重置筛选、输入焦点和滚动。
- [x] 1280×720、1440×900 下主操作可见，可用键盘打开与关闭弹窗。进度有文字和可访问名称，不靠颜色单独表达。

回归重点为 scripts/material-analysis-feedback.playwright.test.mjs、scripts/live-mixcut-preview-proxy.playwright.test.mjs、scripts/viral-selling-points.playwright.test.mjs。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

### 实施与验证（2026-12-18，summary-c/t06，起点/集成 tip 537ab5d）

- 分支：`summary-c/t06`；领取提交 `d9d67a4`；实现/测试/证据/文档提交见本工单之后的 `feat(issue-06)` 提交；结束前 `git merge --no-edit integration/selling-point-summary-c` → `Already up to date`（tip 仍 `537ab5d`）。
- 交付：新增 `components/live-mixcut/formula/FormulaPreparationControl.tsx`；改 `FormulaVideoImportPanel.tsx`、`FormulaImportPanel.tsx`、`viral/SellingPointPanel.tsx`、`viral/ViralScriptPanel.tsx`、`viral/DetailPageSection.tsx`、`lib/live-mixcut/viral/detail-page.ts`、`app/api/live-mixcut/viral/detail-pages/route.ts`；新增 `scripts/live-mixcut-preparation-ui.playwright.test.mjs`，按新流程适配 `scripts/viral-selling-points.playwright.test.mjs`。
- 完整记录与命令、证据、截图、风险：`docs/verification/selling-point-summary-c/t06.md`、`after-t06/`。
- 关键结果（全部隔离临时数据根、合成媒体、固定假模型与假桌面选择桥，未调用真实收费模型/生产库/用户素材）：
  - `npm run typecheck` 退出 0；改动文件 `npx eslint` 退出 0（0 errors，1 个既有 `SellingPointPanel` `<img>` warning）；全仓 `npm run lint` 31 errors / 43 warnings（基线 31/44，无新增）；`npm run build` 退出 0；schema `--check` 退出 0。
  - 新聚焦 e2e `node scripts/live-mixcut-preparation-ui.playwright.test.mjs` **PASS**：先图后视频（追加/复用/删除/上下移/键盘 Enter 打开 Escape 关闭详情页预览）；桌面视频登记 + 预览代理键盘关闭；“选择/导入/开启代理不调用模型”；一次 `开始准备` 只 POST 05 一次，运行态三卡/aria/明细/当前代理+下一条、未完成不显示已完成；3s 轮询保持搜索值/焦点/结果数；HTTP 451 单条分析失败 → 恢复按钮 `重试本条分析（大片_需代理.mp4）` → 重试完成；产品概括/核心卖点/勾选/去准备脚本入口 → 第二步/返回不重复计费；1280×720、1440×900 主操作可见且无横向溢出；无详情页只导视频走 `仅分析素材`→`卖点提取 已跳过`→第二步可导入脚本表/手动添加脚本。
  - 回归：`material-analysis-feedback`、`live-mixcut-prepare-materials`、`live-mixcut-preview-proxy`、`viral-selling-points`（已适配新步骤并保留提取/版本/停止续跑/451/重启覆盖）、`live-mixcut-import`、`viral-comparisons` **PASS**；`live-mixcut-port run-tests`：`viral-selling-points.test.ts` 21s、`live-mixcut-preparation-http.test.ts` 2s **PASS 2/2**。
  - 附加抽查 `live-mixcut-script-handoff.playwright.test.mjs` 第 472 行既有的 ranking 断言失败，与 `editor-baseline.md` 第 75/121–129 行记录的基线既有失败一致，本单未改 scheduling/ranking；失败日志未混入通过证据。
- 给 07/09 的接口契约（详见 t06.md「实现概览」）：`SellingPointPanel` 支持 `variant='preparation'|'scripts'`、`active`、`preparationTop`；第一步摘要基于 `view.summary`（`reportJson.summary`）：`selling-point-summary` / `selling-point-product-summary`；统一开始 `formula-preparation-start`、完成入口 `preparation-enter-scripts`（回调 `onEnterScripts → setActiveStep(1)`）；进度测试 id：`formula-preparation-progress/state/counts/toggle/details/ended-line`、`preparation-stage-proxies/extraction/third`、`preparation-prioritize-proxy`。所有恢复按钮由 05 `RecoveryAction` 直接驱动（`api:'preparation'` PATCH 准备接口 `action.body`；`api:'preview-proxies'` PATCH 既有代理开关）。新增详情页排序 `PATCH /api/live-mixcut/viral/detail-pages?projectId= {action:'reorder', imageIds}`；同窗口只读刷新事件 `live-mixcut:detail-pages-changed`、`live-mixcut:selling-points-changed`（不触发付费调用）。
- 未覆盖/风险：真实模型质量耗时归 12；本单浏览器只实际点击过“重试本条分析”，提取/对照/代理失败按钮共用同一恢复渲染器，后端 05 flow 9 场景已覆盖分支，但本次未重跑 39s flow 单测；UI e2e 为编排验证给合成素材登记了人工有效片段；无详情页后续再加详情页的“先通用后定向”只由 05 后端输入变更/过期校验覆盖，未在 UI 走完整回放；1280×720 下完成态素材库主网格需纵向滚动到下方（无横向溢出，主操作/摘要/入口首屏可见）。
