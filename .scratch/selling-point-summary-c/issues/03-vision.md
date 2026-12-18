Status: ready-for-agent
Execution: pending
Blocked by: 02

# 带卖点的 10 张独立分图与证据保存

[实施规格](../spec.md) · [交互基线](../prototype.md)

给首轮视觉请求提供简短可见需求。保留基础观察，在卖点版本对应的记录里保存需求 ID、证据图号、原片时间、方向和疑点。使用现有代理核验、媒体资源池、超时及停止机制；不把每条素材变成十次调用。

优先检查 `lib/media-core/adapters/{video-analysis,video-analysis-prompt}.ts、lib/live-mixcut/formula/{material-notes,material-analysis,analysis-input,analysis-clock}.ts`。文件位置用于导航，实施前核对当前分支。

## 验收

- [ ] 方案 C 使用已核验的可见要求，把 10 张独立图与时间信息合为一次首轮请求。输出基础观察和逐项支持依据、疑点；画面未证明时不因卖点已给出而认定命中。
- [ ] 人群、场景、策划、脚本文案和勾选变化不导致全批重抽帧。已确认的方向、图号、有效范围与候选关联可被 04 和 08 复用。

- [ ] 普通、短片、长片、旋转和可变帧率样本均按真实视频流首尾定位；足够时 10 张独立图，过短时不重复补帧。代理时间映射回原片。
- [ ] 主体、动作和结果与证据可追溯。未知卖点 ID、越界图号、反向动作不能标为证实。M1293 拉合不能支持拉开，M1331 轻抚不能替代叩击。
- [ ] 勾选或展示名变化复用基础观察。更换配置、卖点依据或模型时不误用旧的定向结论。重复内容不重复分析，人工修正不被后台覆盖。
- [ ] 旧通用观察可用；无详情页按原路径分析。语音、人工有效片段、首尾边界、原声、现场口令与单条重试回归通过。

回归重点为 scripts/live-mixcut-material-analysis.test.ts、scripts/live-mixcut-material-analysis-concurrency.test.ts。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

