Status: ready-for-agent
Execution: resolved

修复含口播的缺镜句阻塞选片，核查卖点提取和对照错误。

- [x] 已有精简库和新库均能保留缺镜句并处理同稿原声，仍拒绝错误素材。
- [x] 模拟公司接口核验时的 HTTP 400，区分不明拒绝和明确参数错误。
- [x] 对照素材失败时保留安全诊断信息，结果不写入错误缓存。

## Comments

只读核查当前批次，在内存副本复现，模型用模拟响应。

2026-12-15 原声任务的数据库触发器只接受整条已选齐，改为允许第二版规则中有缺镜句的选片结果。内存副本修复前报 formula speech source owner mismatch，修复后保留一处缺镜且原声已排队。首次核验 400 仅有通用提示，无法确定上游具体原因。再次提取复用了整页看图结果，保存 28 条，素材对照消耗的 16384 个输出 token 全为推理。对照耗尽输出时分两组再试，整版通过才缓存。

通过 live-mixcut-voice-pipeline、live-mixcut-shot-gap-draft、live-mixcut-schema-compaction、viral-selling-points、viral-comparisons、script-provider-stream-adapters 测试，以及精简结构生成检查、TypeScript 和改动文件 ESLint。未重启正在使用的桌面端，未调用付费服务。
