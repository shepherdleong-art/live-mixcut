Status: ready-for-agent
Execution: claimed
Blocked by: 04, 05, 06

# 07 验证两条录入路径与旧流程回归

依据 [功能规格](../spec.md)。

使用 [实测依据](../sharpen.md) 和规格中的样表路径。真实样表只读，测试数据用隔离批次。优先复用 `scripts/live-mixcut-script-review.playwright.test.mjs`、`live-mixcut-script-handoff.playwright.test.mjs` 及 workbook、script-readiness、generation、line-matching 同类测试。独立读取原表作为预期值，不能用待测解析器生成预期。

## 验收条件

- [ ] 样表保存重开后逐行比对全部 40 对标题和正文，顺序、段落、内容差异为 0。覆盖正文以标题开头和不开头的两类稿。
- [ ] 正式页面完成 Excel 导入 40 条后手动追加 1 条，以及手动批量后再导表。核验取消、失败重试、勾选、份数、改稿、搜索及刷新。
- [ ] 混合批次实际走到生成请求与逐句配镜，旧公式导入和 AI 写脚本回归通过。明确区分模拟验证与实机结果。
- [ ] 记录命令、运行环境、实测数量和差异、界面证据、未通过项及原因。真实样表不可用时照常运行合成用例，真实验收项保持未勾选。

## Comments
