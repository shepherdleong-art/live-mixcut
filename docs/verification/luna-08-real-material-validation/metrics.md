# Luna 08 metrics

## Before / after

| item | 07 | 08 | 09 |
| --- | ---: | ---: | ---: |
| state | `failed` | `failed` | `completed` |
| complete automatic boundaries | 6 / 7 | 5 / 7 | 7 / 7 |
| Luna HTTP attempts | 17 | 19 | 20 |
| Luna HTTP 200 | 17 | 19 | 19 |
| Luna HTTP 502 | 0 | 0 | 1 |
| retry surplus | 0 | 0 | 0 |
| ASR HTTP 200 / attempts | 7 / 7 | 7 / 7 | 7 / 7 |
| model wall time | 284267 ms | 345314 ms | 369370 ms |
| run duration | 142383 ms | 153091 ms | 203868 ms |
| recorded model cost | 340000 micros | 380000 micros | 380000 micros |
| prompt / completion tokens | 389192 / 11908 | 446386 / 13899 | 440567 / 13515 |
| COS requests | 648 | 555 | 551 |
| previews | 12 | 10 | 14 |
| S01/S02 human exact MAE | 0.30925 s | 0.12250 s | 0.08425 s |

## S02 acceptance

| path | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| 07 live | 0.800 | none | 1.800–6.500 | 1.800–6.480 |
| 08 live | 0.000 | none | 1.000–6.450 | 1.000–6.440 |
| 09 live | 0.000 | none | 1.000–6.503 | 1.000–6.480 |

## S03 actual

- coarse: `0.000–8.937`
- head: `complete @ 0.000s`
- tail decision: `trim`, endpoint `8.803s`, uncertainty `8.803–8.903s`
- observations: formal 5.902–8.703 -> uncertain 8.703–8.803 -> release 8.803–8.937
- bounded branch applied: false
- final exact/render: `1.000–7.803s` / `1.000–7.800s`
- conditional conservative exact/render: `1.000–7.703s` / `1.000–7.680s` (not applied)

## S04 actual

- coarse: `0.000–6.803`
- initial head: `failed`, `provider_failed`
- child retry: `run09-retry1`, 1 Luna / 0 ASR, 42158 ms
- head observations: `setup` `0.000–1.000s` -> `formal` `1.000–3.000s`; uncertain=false
- head decision: `trim`, endpoint `1.000s`
- tail: `complete @ 6.403s`
- final: `complete`, exact/render `1.000–5.403s` / `1.000–5.400s`

## Ranges

| sample | 07 status | 07 exact | 08 status | 08 exact | 09 status | 09 exact | 09 render | delta 08→09 |
| --- | --- | ---: | --- | ---: | --- | ---: | ---: | ---: |
| S01 | complete | 1.000–6.703 | complete | 1.000–6.700 | complete | 1.000–6.800 | 1.000–6.800 | +0.000 / +0.100 |
| S02 | complete | 1.800–6.500 | complete | 1.000–6.450 | complete | 1.000–6.503 | 1.000–6.480 | +0.000 / +0.053 |
| S03 | needs_evidence | 未生成 | needs_evidence | 未生成 | complete | 1.000–7.803 | 1.000–7.800 | — |
| S04 | complete | 2.200–4.903 | needs_evidence | 未生成 | complete | 1.000–5.403 | 1.000–5.400 | — |
| S05 | complete | 2.510–6.310 | complete | 2.510–6.310 | complete | 2.510–6.310 | 2.520–6.280 | +0.000 / +0.000 |
| S06 | complete | 2.080–5.120 | complete | 2.080–5.120 | complete | 2.080–5.120 | 2.080–5.120 | +0.000 / +0.000 |
| S07 | complete | 1.640–5.400 | complete | 1.640–5.400 | complete | 1.640–5.400 | 1.640–5.400 | +0.000 / +0.000 |

## Media / integrity

- preview count: 14
- all hashes match: true
- all full-decoded: true
- all video-stream durations within one frame: true
- all first-frame coordinate SSIM ≥ 0.95: true
- SSIM range: 0.997655–0.999470
- source hashes unchanged before/after/current: true
- production DB unchanged during run: true
- production DB current equals run end: true
- runs 04–08 unchanged: true
- new human labels: 0
