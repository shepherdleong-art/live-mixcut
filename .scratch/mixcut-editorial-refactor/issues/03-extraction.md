Status: needs-triage
Execution: resolved
要先做完：01

# 合并重复的卖点证据复核

先观测原文切片重叠，再对同产品同版本同款式且证据集合一致的条目做限量合批。

[总方案及试验条件](../spec.md) · [核对记录](../evidence.md)

## 验收

- [x] 保留「脚本与口播」中手动导入详情页、点击「提取卖点」的入口和时机。只读取本任务已导入的图片，未导入时保留现有提示。共享盘不可用时仍可处理本地导入的详情页，不按型号自动查找。本轮不接 KBMS，不要求配置地址、账号或密码。
- [x] 离线统计分组数和可节省请求上限。无共享证据时不增加调用。复用模型身份、详情图内容、切片与核验版本及限定一致的结果。
- [x] 一项对应一条原文，分别验证数字、单位、材质、适用款式、否定及限定。禁止把整批通过当成逐条通过。
- [x] 缺项、冲突、格式错只重试未核实项。超出预算回到现有失败或排除逻辑。保留取消、重启、进度和上个已发布的卖点库。
- [x] 用 RC005 不同储物尺寸、PS838 不同颜色与长度做反例。同证据复核调用减少且错误放行零新增，记录耗时、原文覆盖和成本变化。

## Comments

2026-12-17 接手工单 03，实现与验证如下（所有调用均为合成夹具与假模型，未联网/未写真实库）：

- 新增纯计算模块 `lib/live-mixcut/viral/recheck-batch.ts`：按页内容/切片计划与实际切片集合/款式与限定签名分组，最多 6 条一批；给出离线统计（同证据 6 条由 6 次降为 1 批上限，最多节省 5 次；无共享证据时不降也不增调用）。
- 生产适配器 `extract-model.ts` 增加兼容旧封闭问句任务名的逐项批量复核，切片只传一次；`selling-points.ts` 对每条独立校验原文包含、数字/单位、材质/认证、款式型号/颜色/规格限定与否定词，缺项/冲突/无效格式只重试未核实项，预算耗尽按未核实排除，不落“通过”缓存；有明确原文结论的通过/拒绝写入 `progressJson`，续跑按模型身份（含 executionScope）/图内容/切片/规则版本/限定命中缓存。
- 单条旧适配器路径保持原并发/退避重试，并共用同一严格校验；手动导入入口、错误提示及无图提示未改。`normalizeSellingPointLimits` 不再把“限定说明”这类 explicit other 误升级为款式限定。
- 验证命令：`npm run typecheck` 通过；`node scripts/viral-recheck-batch.test.ts` 通过；`node scripts/viral-recheck-batching.test.ts` 通过；`node scripts/live-mixcut-port/run-tests.mjs scripts/viral-selling-points.test.ts scripts/viral-recheck-batch.test.ts scripts/viral-recheck-batching.test.ts scripts/viral-comparisons.test.ts` 4/4 通过。
- 集成测试证据：同证据 6 条首轮一批、仅第 6 条缺项进入第二轮；3 条通过、数字/否定/限定各拒 1 条；RC005 两种储物尺寸与 PS838 两种颜色/长度分成 4 组各自单条、不共享整批结论；预算 1 次时 2 通过/2 明确排除；整理失败后续跑复用 2 条已核实缓存且复核模型调用 0。生产进度记录 `recheck.groups/batches/callsWithoutBatching/callsWithBatching/maxSavedCalls/cacheHits/modelCalls/retries/unverified/elapsedMs`，原文覆盖率可按 `verifiedPoints/suspiciousPoints` 读取；费用未编造单价，以实际省下的模型调用次数计量成本上限。
