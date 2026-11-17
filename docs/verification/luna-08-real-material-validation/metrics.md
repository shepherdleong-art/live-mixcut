# Luna 08 metrics · Run 11

## Final parser/final `/6` post-processing

Run 11 live responses re-evaluated deterministically:

| sample | exact | render |
| --- | ---: | ---: |
| S01 | 1.000–6.700 | 1.000–6.680 |
| S02 | 1.000–6.403 | 1.000–6.400 |
| S03 | 2.500–7.803 | 2.520–7.800 |
| S04 | 1.000–4.802 | 1.000–4.800 |
| S05 | 2.510–6.310 | 2.520–6.280 |
| S06 | 2.080–5.120 | 2.080–5.120 |
| S07 | 1.640–5.400 | 1.640–5.400 |

Automatic boundaries: **7/7**. No new provider/ASR call was made for this deterministic re-evaluation. Human labels remain 0.

## Before / after

| item | 07 | 08 | 09 | 10 | 11 |
| --- | ---: | ---: | ---: | ---: | ---: |
| state | `failed` | `failed` | `completed` | `completed` | `completed` |
| complete automatic boundaries | 6/7 | 5/7 | 7/7 | 5/7 | 5/7 |
| Luna HTTP attempts | 17 | 19 | 20 | 19 | 19 |
| Luna HTTP 200 | 17 | 19 | 19 | 19 | 19 |
| Luna HTTP 502 | 0 | 0 | 1 | 0 | 0 |
| retry surplus | 0 | 0 | 0 | 0 | 0 |
| ASR HTTP 200 / attempts | 7/7 | 7/7 | 7/7 | 7/7 | 7/7 |
| model wall time | 284267 ms | 345314 ms | 369370 ms | 370928 ms | 380509 ms |
| run duration | 142383 ms | 153091 ms | 203868 ms | 162820 ms | 165868 ms |
| recorded model cost | 340000 micros | 380000 micros | 380000 micros | 380000 micros | 380000 micros |
| prompt / completion tokens | 389192/11908 | 446386/13899 | 440567/13515 | 441013/13210 | 441015/13799 |
| COS requests | 648 | 555 | 551 | 517 | 517 |
| previews | 12 | 10 | 14 | 10 | 10 |
| S01/S02 exact MAE | 0.30925 s | 0.12250 s | 0.08425 s | n/a | n/a |

## Gates

| gate | result |
| --- | --- |
| S02 final start 1.000s | PASS |
| S03 expected conservative branch observed | NOT OBSERVED |
| S03 coherent final range | FAIL |
| S03 fail closed without invalid range | PASS |
| S01 expected conservative branch observed | NOT OBSERVED |
| S01 fail closed without invalid range | PASS |
| S04 complete | PASS |
| S05–S07 stable | PASS |
| contradictory trim fail closed | PASS |

## S02 acceptance

- raw head: `0.000s`
- exact / render: `1.000–6.403s` / `1.000–6.400s`
- no double trim: `true`
- tail bounded uncertainty: `7.403–7.503s`

## S03 actual

- coarse: `0.000–8.937s`
- head observations: setup 0.000–0.700s → uncertain 0.700–1.500s → formal 1.500–3.000s
- head reported uncertainty: `1.500–1.800s`
- head observed uncertain: `0.700–1.500s`
- tail observations: formal 5.902–8.803s → uncertain 8.803–8.937s
- tail reported uncertainty: `8.803–8.903s`
- tail observed uncertain: `8.803–8.937s`
- tail release start: `—`
- actual exact / render: `—` / `—`
- task expectation `8.703s` branch: **not observed**
- diagnostic bounded exact / render (not applied): `1.000–7.803s` / `1.000–7.800s`

## S01 actual

- head: `keep_edge @ 0.000s`
- tail observations: formal 6.000–7.700s → release 7.700–9.020s
- tail reported uncertainty: `7.703–7.803s`
- tail observed uncertain: `—`
- formal end / release start: `7.700s` / `7.700s`
- actual exact / render: `—` / `—`
- task expectation `7.703s` branch: **not observed**
- diagnostic transition exact / render (not applied): `1.000–6.700s` / `1.000–6.680s`

## S04 actual

- head: `keep_edge @ 0.000s`
- tail: `trim / bounded_uncertainty @ 5.802s`
- exact / render: `1.000–4.802s` / `1.000–4.800s`

## Ranges

| sample | 07 | 08 | 09 | 10 | 11 | 11 render |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| S01 | 1.000–6.703 | 1.000–6.700 | 1.000–6.800 | needs_evidence | needs_evidence | — |
| S02 | 1.800–6.500 | 1.000–6.450 | 1.000–6.503 | 1.000–6.403 | 1.000–6.403 | 1.000–6.400 |
| S03 | needs_evidence | needs_evidence | 1.000–7.803 | needs_evidence | needs_evidence | — |
| S04 | 2.200–4.903 | needs_evidence | 1.000–5.403 | 1.000–5.303 | 1.000–4.802 | 1.000–4.800 |
| S05 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.520–6.280 |
| S06 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 |
| S07 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 |

## Media / integrity

- preview count: 10
- all hashes match: true
- all full-decoded: true
- all video-stream durations within one frame: true
- all first-frame coordinate SSIM ≥ 0.95: true
- SSIM range: 0.997655–0.999470
- max video-duration delta: 3000 µs
- source hashes unchanged before/after/current: true
- production DB unchanged during run: true
- production DB current equals run end: true
- runs 04–10 unchanged: true
- new human labels: 0
