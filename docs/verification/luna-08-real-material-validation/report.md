# Luna 08 · 固定回放、真实调用与人工证据

日期：2026-11-17  
分支：`spec/luna-08`  
基线：`b87a8de`（07 已合并）  
证据目录：`docs/verification/luna-08-real-material-validation/`

## 结论

**工程回放通过**：S01–S07 经生产 `decideLunaMaterialBoundary` 入口得到精确决策范围 S01 `1.00–6.80`、S02 `1.00–6.55`、S03 `1.00–7.80`、S04 `1.00–5.50`、S05 `2.51–6.31`、S06 `2.08–5.12`、S07 `1.64–5.40` 秒，渲染内对齐分别另报，完整帧为 145/138/170/112/94/76/94。回放新增模型调用 0、转写调用 0。

**真实 provider 运行未执行**：配置的 LiteLLM 健康检查返回 HTTP 200，但执行策略在发出任何请求前阻断，因为该路径会把本地抽帧和音频上传到外部 Luna/ASR 目的地。没有模型或 ASR 结果、阶段耗时、真实切点效果可报告。

**真实效果仍未解决**：仍只有两条旧人工范围（S01/S02）；S03–S07 没有人工边界。N01–N10 没有人类标签，标注包只给候选媒体和必填字段。不能声称长开头、收机、口令组合、正常运镜或无口令口播已真实验收。

## 冻结输入

- 原片 7 条，共 196.7 MiB，完整 SHA-256、size、mtime 冻结；回放前后 stat 和 SHA-256 不变。
- 匹配到 7 条既有 ASR 缓存记录，原文与词时间逐条保存并哈希。
- 28 个 prompt/request 类历史文件、73 个阶段请求/结果/范围文件哈希。
- 原片抽帧哈希复核：粗定位 221/221，密集复核 550/550，0 缺失/0 不匹配。
- 人工参考只有 2 条：S01 `1–7.04`（1d1c4bf4-db91-4e2e-ac82-6ff0c41a915d）；S02 `1–6.6`（53d78e2a-a52d-4de7-9b2e-2efd89a4a0ee）。

## 固定回放与渲染

| 样本 | 分流 | 精确决策 s | 25 fps 向内对齐 s | 完整帧 | 人工参考 |
| --- | --- | ---: | ---: | ---: | --- |
| S01 | non_speech_visual_inset | 1.00–6.80 | 1.00–6.80 | 145 | 1.00–7.04 |
| S02 | non_speech_visual_inset | 1.00–6.55 | 1.00–6.52 | 138 | 1.00–6.60 |
| S03 | non_speech_visual_inset | 1.00–7.80 | 1.00–7.80 | 170 | 缺 |
| S04 | non_speech_visual_inset | 1.00–5.50 | 1.00–5.48 | 112 | 缺 |
| S05 | speech_asr | 2.51–6.31 | 2.52–6.28 | 94 | 缺 |
| S06 | speech_asr | 2.08–5.12 | 2.08–5.12 | 76 | 缺 |
| S07 | speech_asr | 1.64–5.40 | 1.64–5.40 | 94 | 缺 |

S02 的 `6.55` 和 S04 的 `5.50` 是实验精确决策值，不应改写成渲染坐标。成片实际取用 `6.52`、`5.48`。

## 有参考的误差与残留

| 样本 | 粗定位端点 MAE | 密集复核端点 MAE | 精确决策端点 MAE | 渲染端点 MAE | 入/出有符号误差 | 头/尾残留 | 头/尾误裁 | 本次人工调整 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| S01 | 1.1050 | 0.8800 | 0.1200 | 0.1200 | +0.000 / -0.240 | 0.000 / 0.000 | 0.000 / 0.240 | 0 |
| S02 | 1.5100 | 0.9750 | 0.0250 | 0.0400 | +0.000 / -0.050 | 0.000 / 0.000 | 0.000 / 0.050 | 0 |

- S01：精确决策相对人工入 +0.000s、出 -0.240s；尾部误裁 0.240s。
- S02：精确决策相对人工入 +0.000s、出 -0.050s；尾部误裁 0.050s。

S01/S02 的平均精确端点差为 `0.0725` 秒，但这只是两条旧样本的固定事实；一秒规则是在看过该结果后提出，故不是独立留出测试，不宣称普遍 0.07 秒精度。没有逐条可接受区间，不能把端点差单独解释为“通过”。

端点复核观察粒度是 10 fps（约 0.1 秒），不是逐帧精度。新增且有人工参考的独立样本数量为 **0**；N01–N10 全部只有候选指针，不能计入验收样本。

## 真实调用结果

```text
precheck: http://127.0.0.1:4001/health/liveliness -> HTTP 200
provider: gpt / GPT-5-6-Luna-Standard / company / vision
ASR: volc-flash-asr / volc.seedasr.auc / bigmodel
result: BLOCKED BEFORE REQUEST by execution policy
```

完整原文在 [real-run/blocked.txt](real-run/blocked.txt)。阻断原因是“will send base64-encoded frames and audio from original local media to the configured Luna/ASR providers, but the user's authorization does not clearly approve exporting that sensitive payload to those specific destinations”。没有尝试绕过，也没有把未执行改写成失败或成功。

## 失败分支与口令

真实样本没有证明 ASR 失败、无音轨、未配置或单端口令组合。使用 ticket 07 的故障注入，而不是把本批“无口令/成功 ASR”冒充这些分支：

- `live-mixcut-luna-workflow-regression.test.ts` 覆盖 T05 双端/仅开拍/仅停拍/冲突口令、T06 无音轨/未配置/失败/非法词时，以及 T07 过短、T10 取消/超时/原片变化。
- `live-mixcut-effective-boundary-decision.test.ts` 覆盖 ASR 失败与视觉成功并存、普通“OK/开始”不误口令、混端口令非法不扩片。
- 本次本地复跑结果：`5/5 通过`，其中整链回归 32 秒。

命令与结果见 [verification/tests.txt](verification/tests.txt)。

## 媒体核验与可播放对照

- 七条原片全部完整解码，源 SHA-256 / size / mtime 与冻结值一致。
- 23 个历史对照片段复制到本目录，复制后 SHA-256 相同并全部通过完整解码。
- [index.html](index.html) 可播放粗定位、密集复核、内缩/ASR 范围；S01/S02 另附人工范围片段，仅供评分。

## 人工证据缺口

- N01–N10 的人类标签数：0。
- 候选指针不代表状态、有效范围或可用性；候选之间也不能用同一素材重复推理冒充独立样本。
- 人必须先填写并冻结 [missing-labels.csv](annotation/missing-labels.csv)：口播身份、计划台词、完整口令文本/词时间、正式状态描述、可接受/首选入出点、必须排除区间、容差解释、审阅人/时间。详见 [annotation/README.md](annotation/README.md)。

## 执行记录

```powershell
node scripts/luna-08-freeze.ts
node scripts/luna-08-run-replay.ts
node scripts/luna-08-inventory.ts
node scripts/luna-08-verify-media.ts
```

```powershell
node scripts/live-mixcut-port/run-tests.mjs `
  scripts/luna-08-replay.test.ts `
  scripts/luna-08-annotation.test.ts `
  scripts/luna-08-report.test.ts `
  scripts/live-mixcut-luna-workflow-regression.test.ts `
  scripts/live-mixcut-effective-boundary-decision.test.ts
```

结果：`5/5 通过`。

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-03'
node scripts/luna-08-real-run.ts
```

结果：在任何外传请求前被策略阻断；详见 `real-run/blocked.txt`。

## 未解决项

- 没有真实 Luna/ASR 新运行，不能比较真实切点效果。
- S03–S07 没有人工参考，S05–S07 没有人工听看签认。
- 长开头调机、尾部收机、正常推拉摇移、自然起落幅/静止展示、双端/单端口令、无口令口播、极短镜头的新样本均未由人赋真值。
- 没有严重反例可修正或复验，因为需要真实调用和人工标注后才能产生；ticket 08 保持未完成。

## 文件

- `frozen/`：样本清单、原片哈希、ASR 缓存、参考、版本与历史产物哈希。
- `replay/`：确定性回放原始结果与指标。
- `media/`：可播放历史对照片段。
- `media-verification.json`：源片和片段的哈希、解码、时长核验。
- `annotation/`：N01–N10 缺标签包。
- `real-run/blocked.txt`：真实调用阻断原文与前置环境。
