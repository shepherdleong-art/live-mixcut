# Luna 08 · 真实 Luna/ASR 隔离验收与人工证据

日期：2026-11-17\
分支：`spec/luna-08-real`\
基线：`82bb241`\
接受运行：`luna08-20261117-07`\
证据目录：`docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-07/`

## 结论

**授权后的真实调用已执行。** 隔离项目使用 provider `gpt` 和 `GPT-5-6-Luna-Standard`，得到 17 次 Luna HTTP 200；Volc Flash ASR 得到 7 次 HTTP 200。模型请求重试 0 次，ASR 重试 0 次。所有返回模型身份为 `GPT-5-6-Luna-Standard`。

**自动边界只完成 6/7。** S01 `1.000–6.703`、S02 `1.800–6.500`、S04 `2.200–4.903`、S05 `2.510–6.310`、S06 `2.080–5.120`、S07 `1.640–5.400` 秒。S03 的粗定位明确返回 `uncertain`，没有生成端点或片段。

**真实效果没有整体变好。** S01 相对保存人工出点少 `0.337` 秒；S02 入点晚 `0.800` 秒、出点早 `0.100` 秒。两条旧人工参考上的精确端点平均 MAE 从历史 `0.0725` 增至真实 `0.30925` 秒。S04–S07 没有人工作为真值的边界或听看签认，不能判“通过”。

**不建议以“已验收默认”启用。** 没有发现未解释的网络/供应商崩溃；S03 是模型明确保守失败，S02 的 0.800 秒头部误裁则是可解释但未修正的真实质量反例。二者足以阻止宣称自动切点已普遍可用。人工设置仍是必要兜底。

## 授权、隔离与环境

- 用户明确授权把 S01–S07 的本地抽帧和音频发送到当时配置的 GPT-5-6-Luna-Standard provider 和 Volc ASR。
- 本运行复制生产 DB 到 `.cache/luna08-runs/luna08-20261117-07`，创建独立项目/批次；源片只读登记，不复制、不改名。
- 冻结输入仍为 7 条、196.7 MiB；历史抽帧粗定位 221/221、密集复核 550/550，0 缺失/0 不匹配；人工参考只有 2 条。
- 模型：`gpt / GPT-5-6-Luna-Standard / company`。
- 本地端点：`http://127.0.0.1:4001/v1/chat/completions`。
- LiteLLM 上游：`https://llm-gateway-idc.linshimuye.com/v1`。
- ASR：`https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash`，Resource-Id `volc.seedasr.auc`，模型 `bigmodel`。
- COS 传输：`chanzhong-1314313902.linshimuye.com`，签名 Host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`。HTTP 证据只保存方法、origin/path、状态、耗时和脱敏元数据，不保存 headers、签名、请求体、图片或音频。

第一次 `04` 在本地模块解析阶段失败，0 次外传；`05` 成功调用 7 次 ASR，但 7 条画面分析在 HTTP 前被“尚未配置公司供应商”拒绝，随后 post-processing 又遇到错误的 `usage_call_events` 列查询；`06` 的硬预检在 0 次外传时正确报告 `runtime_not_configured`。三次失败均单独保存，未覆盖。

## 真实调用身份、次数与耗时

| 项目 | 结果 |
| --- | ---: |
| Luna 模型 POST | 17 |
| Luna 逻辑调用 | 17 |
| Luna 阶段（coarse/head/tail） | 10 |
| 模型重试 | 0 |
| ASR POST | 7 |
| ASR 状态 | 5 transcribed / 2 no_speech |
| ASR 重试 | 0 |
| COS | 648 requests（180 PUT，288 GET 206，180 GET 404） |
| LiteLLM health | 18 GET 200 |
| 模型 wall time | 284267 ms，17 次并发调用 |
| ASR wall time | 4737 ms |
| 记录成本 | 340000 micros（0.34 计费单位；币种未编码） |
| Token | 输入 389192 / 输出 11908 |

阶段耗时：

| 阶段 | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| vision | 7 | 7 | 0 | 165.9 | 31.0 |
| prepare | 4 | 4 | 0 | 79.4 | 25.8 |
| coarse | 4 | 4 | 0 | 88.7 | 24.9 |
| head | 3 | 3 | 0 | 66.0 | 23.7 |
| tail | 3 | 3 | 0 | 75.7 | 25.5 |

## 逐条真实结果与历史对照

| 样本 | 分流 | 状态 | 真实粗定位 s | 真实复核 s | 真实精确 s | 真实渲染 s | 帧 | 历史精确 s | 历史→真实入/出差 s |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| S01 | non_speech_visual_inset | 自动完成 | 0.000–7.750 | 0.000–7.703 | 1.000–6.703 | 1.000–6.680 | 142 | 1.00–6.80 | +0.000 / -0.097 |
| S02 | non_speech_visual_inset | 自动完成 | 0.000–8.620 | 0.800–7.500 | 1.800–6.500 | 1.800–6.480 | 117 | 1.00–6.55 | +0.800 / -0.050 |
| S03 | non_speech_visual_inset | 证据不足 | 未生成 | 未生成 | 未生成 | 未生成 | — | 1.00–7.80 | — |
| S04 | non_speech_visual_inset | 自动完成 | 0.000–6.803 | 1.200–5.903 | 2.200–4.903 | 2.200–4.880 | 67 | 1.00–5.50 | +1.200 / -0.597 |
| S05 | speech_asr | 自动完成 | 未生成 | 2.710–6.110 | 2.510–6.310 | 2.520–6.280 | 94 | 2.51–6.31 | +0.000 / +0.000 |
| S06 | speech_asr | 自动完成 | 未生成 | 2.280–4.920 | 2.080–5.120 | 2.080–5.120 | 76 | 2.08–5.12 | +0.000 / +0.000 |
| S07 | speech_asr | 自动完成 | 未生成 | 1.840–5.200 | 1.640–5.400 | 1.640–5.400 | 94 | 1.64–5.40 | +0.000 / +0.000 |

- S01、S02、S04、S05、S06、S07 自动完成；S03 为 `needs_evidence`。
- S05–S07 沿用 ASR 清洗范围；S05 实际删除“三二一开始”“好”“OK”，S06 删除“三二一开始”“OK”，S07 没有口令词，仅保留台词前后 0.2 秒。
- S05、S06、S07 与历史精确值逐项相同；S01 出点少 0.097 秒；S02 入点晚 0.800 秒、出点早 0.050 秒；S04 入点晚 1.200 秒、出点早 0.597 秒。

## 人工参考误差、残留和误裁

保存人工边界只有两条旧参考（S01/S02）；其余没有人工真值。

| 样本 | 人工 s | 旧基线 MAE | 旧粗定位 MAE | 旧复核 MAE | 旧内缩 MAE | 新粗定位 MAE | 新复核 MAE | 新精确 MAE | 新渲染 MAE | 新入/出误差 s | 新头/尾残留 s | 新头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| S01 | 1.00–7.04 | 0.4900 | 1.1050 | 0.8800 | 0.1200 | 0.8550 | 0.8315 | 0.1685 | 0.1800 | +0.000 / -0.337 | 0.000 / 0.000 | 0.000 / 0.337 |
| S02 | 1.00–6.60 | 0.5100 | 1.5100 | 0.9750 | 0.0250 | 1.5100 | 0.5500 | 0.4500 | 0.4600 | +0.800 / -0.100 | 0.000 / 0.000 | 0.800 / 0.100 |

- S01：真实入点与人工相同；出点少 0.337 秒，尾部残留 0、尾部误裁 0.337 秒；渲染后尾部误裁 0.360 秒（旧内缩渲染尾部误裁为 0.240 秒）。
- S02：真实入点晚 0.800 秒、出点早 0.100 秒；头部/尾部误裁为 0.800 / 0.100 秒；渲染后为 0.800 / 0.120 秒。新精确范围比人工少 0.900 秒，整片 117 帧，而人工范围对应约 140 帧。
- S01/S02 的真实精确端点平均 MAE 为 `0.30925` 秒；旧内缩为 `0.0725` 秒。此比较不是独立留出测试；10 fps（约 0.1 秒）观察粒度也不能宣称逐帧精度。
- 没有新增带人工参考的独立样本：新增数量 **0**。人工手动修正只适用于 S01/S02 的保存范围；其他样本是否需要调整无法由模型输出自证。
- S04 的真实精确范围比旧内缩晚入 `1.200` 秒、早出 `0.597` 秒；没有人工参考，不能把这些差值判成残留或误裁，但必须先由人看片段确认是否过度保守。

## 真实/ASR/视觉冲突

- **S01**：非口播标签下 ASR 检出人声；是否画外/背景需人耳确认
- **S02**：全片视觉动作称从 0s 连续，但端点复核找到更晚的正式起点
- **S03**：非口播标签下 ASR 检出人声；是否画外/背景需人耳确认；视觉粗定位明确返回 uncertain，未生成候选范围，也未调用端点复核
- **S04**：全片视觉动作称从 0s 连续，但端点复核找到更晚的正式起点

- **S01**：tail — keep_edge 标签与数值不一致；数值向内 1317000µs 且有合法证据，按实际裁切处理

时长口径：

- S02：Luna 视频流 8.620000s；ASR/画面分析容器 8.723197s；差 +0.103s。
- S03：Luna 视频流 8.936667s；ASR/画面分析容器 9.427528s；差 +0.491s。
- S04：Luna 视频流 6.803333s；ASR/画面分析容器 7.287256s；差 +0.484s。

这些差异不改变本次边界对视频流坐标的使用，但说明“全片画面分析/ASR 容器时长”和“Luna 视频流时长”并非同一个口径，后续需由领域规则明确。

## S03 失败

S03 粗定位返回 HTTP 200，但模型状态是 `uncertain`：

- 开头约 1.75–2.50 秒处仍在大面积门框遮挡、快速建立构图；
- 尾巴仍处于持续推进，缺少实际退出证据；
- 模型没有给出可用的内部范围，所以管线上没有造假候选，也没有调用入/出点复核。

该条状态 `needs_evidence`，需要人工设置有效片段。现有自动重试只针对可重试限流，不应对确定性的 `uncertain` 盲目重复付费调用。

## 媒体与完整性

- 真实视频 12 个，S03 因无自动范围没有片段。
- 全部片段存在、SHA-256 与 `run.json` 一致、当前再次完整解码通过。
- 全部 12 个片段的视频流时长与请求范围相差 ≤ 1 帧（最大 0.013667 秒）；容器/音轨可因 AAC padding 略长。
- 每个片段首帧与源片对应入点的 SSIM 为 0.9976–0.9995，坐标对照通过。
- 七条原片运行前、运行后、当前复算 SHA-256 / size / mtime 均与冻结值一致。
- 生产 DB 主库运行前后 SHA-256 均为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`；当前仍一致：`true`。WAL 为 0 字节；SHM 哈希相同、mtime 变化。
- 既有历史片段 23 个仍在原目录，全部可解码；没有覆盖或删除 blocked 证据。

## ASR 核对

- S01、S03 的 ASR 与历史缓存逐字和逐词相同；但画面观察均判定无对镜说话，ASR 可能是画外/背景人声，需人工听看。
- S02、S04 均为 `no_speech`，与历史相同。
- S05、S07 文本和词时间与历史相同；S06 只多一个逗号，词时间不变。
- S05 尾巴删除“好 / OK”，S06 删除“OK”，S07 无额外口令内缩。
- 以上只是机器转写事实，不等于人工听看通过。N01–N10 人类标签数仍为 0。

## 默认启用判断

**本次不把新默认标记为验收通过。** 明确原因不是“执行策略阻断”，而是：

1. S03 真实模型明确无法给出自动范围，当前完成率 6/7；
2. S02 有保存人工参考，但真实结果出现 0.800 秒头部误裁，超过 0.5 秒；
3. S03–S07 仍缺人工边界，S05–S07 仍缺人工听看。

没有发现供应商请求故障、身份漂移或服务端崩溃；也没有重试掩盖失败。上述是模型/数据证据不足与真实质量反例，不是基础设施异常。

## 执行记录

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-07'
$env:LUNA08_REAL_RUN_OUTPUT='docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-07'
$env:LUNA08_ISOLATED_ROOT='I:\实拍混剪工作台-PUIKIN\.cache\luna08-runs\luna08-20261117-07'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-report.ts
```

合并当前集成分支：

```powershell
git fetch origin spec/luna-material-boundaries
# origin 没有该远程 ref
git merge --no-ff spec/luna-material-boundaries
# Already up to date；本地 tip 为 82bb241
```

合并后重新执行 `npm run typecheck`、定向 ESLint 和 5 个定向测试，结果均为通过。

## 文件

- `real-run/authorized-luna08-20261117-07/run.json`：项目/批次、供应商/ASR、调用、预检、生产 DB 前后证明、媒体完整解码。
- `real-run/authorized-luna08-20261117-07/network-calls.json`、`network-calls.jsonl`：每次实际 HTTP 尝试，不含 headers、body、签名或 secrets。
- `real-run/authorized-luna08-20261117-07/stage-observations.json`、`.jsonl`：每个视觉/Luna 阶段耗时、状态、原始事实和失败。
- `real-run/authorized-luna08-20261117-07/readback.json`、`binding-decisions.json`、`generation-snapshot.json`：持久化结果。
- `real-run/authorized-luna08-20261117-07/comparison.json`、`comparison.csv`、`comparison-summary.json`：历史/人工/真实对照、媒体验证。
- `verification/real-run-checks.txt`：本地证据校验、5 个定向测试、TypeScript 和 HTML 冒烟结果。
- `real-run/authorized-luna08-20261117-07/previews/`：真实精确范围与渲染范围片段，含 S03 缺失事实。
- `real-run/authorized-luna08-20261117-07/analysis-frames/`：判断边界的有序抽帧图。
- `real-run/authorized-luna08-20261117-04/bootstrap-failure.md`、`...-05/partial-failure.md`、`...-06/gate-failure.md`：未掩盖的失败尝试。
- `real-run/blocked.txt`：授权前的历史阻断原文，保持原样。
