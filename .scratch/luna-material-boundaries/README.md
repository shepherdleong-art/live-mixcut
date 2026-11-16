# Luna 有效片段接入：规格与任务

Status: ready-for-agent
Execution: pending

[完整 spec](spec.md) · [今日测试逻辑 HTML](../../outputs/verification/2026-11-16-素材分析测试逻辑.html)

这份计划将今天确认的取段逻辑接入工作台：人工有效片段优先；口播镜头沿用 ASR、没有口令也不再裁一秒；非口播无口令镜头用 Luna 全片时序图片粗定位与端点密集复核，再在复核范围内首尾各裁一秒。

截至 2026-11-17，tickets 01–07 已 `Execution: resolved`。Ticket 08 的工程回放已完成（S01–S07 固定范围、媒体与失败分支证据可复现），但真实 provider 调用与人工标签验收仍未完成；Ticket 09 已交付用途／声音证据，仍有促销正例的人工标签缺口。08、09 均未解决，也未标成已验收。主验收入口继续使用用户确认的“点击分析素材 → 保存与回读有效片段 → 冻结生成范围”，真实切点效果不以回放结果冒充。

| Ticket | 工作与交付 | 要先做完 | 覆盖 |
| --- | --- | --- | --- |
| [01 · 边界契约与决策](issues/01-boundary-contract-and-adr.md) | 新方法事实、状态、兼容策略与 ADR／术语变更 | 无 | D01、D02；T14 |
| [02 · Luna 两阶段服务](issues/02-luna-two-stage-review.md) | 4 fps 粗定位、10 fps 两端复核、运动证据、输入输出校验 | 01 | D04、D05；T02、T07、T08 |
| [03 · ASR 与端点规则](issues/03-routing-and-range-policy.md) | 人工／口播／非口播分流、口令组合、一秒内缩与完整帧约束 | 01 | D03、D05；T01–T07 |
| [04 · 分析运行与阶段缓存](issues/04-analysis-orchestration-and-cache.md) | 接入显式分析、进度、复用、取消与并发保护 | 02、03 | D06；T09、T10、T15 |
| [05 · 回读与预览一致](issues/05-material-view-and-editor.md) | 停止旧规则覆盖新结果、来源说明、人工编辑与旧结果缺口 | 04 | D07；T11、T13、T14 |
| [06 · 冻结与排时间](issues/06-generation-snapshot-and-scheduling.md) | 新生成统一硬边界、历史快照兼容、全部取用路径受限 | 04 | D07；T12、T14 |
| [07 · 整链回归验收](issues/07-workflow-regression.md) | 同一业务入口验证 T01–T15、详情页烟测与构建检查 | 05、06 | 全部业务矩阵 |
| [08 · 真实素材效果验收](issues/08-real-material-validation.md) | 回放七条范围、新流程实跑、补独立人工参考与质量报告 | 07 | 状态边界、口令、ASR、真实效果 |
| [09 · 用途声音证据补验](issues/09-usage-classification-evidence.md) | 独立研究钩子／痛点／促销，形成证据及后续建议 | 无 | D08；不替换分类器 |

建议执行顺序：01 → 02／03 → 04 → 05／06 → 07 → 08。斜线表示无先后依赖，不表示自动启动多个 agent。09 是独立研究线，不阻塞有效片段接入；没有补齐促销样本时不能报告促销准确率。

每个实施任务都随实现补相关测试，07 负责整链合并验收，不能把之前的行为测试全部推迟到最后。依赖全部 resolved 后才领取，领取前将 Execution 改为 claimed；验收项未完成不得勾选。

所有数值与效果陈述以 [spec 的冻结结果与限制](spec.md#further-notes) 为准。当前较好的 0.0725 秒均值只来自两条已有人工范围，不是全量素材精度承诺。
