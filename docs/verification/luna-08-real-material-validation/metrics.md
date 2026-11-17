# Luna 08 metrics

## Accepted real run

| item | value |
| --- | ---: |
| run | `luna08-20261117-07` |
| state | `failed` |
| complete automatic boundaries | 6 / 7 |
| model HTTP attempts | 17 |
| ASR HTTP attempts | 7 |
| excess model / ASR attempts | 0 / 0 |
| recorded model cost | 340000 micros |
| previews | 12 |

## Real ranges

| 样本 | 分流 | 状态 | 真实粗定位 s | 真实复核 s | 真实精确 s | 真实渲染 s | 帧 | 历史精确 s | 历史→真实入/出差 s |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| S01 | non_speech_visual_inset | 自动完成 | 0.000–7.750 | 0.000–7.703 | 1.000–6.703 | 1.000–6.680 | 142 | 1.00–6.80 | +0.000 / -0.097 |
| S02 | non_speech_visual_inset | 自动完成 | 0.000–8.620 | 0.800–7.500 | 1.800–6.500 | 1.800–6.480 | 117 | 1.00–6.55 | +0.800 / -0.050 |
| S03 | non_speech_visual_inset | 证据不足 | 未生成 | 未生成 | 未生成 | 未生成 | — | 1.00–7.80 | — |
| S04 | non_speech_visual_inset | 自动完成 | 0.000–6.803 | 1.200–5.903 | 2.200–4.903 | 2.200–4.880 | 67 | 1.00–5.50 | +1.200 / -0.597 |
| S05 | speech_asr | 自动完成 | 未生成 | 2.710–6.110 | 2.510–6.310 | 2.520–6.280 | 94 | 2.51–6.31 | +0.000 / +0.000 |
| S06 | speech_asr | 自动完成 | 未生成 | 2.280–4.920 | 2.080–5.120 | 2.080–5.120 | 76 | 2.08–5.12 | +0.000 / +0.000 |
| S07 | speech_asr | 自动完成 | 未生成 | 1.840–5.200 | 1.640–5.400 | 1.640–5.400 | 94 | 1.64–5.40 | +0.000 / +0.000 |

## Human-reference comparison (S01/S02 only)

| 样本 | 人工 s | 旧基线 MAE | 旧粗定位 MAE | 旧复核 MAE | 旧内缩 MAE | 新粗定位 MAE | 新复核 MAE | 新精确 MAE | 新渲染 MAE | 新入/出误差 s | 新头/尾残留 s | 新头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| S01 | 1.00–7.04 | 0.4900 | 1.1050 | 0.8800 | 0.1200 | 0.8550 | 0.8315 | 0.1685 | 0.1800 | +0.000 / -0.337 | 0.000 / 0.000 | 0.000 / 0.337 |
| S02 | 1.00–6.60 | 0.5100 | 1.5100 | 0.9750 | 0.0250 | 1.5100 | 0.5500 | 0.4500 | 0.4600 | +0.800 / -0.100 | 0.000 / 0.000 | 0.800 / 0.100 |

真实 S01/S02 精确端点平均 MAE 为 `0.30925` 秒；历史同一计算为 `0.0725` 秒。真实结果更差。两值都来自两条旧人工范围，不是独立留出评估，不能外推为普遍精度。

## Call timing

| stage | invocations | completed | failed | total s | max s |
| --- | ---: | ---: | ---: | ---: | ---: |
| vision | 7 | 7 | 0 | 165.9 | 31.0 |
| prepare | 4 | 4 | 0 | 79.4 | 25.8 |
| coarse | 4 | 4 | 0 | 88.7 | 24.9 |
| head | 3 | 3 | 0 | 66.0 | 23.7 |
| tail | 3 | 3 | 0 | 75.7 | 25.5 |

Luna HTTP POST: 17，总 284.267s。ASR HTTP POST: 7，总 4.737s。

## Media verification

- preview count: 12
- all hashes match: true
- all full-decoded: true
- all video-stream durations within one frame: true
- all first-frame coordinate SSIM ≥ 0.95: true
- source hashes unchanged before/after/current: true
- production DB unchanged during run: true

## Historical replay

| 样本 | 分流 | 历史精确 s | 历史渲染 s | 历史帧 | 人工参考 s |
| --- | --- | ---: | ---: | ---: | ---: |
| S01 | non_speech_visual_inset | 1.00–6.80 | 1.00–6.80 | 145 | 1.000–7.040 |
| S02 | non_speech_visual_inset | 1.00–6.55 | 1.00–6.52 | 138 | 1.000–6.600 |
| S03 | non_speech_visual_inset | 1.00–7.80 | 1.00–7.80 | 170 | 缺 |
| S04 | non_speech_visual_inset | 1.00–5.50 | 1.00–5.48 | 112 | 缺 |
| S05 | speech_asr | 2.51–6.31 | 2.52–6.28 | 94 | 缺 |
| S06 | speech_asr | 2.08–5.12 | 2.08–5.12 | 76 | 缺 |
| S07 | speech_asr | 1.64–5.40 | 1.64–5.40 | 94 | 缺 |
