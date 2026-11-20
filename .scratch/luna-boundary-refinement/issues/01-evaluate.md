Status: ready-for-agent
Execution: resolved

# 两阶段有效片段评估

- [x] 核实已配置 Luna 的接口别名与可用输入方式
- [x] 固定七条素材、人工参考和复核规则
- [x] 完成粗定位、局部复核与关键样本复测
- [x] 比较人工范围并交付可复核报告

## Comments

2026-11-16：用户明确指定 Luna；实验隔离于生产，复用上一轮样本，不向模型泄漏人工切点。

2026-11-16 完成：原生视频试请求未被接口读取，用户确认全程使用图片序列。七条素材完成 21 次首轮分析；S01、S02 完整重复一次，另 6 次，全部返回配置的 Luna 别名。4 fps 全片粗定位，10 fps 局部复核并附运动估计和已有转写。

结论：两条人工参考的平均多留尾部从 1.615 秒降至 0.855 秒，入点仍都为 0 秒。首轮复核范围为 S01 0–7.80、S02 0–7.55；重复为 0–7.80、0–7.50。S05、S07 复核将倒数/等待重新纳入，不能据此替代人工校对。S03、S07 出点的 keep_edge 标签与时间不一致，原始响应和问题均保留。两端平均绝对差 0.9275 秒仍大于一秒裁切基线 0.5258 秒，仅代表与两条已有人工范围的一致性。

交付：[完整报告](../../../outputs/verification/luna-boundary-refinement/report.md)、[视频对照页](../../../outputs/verification/luna-boundary-refinement/index.html)、[完整提示词](../../../outputs/verification/luna-boundary-refinement/experiment-prompts.md)、[校验结果](../../../outputs/verification/luna-boundary-refinement/validation.json)。16 个实际裁切预览通过时长与完整解码检查；浏览器播放未验证。

验证：27 个请求提示词哈希、771 张图片哈希、原始七个视频的大小与修改时间、人工参考冻结哈希、9 个选定范围及报告链接均通过；输出无已知凭据或媒体签名。脚本语法检查通过。数据库仅只读查询，本实验未写回生产配置、人工范围或素材缓存。
