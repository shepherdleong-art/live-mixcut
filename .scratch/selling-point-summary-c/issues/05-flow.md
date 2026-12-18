Status: ready-for-agent
Execution: pending
Blocked by: 02, 03, 04

# 一次启动并行准备，按条衔接分析和最终对照

[实施规格](../spec.md) · [交互基线](../prototype.md)

复用现有运行记录和队列，后端负责接续。明确启动、停止、继续、读取状态、单条重试和重试对照的语义。任务级提取共享，批次级分析隔离。前端轮询不承担唯一的阶段推进职责。

优先检查 `app/api/live-mixcut/viral/selling-points/route.ts、app/api/live-mixcut/batches/[id]/formula/material-notes/route.ts、lib/live-mixcut/preview-proxy/queue.ts、lib/live-mixcut/formula/material-notes.ts、lib/live-mixcut/viral/comparisons.ts`。文件位置用于导航，实施前核对当前分支。

## 验收

- [ ] 运行结果提供批次、当前输入版本、各阶段状态、计数、错误与恢复入口，供第一步和跨页批次进度共用。代理并发 1 仅约束代理任务。
- [ ] 对照就绪只开放「生成选题建议」，已生成的有效建议可直接进入。没有用户操作不自动写稿。停止、切换批次或旧任务回包不能抢占当前导航或产生下一阶段费用。

- [ ] 同一次准备同时开始提取和已开启的代理。代理最多 1 条在途。优先处理排到下一条，不影响分析与模型原并发控制。
- [ ] 用可控闸门验证代理先好、卖点先好、全部已复用、跳过批量代理、部分缺代理等情况。第一条具备条件即发起，不等整批，等待不占模型额度。
- [ ] 提取完成与分析结束两种顺序均只对同一版本自动对照一次。重复点击、刷新和双窗口不导致重复计费。换批次、输入变动、迟到回包不串写。
- [ ] 中断后可续跑，不自动重做已成功项。停止某批不取消其他批共享代理。提取、分析和最终对照各自失败时，均能仅重试对应范围。

回归重点为 scripts/live-mixcut-preview-proxy.test.ts、scripts/live-mixcut-material-analysis-ready.test.ts、scripts/viral-comparisons.test.ts。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

