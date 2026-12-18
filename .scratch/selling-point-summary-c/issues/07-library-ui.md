Status: ready-for-agent
Execution: resolved
Blocked by: 04, 06

# 共享卖点库、按明细勾选与回看镜头

[实施规格](../spec.md) · [交互基线](../prototype.md)

一个可复用的卖点库视图，第一步核对画面，第二步从选题设置的「调整卖点」打开。对照结果、详情页证据和写稿选择来自同一版本。保留脚本来源切换和现有口播、模板与设置。给 09 提供受控的进入、保存、退出和返回原位置能力，避免固定成旧版左右两栏。

优先检查 `components/live-mixcut/viral/{SellingPointPanel,ViralScriptPanel,WriteScriptPanel}.tsx、components/live-mixcut/formula/{FormulaImportPanel,FormulaVideoImportPanel}.tsx`。文件位置用于导航，实施前核对当前分支。

## 验收

- [x] 显示产品概括、核心卖点、明细与资料。局部勾选显示半选，批量勾选只作用于指定范围。保存失败有提示和可恢复状态。
- [x] 能按六种状态理解准备结果，展开查看对应需求、图号和限制，点击素材定位到原有素材库并选中。无镜头时显示具体缺口，不能出现虚假播放入口。
- [x] 从准备脚本跳去看镜头，再返回原卖点，保留展开、筛选、滚动、平台、数量和脚本草稿。历史和当前版本切换不串选择。
- [x] 第一步与第二步共享勾选。资料项不充当独立选题，缺镜项不虚构画面。现有手动添加、导入脚本表、写稿、审稿和设置入口不退化。新策划、自动转审和生成交接在 09～11 实现。
- [x] 从卖点详情能看到每部分是否有实拍，返回不丢失选题上下文。改勾选产生范围明确的变更信息，供 08、09 核实受影响的建议，不能清空人工稿或重跑全部素材。

回归重点为 scripts/viral-selling-points.playwright.test.mjs、scripts/viral-comparisons.playwright.test.mjs。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

- 2026-12-18（实现者）：实现完成并在最终构建复跑通过。共享 `SellingPointLibrary`（inline/受控 dialog）+ `SellingPointLibraryView` + `useSellingPointLibrary` + 纯模型；第一步准备素材与第二步准备脚本同版本/同勾选互读，受控「调整卖点」复用同一库。六态（matched/partial/uncertain/missing/pending/info_only）+ 原因/图号时间/方向/逐项要求/去重计数/半选/组选/批量范围（核心全选排除仅资料）；保存 409 回滚+错误+重试+范围化 impact（不重析/不重提/不写稿）；历史版本只读（UI 禁用 + `updateSellingPointChecks` 409 拒绝历史写入，不串最新）；旧库无摘要 legacy 可展开看原文/依据/限定并勾选，不伪造六态/候选/视频；候选定位原素材库清筛选、翻页、聚焦并返回恢复展开/筛选/平台/滚动/焦点/写稿限数（修复 `updateUI` 同步 store 丢失 `pendingReturn/focusKey`、无筛选 `locateTick` 触发、rAF 取消重试、受控重开等首帧、`returnFocusSelector` 兜底、`WriteScriptPanel` 设置按 batch 保留）；无库/待对照无假播放；1280×720/1440×900 主操作逐个滚入可达且无横向溢出；全程 0 模型调用、无 pageerror、只 PATCH 当前版本事实。
- 证据：`docs/verification/selling-point-summary-c/t07.md`、`after-t07/`。最终最终构建（`npm run build` 退出 0）结果：`npm run typecheck` 退出 0；单测 `viral-selling-points.test.ts`+`live-mixcut-selling-point-library.test.ts` PASS 2/2（26s/0s）；`npx eslint` 改动/新增 15 文件退出 0（0 errors, 1 warning 既有 `<img>` 告警）；全仓 `npm run lint` 31 errors/43 warnings，与 `after-t06/lint-full.txt` 同，无新增；聚焦 e2e `live-mixcut-selling-point-library.playwright.test.mjs` PASS 20s（隔离临时根/合成素材/固定假模型）；旧套件 `viral-selling-points.playwright` PASS 20s、`viral-comparisons.playwright` PASS 13s、`live-mixcut-preparation-ui.playwright` PASS 23s；`git merge --no-edit integration/selling-point-summary-c` → Already up to date（tip d97a3e5）。未推送/未建 PR/未部署；`after-t06/ui` 已恢复 HEAD。
