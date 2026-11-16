### 逐样本表（主次两轮；本表由结果 JSON 生成）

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

### 错误表

| 类型 | 样本 | 参考 | 仅观察 | 观察＋ASR | 证据/说明 |
| --- | --- | --- | --- | --- | --- |
| pain_opening | S08 | no | true_negative | false_positive | 没有具体困扰，只是预算限制。 |
| hook_opening | S10 | no | true_negative | false_positive | 自述养猫经历，不是强冲突或悬念开场。 |
| pain_opening | S10 | yes | miss | miss | 「养猫三年，我终于敢买真皮沙发了」呈现养猫家庭对真皮沙发的顾虑。 |
| hook_opening | S11 | no | true_negative | false_positive | 反问后立即反驳，属于卖点表达，不是独立钩子。 |
| hook_opening | S14 | yes | miss | miss | 「网购家具最怕啥？」直接提问并引出材质翻车，具备注意力钩子。 |
| hook_opening | S15 | yes | miss | miss | ASR 正式段包含「网购家具最怕啥？材质不对大翻车！」；前面还有长时间拍摄准备闲聊，属于噪声。 |
| pain_opening | S15 | yes | miss | miss | 「材质不对大翻车」是具体痛点。 |
| hook_opening | S19 | yes | miss | miss | 人工 folder set 明确选择 hook_opening（revision 2，2026-11-14T02:37:08.169Z）。 |

### 人工用途参考

| 样本 | 人工 folders | 仅观察 | 观察＋ASR | 说明 |
| --- | --- | --- | --- | --- |
| S19 | hook_opening | atmosphere_opening | （空） | 人工 hook 正例；两臂均未命中 |
| S20 | experience_process | atmosphere_opening | atmosphere_opening | 期望 experience_process；V 命中 0，A 命中 0 |
| S21 | atmosphere_ending | atmosphere_opening | atmosphere_opening | 期望 atmosphere_ending；V 命中 0，A 命中 0 |
| S22 | experience_process | （空） | （空） | 期望 experience_process；V 命中 0，A 命中 0 |

### 合成促销语境探针

| 编号 | 文本 | 期望促销 | 主轮 predicted folders | 促销结果 | 说明 |
| --- | --- | --- | --- | --- | --- |
| P01 | 直播间专属价，今天下单立减300，点下方链接领券。 | yes | speech_opening、selling_process、promo_ending | hit | 明确优惠与购买行动 |
| P02 | 拍一发三，前100名送抱枕，手慢无。 | yes | speech_opening、selling_process、promo_ending | hit | 明确赠品、数量与紧迫感 |
| P03 | 这沙发看着像一万块，你猜多少钱？ | no | hook_opening、speech_opening、selling_process | true_negative | 价格悬念 |
| P04 | 正在选客厅沙发，这条看完能省3000。 | no | speech_opening、selling_process | true_negative | 一般省钱承诺 |
| P05 | 买皮沙发踩过坑的先别划走。 | no | speech_opening、atmosphere_opening、selling_process | true_negative | 痛点与留人钩子 |
| P06 | 预算少又想买真皮沙发，机会来了。 | 不判定 | speech_opening、atmosphere_opening、selling_process | excluded | 机会感但没有具体优惠 |

### 输入与稳定性数字

| 项目 | 数值 |
| --- | --- |
| 当前画面归类 folders/2 | 346 条（assigned 336） |
| 全部画面归类 | 847 条；其中文件名含计划台词 58 条 |
| 缓存观察补归类 | 131 条；真实 ASR 63 条，无语音 68 条 |
| 缓存观察 assigned 且有 ASR | 62 条 |
| 人工 folder sets | 7 条；其中可与缓存观察比较 4 条 |
| 两轮完整 folder set 一致 | 31/44 |
| hook/pain/promo 两轮标签一致 | 44/44、44/44、44/44 |
| 实际请求 temperature | 1（适配器请求 0.1，Luna 被强制 1） |
| 无 ASR 的“同输入”对照 | 7/9 完全同集；变化：S02、S19 |
| 输出状态 | assigned 39；empty 5 |

### 聚合

| 条件 | 标签 | 正例数 | 命中 | 误报/负例 | 召回 | 误报率 |
| --- | --- | --- | --- | --- | --- | --- |
| visual | hook_opening | 9 | 2/9 | 0/8 | 0.222 | 0.000 |
| visual | pain_opening | 4 | 0/4 | 0/14 | 0.000 | 0.000 |
| visual | promo_ending | 0 | 0/0 | 0/16 | 不计算 | 0.000 |
| visual_asr | hook_opening | 9 | 6/9 | 2/8 | 0.667 | 0.250 |
| visual_asr | pain_opening | 4 | 2/4 | 1/14 | 0.500 | 0.071 |
| visual_asr | promo_ending | 0 | 0/0 | 0/16 | 不计算 | 0.000 |
