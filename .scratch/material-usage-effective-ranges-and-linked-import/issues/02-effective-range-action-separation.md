# 02: 有效片段与动作打点分离

**What to build:** 软件按正式拍摄状态识别有效片段，不再把动作起点直接当作画面可用起点。调机位、遮挡和正片结束后的撤镜可以被排除，全程正式内容仍可整段有效；排时间、人工编辑和统一资料消费使用同一份边界。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Execution:** resolved

依据：[实施规格](../spec.md)。

- [x] 分析结果分别保存有效片段、动作打点、正片边界依据和口播观察，动作对象不再兼任有效片段的唯一来源。
- [x] 有效片段排除调机位、找构图、临时遮挡、等待、正片完成后的松懈、离场、撤镜和明显随意抖动；文件起止不直接等于有效片段起止。
- [x] 离散动作继续排除旧规则明确不要的走来、跑来、倒数和准备，不能因引入正片边界而回流。
- [x] 持续动作和正常产品运镜只要全程属于正式内容，就允许整段有效，不固定掐头去尾或强制裁短。
- [x] 运镜已经开始但画面仍被遮挡时，有效片段可以从正式画面可用处开始，动作证据另存。
- [x] 保存模型原始边界、程序换算、首尾依据及缺字段／非法帧号／顺序修正／时间夹取状态；模型明确整段、复核后整段和程序兜底整段可区分。
- [x] 缺失或非法边界不再静默补成全片；无法形成合法区间时该边界步骤明确未完成，其他已成功说明、用途和原声资料保留。
- [x] 递增画面分析方法版本；显式分析可只补旧正片边界并复用说明、卖点、标签和原声，升级及浏览本身不调用模型。
- [x] 人工有效片段、人工说明和人工用途不被重分析覆盖；已冻结输入、旧批次和旧成片不自动改写。
- [x] 素材详情能查看边界依据、播放有效片段和查看原片；合法低置信结果只提供依据，不形成逐条审核门槛。
- [x] 公式镜头、替代镜头、补镜和结尾镜头均不越过有效片段；动作完成加 0.5 秒及多用原片也不能越界。
- [x] 口播继续按实际说话起止、0.2 秒余量和清洗边界取用；口播作为纯画面时才使用非口播有效片段。
- [x] 可控端到端测试同时覆盖正常整段展示、持续人物状态、开头遮挡、离散动作和非法返回，并完成排时间、生成快照、人工区间、迁移及相关回归。


## Comments

- 2026-11-14 实施完成并合并集成分支。分支 `spec/02-effective-range`，提交 `705eb76`、`ef1c11f`，合并集成分支后 tip `4f2ae11`；集成合并提交 `2fe8d21`。
- 分析方法版本 `boundary-frames/2`；`VideoEffectiveBoundary` 保存 `model_entire|partial|reviewed_entire|reviewed_partial|incomplete`、首尾依据、模型原始边界、修正记录；缺字段/非法帧号/顺序错误/uncertain 一律 incomplete，不兜底整段。
- 动作打点继续完整保存并用于取段保护，但不再决定有效区间；排时间、补镜、替代、结尾、多用原片和收尾都受 `usableOutUs` 硬边界；口播有实际原声时仍按原声，纯画面才用视觉 boundary。
- 证据（合并后重跑）：`live-mixcut-effective-boundary`、`live-mixcut-material-analysis`、`live-mixcut-material-auto-classify`、`live-mixcut-material-folders`、`live-mixcut-scheduling`、`live-mixcut-generation-material-snapshot`、`video-analysis-frames`、`live-mixcut-migration-compatibility`、`live-mixcut-material-atmosphere-opening`、`live-mixcut-desktop-linked-import` 共 `10/10 通过`；`npm run typecheck` 通过。
- 覆盖：M56 持续人物状态整段有效；M8 类推镜已开始但前段遮挡 → 起点后移且动作打点仍保存；离散动作准备/走来不回流；缺字段/非法帧号/顺序/uncertain → incomplete 且其他资料保留；人工区间优先；动作完成 +0.5 秒不越界；口播按原声 0.2 秒。
- 真实模型识别质量、真实代表性素材入出点确认留给票 06 的用户授权验收；本票只证明系统契约与消费关系。
