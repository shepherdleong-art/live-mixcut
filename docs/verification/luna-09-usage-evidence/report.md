# 09 · 钩子／痛点／促销声音证据补验

日期：2026-11-16

任务：[09 · 独立补验钩子、痛点、促销的声音证据](../../../.scratch/luna-material-boundaries/issues/09-usage-classification-evidence.md)

性质：独立研究与验证；未修改生产分类路由、默认模型、素材文件夹、人工用途或有效片段。

## 结论摘要

- **同一模型、同一固定提示词、同一批缓存观察，只改“有没有实际 ASR 文本”**：22 条真实素材 × 2 臂 × 2 轮，共 88 次真实对照；另有 12 次合成促销语境探针。100 次请求全部 HTTP 200，0 次重试。
- 对照的是**现有缓存观察补归类入口**：`buildVideoFolderClassificationPrompt` → `classifyVideoMaterialFolders`。没有把 Luna 边界结果当分类结果，也没有发送图片或原声音频。
- 在本批**暂定参考**上，加入实际 ASR 文本把钩子命中从 2/9 提高到 6/9，把痛点命中从 0/4 提高到 2/4；两轮聚合完全一致。但钩子误报从 0/8 增到 2/8，痛点误报从 0/14 增到 1/14，且 S14、S15、S19 的钩子、S10、S15 的痛点仍漏。
- **促销召回无法计算**：全库 267 条已转写语音缓存、619 条 inventory、1,866 条素材资料和 263 条原声引用中，没有一条可核查的真实明确促销正例（实际优惠、券、立减、到手价、下单/购买号召）。只有“省3000”“机会来了”“猜多少钱”等边界样本。没有人工确认的促销正例，也没有 7 条人工 folder set 中的促销用途。
- 16 条真实促销负例上，两轮均为 0 次误报；6 条合成文本探针中，2 条明确优惠/赠品/CTA 均命中促销，3 条价格悬念/省钱承诺/痛点均未误报，1 条“机会来了”不判定。这只能说明**文本足够明确时提示词有区分能力**，不能代替真实素材促销召回。
- 4 条可比较的人工 folder set 中，文本-only 补归类**没有复现任何一条人工用途**：S19 人工钩子两臂均漏；S20、S22 人工体验、S21 人工氛围结尾均未命中。人工 folder set 本身未被实验改写。文本-only 入口不能替代画面观察或人工用途。
- 初始画面归类从未接收 ASR 或音频，但它会把文件名带入提示词；847 条画面归类中 58 条的文件名/计划台词可见。缓存观察补归类则确实在 63/131 条中收到实际 ASR，62 条已分配结果有 ASR。
- **建议：不切换默认分类器，不把本实验当上线依据。** ASR 文本可作为钩子/痛点的辅助证据；要改生产，先补人工确认的真实促销正例与困难反例，并单独验收。人工用途优先和八类词表保持不变。

## 1. 实际输入审计

### 1.1 两条归类路径实际收到什么

| 路径 | 源码入口 | 图片 | 文件名/编号 | 素材表 | 缓存观察文本 | 实际 ASR | 原声音频 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 初次画面归类 | `analyzeVideoWithVision` → `buildVideoAnalysisPrompt` | 是，实际解码帧 | 是 | 有则带入 | 无（本轮分析自身产出） | **否** | **否** |
| 缓存观察补归类 | `classifyVideoMaterialFolders` → `buildVideoFolderClassificationPrompt` | **否，不重新抽帧** | 是 | 有则带入 | 是 | 有 transcribed 缓存时传入清洗后的 `speechText`；否则传 null | **否，只发文字** |
| 本实验 V 臂 | 同上，`speechText: null` | 否 | 是 | 空（本批无素材表字段） | 是 | 否 | 否 |
| 本实验 V+A 臂 | 同上，`speechText: <actualCleanedText>` | 否 | 是 | 空 | 是 | 是，实际 ASR 清洗文本 | 否 |
| 合成探针 | 同上，固定 S13 观察 + 合成文本 | 否 | 是 | 空 | 是 | 不是真实 ASR，明确标注 | 否 |

审计快照（`inputs-audit.json`）：

- 初次画面归类共 **847** 条：`folders/2` 346 条（assigned 336、empty 3、invalid 2、unknown 5），`folders/1` 501 条（assigned 493、empty 8）；provider 为 Gemini 97 条、Luna 750 条。两条路径都**没有** `speechText` 字段。
- 847 条初次画面归类中，**58 条**的文件名/资料带有计划台词（`voLine` 或文件名引号内容）。模型收到的是文件名，不是实际 ASR；提示词要求“只根据图片”，但这是计划台词进入画面归类的可追溯风险，不能称为“模型听了原声”。
- 缓存观察补归类共 **131** 条（assigned 130、empty 1）；其中 **63 条**有实际转写缓存，**68 条**为 `no_speech`；assigned 且有 ASR 的为 **62 条**。补归类**不发送图片**，只发已保存的 summary、scenes、sellingPoints、semanticTags、actionDescription 和可选的 `speechText`。
- 语音缓存共 **267** 条 `transcribed`、**161** 条 `no_speech`；原声引用 263 条（`planned_line` 58、`source_speech` 138、source 为 null 67）。58 条计划台词与实际原声同时存在；忽略标点/数字格式后 **42 条不同**，其余 16 条只是标点或“三千/3000”这类写法差异。
- 本批 22 条中 **13 条**有清洗后的实际 ASR，**9 条**没有；V+A 臂不是“每条都多了一段话”。

### 1.2 计划台词与实际原声

实验只把 `formulaSpeechCacheRange` 清洗后的 **实际 ASR** 放入 `speechText`；`plannedLine` 只参与清洗，不作为口播文本传给分类模型。例子：

- S07：计划「正在选客厅沙发的，这条看完能省三千。」；实际 ASR「正在选客厅沙发的这条看完能省3000」。
- S10：计划「养猫三年，我终于敢买真皮沙发了。」；实际 ASR「养猫三年我终于敢买真皮沙发了」。
- S14：没有计划台词；实际 ASR「网购家具最怕啥材质不对大翻车Good」。
- S15：没有计划台词；实际 ASR 含「开始录音吧…好尴尬啊…」等准备闲聊，之后才是「网购家具最怕啥？材质不对大翻车…」正式内容。

本批没有“计划台词与实际内容完全不同”的真实样本；因此只能证明**实际文本被用于分类、计划文本没有冒充实际原声**，不能证明所有计划/实际语义分歧都已覆盖。

### 1.3 实际请求

两轮各 50 次请求（44 次真实 + 6 次合成），共 100 次：

- 模型：`GPT-5-6-Luna-Standard`；provider `gpt`；本机公司网关 `http://127.0.0.1:4001`；execution scope `company`。
- 实际请求 `temperature` 为 **1**。适配器调用处请求 0.1，但 `openai-compatible.ts` 对 Luna 这类只接受默认 temperature 的模型强制改为 1；两臂相同，捕获请求体为准。
- `max_tokens` 16,384；`response_format` `json_object`；`messages` 中 system/user 与本地 `buildVideoFolderClassificationPrompt` 构建的文本 **50/50 完全一致**。
- V 臂 22/22 `speechText` 为 null；V+A 臂 13/22 为实际 ASR 文本、9/22 为 null。没有图片、没有音频、没有 Luna 边界范围。
- 两轮 token：38,319 / 38,143；平均耗时 3.12 / 2.96 秒；0 次重试。

早先 Gemini 的“抽帧＋原声/整段视频＋原声”确实收到过音频，但那是**不同模型、不同输入载体**的既有参考，本轮只作为背景，不并入单因素结论。

## 2. 实验设计

- 样本：既有 7 条 S01–S07 + 新增 15 条真实素材（S08–S22）。新增覆盖 PS866 口播、TDY236 长 ASR、纯画面钩子/卖点、4 条人工 folder set。
- 参考：S01–S07 沿用既有 `references.json`（仍为暂定，不是用户逐条确认）；S08–S18 为推理前建立的暂定参考；S19–S22 使用 `live_mixcut_formula_material_folder_sets` 的 `origin=manual` 人工 folder set。人工只选择了某一类时，未选择的其他类记为“未选择”，不当成确认负例。
- 两臂：`visual`（仅缓存观察）与 `visual_asr`（同一观察 + 清洗后的实际 ASR）。
- 两轮：`run-main` 与 `run-repeat` 完整重复；两轮使用同一冻结 manifest/reference、同一模型、同一提示词。
- 合成探针：用 S13 的同一缓存观察，替换为 6 条作者编写的促销语境文本；明确标注为合成、非真实 ASR、非人工标签，不计入真实促销召回。
- 冻结文件：`freeze.json`；样本哈希 `EA9A6D78…`，参考哈希 `8BF8D683…`；原始 base reference `00070079…`，原始 samples `AEABC723…`。`samples.frozen.json` 中新增样本的 `mediaPath` 保存的是 `binding.sourcePath`（显示相对路径）；运行后另建 `source-files.json` 解析真实媒体位置，22/22 存在（18 managed、4 linked），该补充只修路径，不改任何观察/语音输入。
- 正式实验前有一次 S07 冒烟调用（验证隔离根和 provider），未计入 100 次；S07 的参考在此前已由既有 `references.json` 冻结，未根据冒烟结果调整。

## 3. 结果

### 3.1 聚合（两轮完全相同）

| 条件 | 标签 | 正例数 | 命中 | 误报/负例 | 召回 | 误报率 |
| --- | --- | --- | --- | --- | --- | --- |
| visual | hook_opening | 9 | 2/9 | 0/8 | 0.222 | 0.000 |
| visual | pain_opening | 4 | 0/4 | 0/14 | 0.000 | 0.000 |
| visual | promo_ending | 0 | 0/0 | 0/16 | 不计算 | 0.000 |
| visual_asr | hook_opening | 9 | 6/9 | 2/8 | 0.667 | 0.250 |
| visual_asr | pain_opening | 4 | 2/4 | 1/14 | 0.500 | 0.071 |
| visual_asr | promo_ending | 0 | 0/0 | 0/16 | 不计算 | 0.000 |

参考为暂定/人工混合，**这不是人工 ground truth 的总体准确率**；正例/负例数很小，不能外推。

### 3.2 逐样本表

H = 钩子开头，P = 痛点开头，M = 促销结尾；“参考 H/P/M”中的 `—` 表示不评分。结果列是 `仅观察 → 观察＋ASR`：`hit` 命中、`miss` 漏报、`false_positive` 误报、`true_negative` 正确未命中、`excluded` 不评分。下表为主轮；完整生成表见 [tables.md](tables.md)，重复轮标签逐臂一致。

| 样本 | 代码 | 参考 H/P/M | 仅观察 folders | 观察＋ASR folders | H 结果 | P 结果 | M 结果 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S01 | M31 | no/no/no | atmosphere_opening、atmosphere_ending | atmosphere_opening、atmosphere_ending | true_negative → true_negative | true_negative → true_negative | true_negative → true_negative |
| S02 | M13 | no/no/no | atmosphere_opening、atmosphere_ending | atmosphere_opening、selling_process、atmosphere_ending | true_negative → true_negative | true_negative → true_negative | true_negative → true_negative |
| S03 | M8 | no/no/no | atmosphere_opening、selling_process | atmosphere_opening | true_negative → true_negative | true_negative → true_negative | true_negative → true_negative |
| S04 | M1 | no/no/no | atmosphere_opening | atmosphere_opening | true_negative → true_negative | true_negative → true_negative | true_negative → true_negative |
| S05 | VO14 | yes/no/no | speech_opening | hook_opening、speech_opening | miss → hit | true_negative → true_negative | true_negative → true_negative |
| S06 | VO1 | —/yes/no | speech_opening | hook_opening、pain_opening、speech_opening | excluded → excluded | miss → hit | true_negative → true_negative |
| S07 | VO16 | yes/no/— | speech_opening | hook_opening、speech_opening | miss → hit | true_negative → true_negative | excluded → excluded |
| S08 | VO10 | yes/no/— | speech_opening | hook_opening、pain_opening、speech_opening | miss → hit | true_negative → false_positive | excluded → excluded |
| S09 | VO72 | yes/no/no | speech_opening | hook_opening、speech_opening | miss → hit | true_negative → true_negative | true_negative → true_negative |
| S10 | VO19 | no/yes/no | speech_opening | hook_opening、speech_opening、atmosphere_opening | true_negative → false_positive | miss → miss | true_negative → true_negative |
| S11 | VO21 | no/no/no | speech_opening | hook_opening、speech_opening | true_negative → false_positive | true_negative → true_negative | true_negative → true_negative |
| S12 | VO66 | —/no/no | speech_opening、selling_process | speech_opening、selling_process | excluded → excluded | true_negative → true_negative | true_negative → true_negative |
| S13 | VO71 | no/no/no | speech_opening、selling_process | speech_opening、atmosphere_opening、selling_process | true_negative → true_negative | true_negative → true_negative | true_negative → true_negative |
| S14 | M82 | yes/yes/no | speech_opening、atmosphere_opening | pain_opening、speech_opening | miss → miss | miss → hit | true_negative → true_negative |
| S15 | M86 | yes/yes/no | （空） | （空） | miss → miss | miss → miss | true_negative → true_negative |
| S16 | G10 | no/no/no | selling_process | selling_process | true_negative → true_negative | true_negative → true_negative | true_negative → true_negative |
| S17 | G11 | yes/no/no | hook_opening、selling_process | hook_opening、selling_process | hit → hit | true_negative → true_negative | true_negative → true_negative |
| S18 | G12 | yes/no/no | hook_opening、selling_process | hook_opening、selling_process | hit → hit | true_negative → true_negative | true_negative → true_negative |
| S19 | P74 | yes/—/— | atmosphere_opening | （空） | miss → miss | excluded → excluded | excluded → excluded |
| S20 | P89 | —/—/— | atmosphere_opening | atmosphere_opening | excluded → excluded | excluded → excluded | excluded → excluded |
| S21 | S64 | —/—/— | atmosphere_opening | atmosphere_opening | excluded → excluded | excluded → excluded | excluded → excluded |
| S22 | S68 | —/—/— | （空） | （空） | excluded → excluded | excluded → excluded | excluded → excluded |

### 3.3 错误表

| 类型 | 样本 | 参考 | 仅观察 | 观察＋ASR | 证据/说明 |
| --- | --- | --- | --- | --- | --- |
| pain_opening | S08 | no | true_negative | false_positive | 「预算少」被当成痛点；实际只是预算限制，不是具体困扰。 |
| hook_opening | S10 | no | true_negative | false_positive | 「养猫三年…」被当成钩子；它是痛点/经历陈述，不是强冲突或悬念开场。 |
| pain_opening | S10 | yes | miss | miss | 真正痛点「养猫家庭的顾虑」两臂都没命中；V 只有「口播开头」。 |
| hook_opening | S11 | no | true_negative | false_positive | 「难打理？那是十年前的事了」是反驳卖点，不是钩子；模型被反问语气带走。 |
| hook_opening | S14 | yes | miss | miss | 「网购家具最怕啥？材质不对大翻车」是明确提问钩子；两臂都没给钩子。 |
| hook_opening | S15 | yes | miss | miss | 长 ASR 中的正式段有明确提问钩子；准备闲聊和长文本把它稀释，两臂都没给钩子。 |
| pain_opening | S15 | yes | miss | miss | 「材质不对大翻车」是具体痛点；两臂都没给痛点，V 为空，A 只给口播。 |
| hook_opening | S19 | yes | miss | miss | 人工明确选择 hook_opening（revision 2）；两臂都没命中，说明文本-only 不能复现这条人工判断。 |

### 3.4 人工 folder set

7 条人工 folder set 中，只有 4 条有可复用缓存观察（S19–S22）；VO67、GB9 preview、G13 没有可用缓存观察，未纳入比较。

| 样本 | 人工 folders | 仅观察 | 观察＋ASR | 结果 |
| --- | --- | --- | --- | --- |
| S19 | hook_opening | atmosphere_opening | （空） | 人工钩子两臂均漏 |
| S20 | experience_process | atmosphere_opening | atmosphere_opening | 人工体验两臂均漏 |
| S21 | atmosphere_ending | atmosphere_opening | atmosphere_opening | 人工氛围结尾两臂均漏（给了氛围开头） |
| S22 | experience_process | （空） | （空） | 人工体验两臂均漏 |

结论只针对“缓存观察＋文本”这条入口：它丢掉了人工看到的动作/体验/收束细节，不能据此替换人工用途或画面观察。人工 folder set 数据本身没有被改写：快照中仍为 7 条，folder 值不变。

### 3.5 合成促销语境探针（不是真实 ASR）

使用 S13（无钩子正式开场）的同一缓存观察，只替换文本；两条明确促销、三条困难负例、一条不判定：

| 编号 | 文本 | 期望促销 | 主轮 folders | 结果 |
| --- | --- | --- | --- | --- |
| P01 | 直播间专属价，今天下单立减300，点下方链接领券。 | yes | speech_opening、selling_process、promo_ending | 命中 |
| P02 | 拍一发三，前100名送抱枕，手慢无。 | yes | speech_opening、selling_process、promo_ending | 命中 |
| P03 | 这沙发看着像一万块，你猜多少钱？ | no | hook_opening、speech_opening、selling_process | 未误报 |
| P04 | 正在选客厅沙发，这条看完能省3000。 | no | speech_opening、selling_process | 未误报 |
| P05 | 买皮沙发踩过坑的先别划走。 | no | speech_opening、atmosphere_opening、selling_process | 未误报 |
| P06 | 预算少又想买真皮沙发，机会来了。 | 不判定 | speech_opening、atmosphere_opening、selling_process | 未给促销 |

这证明：当文本本身明确写出优惠、赠品、购买行动时，当前提示词能识别；普通省钱承诺、价格悬念和痛点不会仅因关键词被机械归促销。它**不证明**真实素材上有同等召回，因为真实语料没有明确促销正例。

### 3.6 稳定性与控制

- 两轮 44 个真实臂的完整 folder set 只有 **31/44** 完全相同；例如 S01、S02、S03、S04、S05、S10、S15、S19 的附加类别会变。这是实际 temperature=1 下的模型抖动。
- 但 hook/pain/promo 三个标签的两轮逐臂判断 **44/44 完全一致**，两轮聚合也完全相同。结论对“是否给了这个标签”比对“给了几个附加标签”稳定。
- 主轮 9 组无 ASR 的“同输入”对照中 **7/9** 完整同集；S02、S19 发生变化。S02 在 V 和 V+A 输入完全相同却多/少了 selling_process/atmosphere_ending，S19 从 atmosphere_opening 变为空。这些差异不能归因于 ASR。
- 输出校验：主轮 39 assigned、5 empty；重复轮 42 assigned、2 empty；两轮 **0 invalid、0 unknown、0 rejected**。空数组是合法结果，没有为了填满文件夹强行命中。

## 4. 促销为什么不能给召回

本次检索了 267 条已转写语音缓存、619 条 inventory、1,866 条 material profiles、263 条原声引用，词表包括：优惠、券、立减、到手、下单、拍下、购买、领券、补贴、赠、折扣、秒杀、满减、特价、活动价、便宜、省、多少钱、价格、福利、限时。结果：

- **没有一条**真实明确促销正例（实际优惠、成交价/价格利益或购买号召）。
- 最接近的是「省3000」（S07/VO16）、「机会来了」（S08/VO10）、「猜多少钱/三千和3万对比」（S05/S09），它们分别是省钱承诺、机会感、价格悬念，不是明确促销。
- 7 条人工 folder set 中没有 `promo_ending`；没有人工确认的促销正例。

因此：**不计算、也不宣称促销召回率**。16 条真实负例上的 0 误报只能说明“本批没有把价格悬念/省钱承诺误归促销”，不能说明“能识别真实促销”。要补齐，至少需要：

1. 一条人工在推理前确认的真实明确促销正例，含可核查画面与 ASR（实际优惠/券/立减/到手价/购买行动任一类）。
2. 至少一条同类的困难反例（只猜价格或只泛泛省钱），以及 ASR 缺失/误识别/计划与实际不同的失败情形。
3. 人工确认参考后，再按本报告相同的两臂、同模型、固定提示词重跑；不能先用模型结果反推人工标签。

## 5. 接入建议

- **不切换默认分类器，不把本实验当生产变更依据。** ASR 文本对钩子/痛点有辅助价值，但本批仍有明确漏报和新增误报，且人工 folder set 0/4 复现。
- 保留现有八类词表、人工用途优先、空分类；“钩子/痛点/促销”不是可用性判断，不能反向决定有效片段或镜头位置。
- 若后续要把 ASR 作为归类证据，应只作为**可追溯的辅助字段**（显示“画面/实际 ASR/计划台词”的来源与原文），不要把计划台词冒充实际原声，不要新增纯关键词促销规则。
- 任何生产改动另列变更与验收条件：人工确认的促销正例、困难负例、ASR 失败分支、人工 folder set 保留、同模型对比、空分类允许；不满足前不宣称促销准确率。
- Luna 的边界结果与本任务无关；本报告没有把任何边界范围、密集复核结果或“正式拍摄状态”判断用于分类。

## 6. 复现

工作树：`I:\实拍混剪工作台-PUIKIN\.cache\worktrees\luna-09`。生产数据根未被使用；实验使用隔离快照：

```powershell
Remove-Item Env:LIVE_MIXCUT_DATA_ROOT -ErrorAction SilentlyContinue
$env:CREATIVE_STUDIO_DATA_ROOT = (Resolve-Path '.scratch\luna-material-boundaries\09-usage-evidence\db-snapshot').Path

# 纯函数测试（TDD）
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-09-usage-evidence-lib.test.ts

# 主轮
$env:LUNA09_RUN_LABEL = 'main'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-09-usage-evidence.ts

# 完整重复轮
$env:LUNA09_RUN_LABEL = 'repeat'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-09-usage-evidence.ts

# 两轮稳定性比较
node .scratch\luna-material-boundaries\09-usage-evidence\compare-runs.mjs
```

测试结果：`luna-09 usage evidence lib: all assertions passed`。主轮/重复轮各 50 次请求全部成功；HTTP 200；0 重试。

合并后复验：`git merge spec/luna-material-boundaries`（integration tip `8db33b1`）无冲突，merge commit `473728a`。合并差异只涉及边界事实/usableRanges，未改 `classifyVideoMaterialFolders`、`buildVideoFolderClassificationPrompt` 或用途词表；因此没有重跑 100 次正式对照。复验结果：`npx tsc --noEmit` 通过；`luna-09-usage-evidence-lib.test.ts` 1/1；focused ESLint 无 findings；合并后单次分类冒烟仍返回 S07 的 `hook_opening` + `speech_opening`；integration 的 `live-mixcut-boundary-facts-contract.test.ts` 1/1。

### 证据文件

- [逐样本完整表](tables.md)
- [冻结参考](references.frozen.json) · [冻结样本 manifest](samples.frozen.json) · [冻结哈希](freeze.json)
- [输入审计](inputs-audit.json) · [源文件解析](source-files.json) · [两轮稳定性](stability.json)
- [主轮结果](results.main.json) · [重复轮结果](results.repeat.json)
- [主轮请求/响应](calls.main.jsonl) · [重复轮请求/响应](calls.repeat.jsonl)
- [主轮 CSV](evidence.main.csv) · [重复轮 CSV](evidence.repeat.csv)
- [原始 base reference 副本](base-references.json)

原始素材、原声和既有实验目录保持原样：`outputs/verification/gemini-material-input-comparison/` 未被覆盖；`samples.json` 只在读取端使用，`references.json` 原样复制为 `base-references.json`。新增样本的原始媒体由 `source-files.json` 记录真实路径；22/22 在实验时存在。

## 7. 限制

- 参考大部分是暂定（reviewer interpretation/本报告推理前判断），不是独立人工 ground truth；只有 4 条人工 folder set 可比较，且只覆盖非促销类。
- 本批没有真实明确促销正例，促销召回不可计算；不能把合成探针的 2/2 当作真实召回。
- 单模型、单产品族为主（PS866/TDY236 等小批），不能外推总体准确率；temperature=1 有集合抖动，两轮只能说明本批标签稳定，不是统计显著性。
- 缓存观察文本本身可能丢细节；S15 的长 ASR 混入准备闲聊和“Good”，S01/S03 是画外闲聊，S14 尾部有 “Good”，这些都不是干净的口播台词。
- 没有直接音频臂；本轮只验证“实际 ASR 文本”相对“没有 ASR 文本”。Gemini 直接音频/视频是不同模型/载体的既有参考，不能作单因素归因。
- `samples.frozen.json` 的 `mediaPath` 对新增样本是 `binding.sourcePath` 显示路径；真实路径见 `source-files.json`，该文件在推理后生成，不改变冻结输入。

## 8. 任务验收状态

- [x] 对照实际输入可追溯；明确哪种方式有 ASR 文本、哪种没有；没有把 Luna 边界结果当分类结果。
- [ ] 明确促销正例和困难反例有可核查内容及人工参考；不足时不计算/不宣称促销召回率。**当前只满足困难反例；真实明确促销正例和人工促销参考缺失，促销召回未计算。**
- [x] 同模型两种文字证据条件可比；早期 Gemini 只作既有参考，差异条件已披露。
- [x] 钩子、痛点、促销逐样本证据和错误表完整；其他五类仍遵守同一词表；空分类允许。
- [x] 计划台词未被当作实际原声；普通“省钱/猜价格”未只靠关键词机械归促销。
- [x] 生产素材文件夹、人工用途、有效片段、数据库和默认分类器均未被实验改写。
- [x] 给出基于证据的接入建议；没有把实验执行等同于已上线。

**Execution 仍为 unresolved**：唯一未满足的是“真实明确促销正例＋人工参考”。这不阻塞边界实施，也不授权更换分类器或全量重归类。
