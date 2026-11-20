Status: ready-for-agent
Execution: resolved

# 复用既有 ASR 口播范围

用户认为当前 Luna 密集复核画面效果可用，要求对照之前做得好的 ASR 口播处理。继续同批实验，复用已有识别缓存和既有原声清洗/范围函数，生成口播对照结果。

- [x] 查明旧口播清洗、时间余量及台词保护规则
- [x] 对 S05–S07 执行既有函数并验证保留原声和去除口令
- [x] 生成新的实际裁切预览，并在原对照页保留前后结果
- [x] 核验产物并记录适用范围

## Comments

2026-11-16：旧规则来自 `cleanSourceSpeech` 与 `formulaSpeechCacheRange`：按 ASR 词级时间清洗倒数/口令，正式台词前后各留 0.2 秒，夹在口令和原片边界内；计划台词只避免误删，不能替代实际转写。本轮不重新识别、不新增模型调用，不写生产数据库或配置。原声与纯画面用途分开：本次结果用于带原声的口播镜头；非口播继续显示已完成的 Luna 结果，人工设置仍优先。ADR-0008 的生产规则不在本实验中变更。

完成结果：S05 / VO14 从 Luna 0.70–7.10 调整为 ASR 2.51–6.31；S06 / VO1 从 2.00–6.50 调整为 2.08–5.12；S07 / VO16 从 0–6.10 调整为 1.64–5.40。三条均保留清洗后完整词级原声，S05/S06 清除倒数与尾部口令，S07 去掉前后等待；均位于已有 Luna 画面范围内。无人工口播切点，未计算“准确率”。

执行方式：直接导入既有 `cleanSourceSpeech` 与余量常量；从 TypeScript AST 提取未改写的 `formulaSpeechCacheRange` 函数声明隔离执行，避免引入无关数据库/服务模块。原函数、依赖文件及 ASR 来源哈希保存在 `speech-comparison.json`；原始模型响应不变。

验证：`scripts/live-mixcut-source-speech-clean.test.ts` 既有倒数、尾部口令、正常台词保护及异常输入检查通过；三个新预览通过 ffprobe 时长检查和 FFmpeg 完整解码；扩展后的产物检查通过，共 19 个预览、26 个播放器。校验覆盖词级台词完整、口令不重入、旧源代码哈希、ASR 时间未改写、原片状态和链接。浏览器播放未验证。

交付：[口播补充报告](../../../outputs/verification/luna-boundary-refinement/speech-report.md)、[更新后的同一视频对照页](../../../outputs/verification/luna-boundary-refinement/index.html)、[数据](../../../outputs/verification/luna-boundary-refinement/speech-comparison.json)、[验证](../../../outputs/verification/luna-boundary-refinement/validation.json)。新增模型/ASR 调用均为 0；未写回生产。
