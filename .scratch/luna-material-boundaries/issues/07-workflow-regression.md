Status: ready-for-agent
Execution: pending
Blocked by: 05, 06

# 07 · 在既有完整业务入口验收新旧流程

关联：[spec Testing Decisions](../spec.md#testing-decisions)。要先完成 [05](05-material-view-and-editor.md)、[06](06-generation-snapshot-and-scheduling.md)。

## 要解决的问题

局部端点计算正确仍可能在回读、并发、旧数据或生成时丢失。需要按用户确认的接缝，验证“分析素材 → 保存与回读有效片段 → 冻结生成范围”的外部行为。

## 工作范围

- 合并前序任务已添加的行为用例，以现有自动边界整链测试为主，使用隔离数据库、真实素材登记、可控模型和 ASR 返回。
- 覆盖 spec 的 T01–T15，重点串起分流、缓存版本、人工覆盖、缺口检查、冻结与全部排时间路径。
- 更新已被本规格替代的旧断言：不再要求全程零视觉复核，不再把口播一律约束到旧原片裁切，不把资料回读旧默认当新方法预期。
- 使用能实际解码的视频夹具检验真实视频流时长、非零开始时间、可变帧率、音轨更长、尾部采样和完整输出帧边界。
- 组合取消／429／超时／迟到结果、并发人工修改、同内容不同绑定、旧新结果混存；证明缓存复用与失败状态真实。
- 执行现有详情浏览器烟测，核对来源、选段播放、排他出点、保存重开及错误保留草稿；按项目要求执行相关类型、静态检查和构建。
- 将每个矩阵项映射到实际测试与证据；不把 mock 返回正确端点解读为模型剪辑能力。

## 验收条件

- [ ] T01–T15 均有明确通过证据或明确失败；不存在未执行却被勾选为通过的项。
- [ ] 同一个集成 fixture 从分析完成走到视图回读、人工覆盖、冻结和排时间，所有阶段读取一致范围。
- [ ] 三条口播无额外一秒，非零粗定位案例以内缩前复核为基准；重复分析／浏览／生成幂等。
- [ ] 新旧快照混存和逐端口令组合通过，失败／过短不回退整段。
- [ ] 测试隔离真实生产数据库和素材原件，无真实模型费用；媒体夹具可完整解码。
- [ ] 取消、并发人工改动、同内容不同绑定及版本失效用例通过。
- [ ] 必要 UI 烟测与项目相关检查通过，或明确记录阻碍并保持本票未完成。
- [ ] 验证报告列明实际命令、环境、结果与剩余限制，前序测试失败已修复。

## 验证与导航

使用 [现有隔离测试运行器](../../../scripts/live-mixcut-port/run-tests.mjs)。主要先例为 [自动边界整链](../../../scripts/live-mixcut-automatic-boundary.test.ts)、[素材分析](../../../scripts/live-mixcut-material-analysis.test.ts)、[并发](../../../scripts/live-mixcut-material-analysis-concurrency.test.ts)、[口播](../../../scripts/live-mixcut-material-speech.test.ts)、[人工范围](../../../scripts/live-mixcut-manual-range-override.test.ts)、[生成快照](../../../scripts/live-mixcut-generation-material-snapshot.test.ts) 和 [详情 UI](../../../scripts/live-mixcut-material-details.playwright.test.mjs)。

## 交付与完成规则

交付通过的整链回归与验收报告，可放入项目既有 verification 文档体系。此票不替代 08 的真实识别效果验证；不据控制服务测试宣布上线效果。证据完整才 resolved。

## Comments

2026-11-16：用户已明确回复“符合，按整条流程验收”，无需再次询问测试接缝。
