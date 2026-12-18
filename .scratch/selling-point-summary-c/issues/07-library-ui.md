Status: ready-for-agent
Execution: pending
Blocked by: 04, 06

# 共享卖点库、按明细勾选与回看镜头

[实施规格](../spec.md) · [交互基线](../prototype.md)

一个可复用的卖点库视图，第一步核对画面，第二步从选题设置的「调整卖点」打开。对照结果、详情页证据和写稿选择来自同一版本。保留脚本来源切换和现有口播、模板与设置。给 09 提供受控的进入、保存、退出和返回原位置能力，避免固定成旧版左右两栏。

优先检查 `components/live-mixcut/viral/{SellingPointPanel,ViralScriptPanel,WriteScriptPanel}.tsx、components/live-mixcut/formula/{FormulaImportPanel,FormulaVideoImportPanel}.tsx`。文件位置用于导航，实施前核对当前分支。

## 验收

- [ ] 显示产品概括、核心卖点、明细与资料。局部勾选显示半选，批量勾选只作用于指定范围。保存失败有提示和可恢复状态。
- [ ] 能按六种状态理解准备结果，展开查看对应需求、图号和限制，点击素材定位到原有素材库并选中。无镜头时显示具体缺口，不能出现虚假播放入口。
- [ ] 从准备脚本跳去看镜头，再返回原卖点，保留展开、筛选、滚动、平台、数量和脚本草稿。历史和当前版本切换不串选择。
- [ ] 第一步与第二步共享勾选。资料项不充当独立选题，缺镜项不虚构画面。现有手动添加、导入脚本表、写稿、审稿和设置入口不退化。新策划、自动转审和生成交接在 09～11 实现。
- [ ] 从卖点详情能看到每部分是否有实拍，返回不丢失选题上下文。改勾选产生范围明确的变更信息，供 08、09 核实受影响的建议，不能清空人工稿或重跑全部素材。

回归重点为 scripts/viral-selling-points.playwright.test.mjs、scripts/viral-comparisons.playwright.test.mjs。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

