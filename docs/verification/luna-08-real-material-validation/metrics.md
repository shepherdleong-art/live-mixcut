# Luna 08 metrics

## Before / after

| item | luna08-20261117-07 | luna08-20261117-08 |
| --- | ---: | ---: |
| state | `failed` | `failed` |
| complete automatic boundaries | 6 / 7 | 5 / 7 |
| Luna HTTP attempts | 17 | 19 |
| Luna retries | 0 | 0 |
| ASR HTTP attempts | 7 | 7 |
| model wall time | 284267 ms | 345314 ms |
| run duration | 142383 ms | 153091 ms |
| recorded model cost | 340000 micros | 380000 micros |
| previews | 12 | 10 |
| S01/S02 human exact MAE | 0.30925 s | 0.12250 s |

## S02 acceptance

| path | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| run 07 live | 0.800 | none | 1.800–6.500 | 1.800–6.480 |
| run 08 live | 0.000 | none | 1.000–6.450 | 1.000–6.440 |
| run 07 facts through current decision | 0.800 | guard warning present | 1.000–6.500 | 1.000–6.480 |

## S03 failure

- coarse: `2.252–8.937`, rangeStatus `confident`
- head review: `complete`, endpoint `0.000`
- tail review: `uncertain`, endpoint `—`, uncertainty `8.703–8.903s`
- final: `needs_evidence`, exact/render null, pending `出点复核未完成`

## Ranges

| sample | 07 status | 07 exact | 08 status | 08 exact | 08 render | frames | delta in/out |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
| S01 | complete | 1.000–6.703 | complete | 1.000–6.700 | 1.000–6.680 | 142 | +0.000 / -0.003 |
| S02 | complete | 1.800–6.500 | complete | 1.000–6.450 | 1.000–6.440 | 136 | -0.800 / -0.050 |
| S03 | needs_evidence | 未生成 | needs_evidence | 未生成 | 未生成 | — | — |
| S04 | complete | 2.200–4.903 | needs_evidence | 未生成 | 未生成 | — | — |
| S05 | complete | 2.510–6.310 | complete | 2.510–6.310 | 2.520–6.280 | 94 | +0.000 / +0.000 |
| S06 | complete | 2.080–5.120 | complete | 2.080–5.120 | 2.080–5.120 | 76 | +0.000 / +0.000 |
| S07 | complete | 1.640–5.400 | complete | 1.640–5.400 | 1.640–5.400 | 94 | +0.000 / +0.000 |

## Media / integrity

- preview count: 10
- all hashes match: true
- all full-decoded: true
- all video-stream durations within one frame: true
- all first-frame coordinate SSIM ≥ 0.95: true
- source hashes unchanged before/after/current: true
- production DB unchanged during run: true
- production DB current equals run end: true
- new human labels: 0
