Status: ready-for-agent
Execution: pending
Blocked by: 02, 03

# 卖点对照、使用限制与写稿依据

[实施规格](../spec.md) · [交互基线](../prototype.md)

按可见画面要求核对方向、部件、主体及景别，生成分项结果及可回看的候选素材。原文事实和画面观察分别供写稿与配镜使用。定义版本化返回值、计数口径和旧状态转换。

优先检查 `lib/live-mixcut/viral/{comparisons,material-catalog,copy-run,copywriter,copy-plan}.ts、lib/live-mixcut/formula/line-matching.ts`。文件位置用于导航，实施前核对当前分支。

## 验收

- [ ] 有镜头、部分匹配、待确认、缺镜、仅资料和未完成的待对照可以区分。资料不进入缺镜分母，同素材归属多条时不重复统计。
- [ ] 茶几抽屉不能用地柜抽屉，木腿特写不能当整体搭配。只看到产品静态时，不能声称做过操作或测试。支持查看落选或待核对原因。
- [ ] 写稿只消费实际选中的事实及适用型号，部分勾选保留。取消的参数不会由概括、组标题或其他配置回流，旧脚本保持冻结。
- [ ] 同任务两个批次分别对照。废片、有效片段、平台、来源状态或卖点版本变化时，不沿用失效匹配。保留人工锁定。

回归重点为 scripts/viral-comparisons.test.ts、scripts/viral-copy-run.test.ts。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

