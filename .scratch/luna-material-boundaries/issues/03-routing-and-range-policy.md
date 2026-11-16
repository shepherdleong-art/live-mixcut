Status: ready-for-agent
Execution: resolved
Blocked by: 01

# 03 · 实现口播分流与逐端确定性取段

关联：[spec D03、D05](../spec.md#implementation-decisions)。要先完成 [01](01-boundary-contract-and-adr.md)。

## 要解决的问题

全部素材共用“原片首尾一秒”会覆盖已有 ASR 取段；Luna 视觉结果也可能把口播等待算进去。需要一个确定性入口，先分流，再合成每端来源与最终有效片段。

## 工作范围

- 先读人工有效片段，再按已有结构化口播身份分流。不能把画外说话、用途或编号当作充分口播证据；身份未知需要补观察或给出缺口。
- 口播直接复用原声清洗及 ASR 取段：实际台词前后 0.2 秒，限制在被删除拍摄话语和真实视频流边界内。计划台词只保护合法台词，不生成实际词或时间。
- 所有口播镜头不叠加一秒，包含无“321／OK”与统一配音时静音使用的口播。已有视觉冲突只提示，不能自动截断正式字词。
- 非口播每端分别选择：完整开拍口令结束／完整停拍口令开始，或者 Luna 密集复核值加／减一秒。保留既有完整口令及词级时间校验，不推广口播清洗里的普通尾词规则。
- 无音轨不需要 ASR；有音轨但检查未完成或失败，视觉结果来源显示“声音未确认”。口播 ASR 不可靠时不能套非口播默认规则。
- 最终计算始终从未内缩的证据开始；检查范围顺序、视频流边界和 25 fps 向内对齐后的 13 完整帧。
- 混合口令冲突、极短范围和模型无可用内容，返回需手动设置／证据缺口；不扩大到全片，不以重试模型补救确定性过短。

## 验收条件

- [x] 复核 0–7.80 得到 1.00–6.80；复核 2.40–8.00 得到 3.40–7.00；重复运行不再内缩（T01、T02）。
- [x] 使用冻结 ASR 词级数据，S05、S06、S07 分别为 2.51–6.31、2.08–5.12、1.64–5.40，正式台词保留（T03）。
- [x] S07 无明确口令仍走 ASR，不能回到早期已废弃的额外一秒诊断。
- [x] ASR 原文与计划台词不一致时以实际原声为准；普通 OK／好／开始不因单关键词误切非口播（T04）。
- [x] 非口播双端口令、仅开拍、仅停拍、无口令分别计算正确，口令端偏移始终为零；混合后无效范围不会扩大（T05）。
- [x] 无音轨、未配置、识别失败、时间非法、口播身份未知分别显示正确状态；口播缺词时间不伪造结果（T06）。
- [x] 12／13 完整帧临界、非帧对齐入点、反向范围和明确不确定输出正确处理（T07）。
- [x] 人工有效片段优先；即使与台词或动作冲突，合法人工范围仍可保存。

## 验证与导航

用少量表驱动边界测试检验端点数学和命令组合，再在同一“分析 → 资料回读”主入口验证实际分流。口播清洗复用旧测试，不复制一套近似实现。

参考：[边界策略](../../../lib/media-core/effective-boundary-policy.ts)、[ASR 取段](../../../lib/live-mixcut/formula/speech-cache.ts)、[原声清洗](../../../lib/live-mixcut/source-speech-clean.ts)、[输出帧契约](../../../lib/media-core/render-contract.ts)、[边界策略测试](../../../scripts/live-mixcut-automatic-boundary-policy.test.ts)、[口播测试](../../../scripts/live-mixcut-material-speech.test.ts)、[清洗测试](../../../scripts/live-mixcut-source-speech-clean.test.ts)、[冻结 ASR 结果](../../../outputs/verification/luna-boundary-refinement/speech-comparison.json)。

## 交付与完成规则

交付统一确定性决策入口及分流／帧数行为证据。明确区分已做过的实验与本次新增的命令组合测试，不把控制服务结果当成真实模型效果。全部通过才 resolved。

## Comments

2026-11-16：用户最后确认“口播素材不用砍，继续沿用 ASR 口播取段”，此规则优先于此前对无口令素材的一般表述。

2026-11-16：已实现并提交到 `spec/luna-03`，实现提交 `9861fd7`，待补端口的契约修正提交 `4e56048`；随后合并 integration tip `17f1ecf`，合并提交 `b258f74`。

- 新增单一确定性入口 `lib/live-mixcut/formula/effective-boundary-decision.ts`：人工范围先分流；口播身份未知直接留缺口；确认口播复用既有 `cleanSourceSpeech` 与 0.2 秒余量，不加减一秒；非口播逐端使用严格现场口令或 Luna 复核 ±1 秒。
- 严格口令复用既有完整词组、词级时间、计划台词排除与普通词防误判规则；普通 `OK／好／可以／开始`、计划台词中的口令字样和原文／词级时间不一致都不会触发裁切。
- 无音轨、未配置、执行失败、时间非法、口播缺词和身份未知分别落为独立状态；非口播视觉结果可与“声音未确认”并存，口播失败不会套用非口播默认范围。
- 新增共享的 25 fps 向内完整帧对齐 helper 与 13 帧门槛。精确决策值保留在 `finalRangeUs`；新增 `renderRangeUs` 作为唯一渲染／生成可用范围，`2.51–6.31` 等冻结实验值不被改写，读取和重复序列化只采用已存 `renderRangeUs`。
- 工作台没有在本票接入 `organizeFormulaMaterialNotes`、缓存提交、界面或生成编排；这些仍属 ticket 04/06。本票交付 ticket 04 可直接调用的纯决策结果与版本化事实，人工保存链沿用既有 `saveFormulaAssetRanges`，未改其保护规则。

验证命令与结果（隔离运行器用 `node scripts/live-mixcut-port/run-tests.mjs ...`）：

- 合并前 focused 9/9 通过：boundary-facts-contract、effective-boundary-decision、automatic-boundary-policy、source-speech-clean、material-speech、manual-range-override、effective-boundary、boundary-review、generation-material-snapshot。
- 最终 relevant 13/14 通过：上列 9 项加 automatic-boundary、material-analysis、source-speech、material-view 均通过；`material-flow-acceptance` 停在第 433 行旧断言 `counters.review === 1`，实际为 0。该断言早于本票（blame `17efd5aa`），当前 `organizeFormulaMaterialNotes` 本就不调用 `reviewBoundary`，且该整链接线与旧复核语义应由 ticket 04/07 更新；不是本票决策回归。
- `npm run typecheck` → exit 0。
- 对本票改动文件运行 `npx eslint ...` → exit 0。
- 全仓 `npm run lint` → 仍被既有 `scripts/live-mixcut-boundary-review.test.ts:176 prefer-const` 阻断（该行 blame `0d2bceed`）；本票改动文件无 lint 错误。

证据覆盖：T01/T02、S05/S06/S07 精确 ASR、S07 无口令、计划台词差异、普通词防误判、双端／单端口令、声音异常矩阵、12/13 帧、非帧对齐、反向／越界／明确不确定、真实视频流尾夹取、非零流起点和人工优先均有断言。没有新增真实模型调用；测试中的提供方值是可复现的控制输入，不冒充 Luna 准确率。
