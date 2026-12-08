# 实拍混剪工作台：瘦身与全链路效率重构（任务总览）

- **总规格**：[spec.md](./spec.md)
- **关联架构决策**：
  - [ADR-0010：架构收敛、单遍包装与双轨预览](../../docs/adr/0010-实拍混剪架构收敛与单遍包装及双轨预览.md)
  - [ADR-0011：AI 写脚本精简为单稿加局部修补与审脚本表标黄](../../docs/adr/0011-AI写脚本精简为单稿加局部修补与审脚本表标黄.md)
  - [ADR-0009（2026-12-08 补充宫格试用、密集片尾保留与单独「OK」防误判修订）](../../docs/adr/0009-有效片段按人工-口播-口令与Luna复核事实.md)

## 工单清单

| 编号 | 工单 | 分诊状态 | 执行进度 | 依赖 | 解决的核心痛点 |
| --- | --- | --- | --- | --- | --- |
| 01 | [真实素材双样本对照实验（Qwen3-ASR vs FireRedASR2 + 本机有效片段）](./issues/01-offline-asr-and-local-boundary-benchmark.md) | `ready-for-agent` | `claimed` | 无 | 已完成 24 条实拍核查；本轮决定沿用在线原声识别、暂停离线识别选型 |
| 02 | [AI 写脚本精简（单稿 + 局部修补 + 标黄 + 自动调速）](./issues/02-viral-copy-single-draft-and-adaptive-rate.md) | `ready-for-agent` | `resolved` | 无 | 单稿、局部修补与调速；启动前预估和实际调用都按新规则计数 |
| 03 | [审片双轨预览与顺滑播放](./issues/03-review-preview-two-track-and-smooth-playback.md) | `ready-for-agent` | `resolved` | 无 | 双轨播放；免转码直放，按批次开关插队，失败或离线有明确提示 |
| 04 | [单遍包装直出与快速静态封面](./issues/04-packaging-single-pass-and-fast-cover.md) | `ready-for-agent` | `resolved` | 无 | 先测旧版导出，再做四套现行模板的单遍包装与快速封面（废弃未进选择器的旧基础模板） |
| 05 | [导出多路硬件加速、轻量化字幕、共用镜头缓存与分泳道调度](./issues/05-export-gpu-pool-segment-cache-and-lanes.md) | `ready-for-agent` | `resolved` | 04 | 按目标帧数复用镜头；分开纯计算和媒体工作，自检随编辑更新 |
| 06 | [架构瘦身：移除旧语义混剪轨道与前两代旧预览代理](./issues/06-remove-legacy-semantic-and-old-proxies.md) | `ready-for-agent` | `resolved` | 03, 04 | 先迁移预览入口，再删旧代理；全量单测 148/148 与打包验收 47/47 全部通过 |
| 07 | [素材分析提速试用（沿用在线识别 + 动态宫格 + 非口播有效片段复核）](./issues/07-material-analysis-grid-and-local-rollout.md) | `ready-for-agent` | `claimed` | 06 | 按 2026-12-08 决策放弃离线识别；交付默认关闭的宫格试用入口与有效片段复核，整批对照达标后再考虑默认开启 |

## 开工和验收顺序

- **01 → 07**　先按实际原声和画面冻结人工答案，再运行模型。在线识别缺席时记录能判定的绝对指标和缺测项；任一上线门槛证据不足，07 继续保留 `needs-info`。
- **04 → 05**　04 开工前固定一批成片。用同一批成片分别测旧版、单遍包装上线后的版本（04）和镜头缓存上线后的版本（05）。同机同素材同设置，各测首次导出和立即重导，另记单张封面耗时。04 的 Comments 保存基线和清单，05 用同一清单报告分阶段及累计提速。
- **03、04 → 06**　先让新预览与包装通过各自验收。06 删旧代理前核对仍在用的入口，从旧批次实际播放，验证直放、重新准备代理和原片离线的行为。
