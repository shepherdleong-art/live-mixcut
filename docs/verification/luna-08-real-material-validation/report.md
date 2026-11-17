# Luna 08 · Run 07 → 08 → 09 有界不确定真实验收（含 S04 child retry）

日期：2026-11-17\
分支：`spec/luna-08-rerun-2`\
基于：`e459d4e`\
历史：`luna08-20261117-07` → `luna08-20261117-08`\
本次：`luna08-20261117-09`\
证据：`real-run/authorized-luna08-20261117-09/run09-retry1/combined/`\
S04 子尝试：`real-run/authorized-luna08-20261117-09/run09-retry1/`

## 结论

**S02 最终精确起点为 `1.000s`，没有重复内缩。** 本次 live 入点复核原始值为 `0.000s`、warning 为 `无`，最终精确范围 `1.000–6.503s`。这满足“最终起点 1.000s、无 double trim”，但本次没有重新命中 run 07 的 raw `0.800s` 分支；该分支仍由 run 08 的 `fix-acceptance-replay.json` 确定性回放证明。

**S03 自动完成，但 live 模型没有走预期的有界不确定合成。** 本次 tail 的 observations 是 `formal` 至 `8.703s`、`uncertain` `8.703–8.803s`、`release` 自 `8.803s`；但模型 `boundary.decision` 是 `trim`，`boundary.uncertaintySec` 是 `8.803–8.903s`，与 observational uncertain 区间不一致。解析器因此保留直接端点 `8.803s`，没有伪造 `8.703s` 保守合成端点。实际精确范围 `1.000–7.803s`、渲染 `1.000–7.800s`；若按 observations 的 uncertain 起点应用有界策略才会得到精确 `1.000–7.703s`、渲染 `1.000–7.680s`，本次未发生。

**S04 已由同一隔离项目内的 `run09-retry1` 恢复。** 初始 run 的 head 在 observations 前收到 HTTP 502；子尝试只重试 S04，复用 coarse、tail 和 ASR，只发出 1 次 head HTTP 200（0 次 ASR、0 次 502）。live head 观察到 `setup` `0.000–1.000s` → `formal` `1.000–3.000s`，没有 `uncertain` 段，因此条件预期 `0.900s → 1.900–5.303s / render 1.920–5.280s` 不适用。直接 head trim `1.000s` 经冗余内缩 guard 得到最终 exact `1.000–5.403s`、render `1.000–5.400s`；warning：“入点复核仅向内细化 1.000s，未超过强制 1 秒内缩；按原片边沿计算，避免重复裁切（原始复核值保留）”。

**稳定性。** S05–S07 精确/渲染范围与 run 07、08 完全不变；S01 本次变为 `1.000–6.800s`（较 run 08 出点 +0.100s）；S02 出点为 `6.503s`。S01/S02 人工参考精确端点 MAE 从 run 07 `0.30925`、run 08 `0.12250` 变为 run 09 `0.08425`。仍只有两条旧人工范围、非独立留出，不能外推为普遍精度。

**本票仍不完成。** 没有 S03–S07 的人工边界签认，也没有 S05–S07 的人耳听看。本次不能宣称真实切点人工验收通过，也不能建议把自动边界作为已验收默认。Ticket 08 保持 `Execution: claimed`。

## 请求验收结果

| 项目 | 结论 | 证据 |
| --- | --- | --- |
| S02 最终精确起点 | **PASS**：`1.000s` | run 09 readback |
| S02 无 double trim | **PASS（live final）**；raw head `0.000s`，无重复一秒 | `before-after-3way.json` |
| S02 raw=0.800s 分支 | 本次未重现；run 07 事实回放仍为 final `1.000s` | run 08 `fix-acceptance-replay.json` |
| S03 自动完成 | **PASS（实际）**：`1.000–7.803s` | run 09 readback |
| S03 预期有界端点 `8.703s` | **未发生**；live decision `trim`，uncertainty 与 observations 不一致 | `run09-diagnostics.json` |
| S04 初始 head | 初始 HTTP 502；子尝试仅重试 S04 | `real-run/authorized-luna08-20261117-09/run09-retry1/retry-result.json` |
| S04 最终范围 | **PASS**：`1.000–5.403s` / render `1.000–5.400s` | combined readback |
| S04 有界 0.900s 分支 | **不适用**；live observations 为 `setup → formal`，无 `uncertain` 段 | `run09-diagnostics.json` |
| S01/S05/S06/S07 稳定性 | S05–S07 不变；S01 出点 +0.100s | 三段范围表 |

## 调用、成本与耗时

| 指标 | 07 | 08 | 09 |
| --- | ---: | ---: | ---: |
| run state | `failed` | `failed` | `completed` |
| 自动完成 | 6/7 | 5/7 | 7/7 |
| Luna HTTP attempts | 17 | 19 | 20 |
| Luna HTTP 200 / 502 / other | 17 / 0 / 0 | 19 / 0 / 0 | 19 / 1 / 0 |
| Retry attempts above one per stage | 0 | 0 | 0 |
| ASR HTTP 200 / attempts | 7 / 7 | 7 / 7 | 7 / 7 |
| ASR retry surplus | 0 | 0 | 0 |
| 模型累计 HTTP 时间 | 284267 ms | 345314 ms | 369370 ms |
| 整次 run 时间 | 142383 ms | 153091 ms | 203868 ms |
| 记录成本 | 340000 micros | 380000 micros | 380000 micros |
| 输入 / 输出 token | 389192 / 11908 | 446386 / 13899 | 440567 / 13515 |
| COS requests | 648 | 555 | 551 |
| 新 previews | 12 | 10 | 14 |

合并后的 run 09 共 **20 次模型 HTTP**：**19 次 200、1 次 502**。初始 attempt 为 19 次（18×200、1×502）；`run09-retry1` 为 1 次（1×200、0×502），没有触发额外 stage retry。模型成功响应均为 `GPT-5-6-Luna-Standard`。19 条 usage ledger 合计 `380000` micros；该 ledger 未编码币种。ASR 为 7/7 HTTP 200，状态计数 `{"transcribed":5,"no_speech":2}`。

S04 child retry：

| 路径 | Luna | 200 / 502 | ASR | 模型时间 | 成本 |
| --- | ---: | --- | ---: | ---: | ---: |
| initial `luna08-20261117-09` | 19 | 18 / 1 | 7 | 345047 ms | 360000 micros |
| `run09-retry1` | 1 | 1 / 0 | 0 | 24323 ms | 20000 micros |

Provider / destination：

- Luna：`gpt / GPT-5-6-Luna-Standard / company`，local `http://127.0.0.1:4001/v1/chat/completions`，upstream `https://llm-gateway-idc.linshimuye.com/v1`。
- ASR：`volc-flash-asr / volc.seedasr.auc / bigmodel`，endpoint `https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash`。
- COS：`chanzhong-1314313902.linshimuye.com` / signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`。

阶段耗时（run 09）：

| 阶段 | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| vision | 7 | 7 | 0 | 185711 | 34476 |
| prepare | 5 | 5 | 0 | 98977 | 27605 |
| coarse | 5 | 5 | 0 | 97169 | 26056 |
| head | 5 | 4 | 1 | 120608 | 28995 |
| tail | 5 | 5 | 0 | 113079 | 32839 |

## 三段范围

| 样本 | 07 exact | 08 exact | 09 exact | 09 render | 08→09 入/出 | 09 head / tail | 09 pending |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| S01 | 1.000–6.703 | 1.000–6.700 | 1.000–6.800 | 1.000–6.800 | +0.000 / +0.100 | complete @ 0.000s / complete @ 7.800s | — |
| S02 | 1.800–6.500 | 1.000–6.450 | 1.000–6.503 | 1.000–6.480 | +0.000 / +0.053 | complete @ 0.000s / complete @ 7.503s | — |
| S03 | 未生成 | 未生成 | 1.000–7.803 | 1.000–7.800 | — | complete @ 0.000s / complete @ 8.803s | — |
| S04 | 2.200–4.903 | 未生成 | 1.000–5.403 | 1.000–5.400 | — | complete @ 1.000s / complete @ 6.403s | — |
| S05 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.520–6.280 | +0.000 / +0.000 | 未调用 / 未调用 | — |
| S06 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | +0.000 / +0.000 | 未调用 / 未调用 | — |
| S07 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | +0.000 / +0.000 | 未调用 / 未调用 | — |

S01 出点从 run 08 `6.700s` 移到 `6.800s`；S02 出点从 `6.450s` 移到 `6.503s`。S03 从“无范围”变为 `1.000–7.803s`。S04 初始无范围，child retry 成功后为 `1.000–5.403s`；合并完成数为 **7/7**。

## S02 头部

| 路径 | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| run 07 live | 0.800s | 无 | 1.800–6.500s | 1.800–6.480s |
| run 08 live | 0.000s | 无 | 1.000–6.450s | 1.000–6.440s |
| run 09 live | 0.000s | 无 | 1.000–6.503s | 1.000–6.480s |
| run 07 facts → current decision（0 network） | 0.800s | guard warning | 1.000–6.500s | 1.000–6.480s |

live 的最终起点为 `1.000s`，未在复核端点之上再次叠加一秒。

## S03 live 诊断

- coarse：`0.000–8.937s`，结构完整。
- head：`complete` @ `0.000s`。
- tail decision：`trim`；endpoint：`8.803s`；uncertainty：`8.803–8.903s`。
- observations：`formal` 至 `8.703s` → `uncertain` `8.703–8.803s` → `release` 自 `8.803s`。
- 有界合成未应用原因：`model decision is trim, not uncertain`；`observation uncertainty 8.703–8.803s differs from boundary.uncertaintySec 8.803–8.903s`。
- 实际：`1.000–7.803s`，渲染 `1.000–7.800s`。如果只按 observations 的 uncertain 起点 `8.703s` 生成保守 exact/render，本应为 `1.000–7.703s` / `1.000–7.680s`；该结果没有写回。

## S04 child retry 诊断

- 初始 attempt：head failure `provider_failed`，message “GPT / OpenAI (openai-compatible) 请求失败（HTTP 502）：上游未提供可安全识别的原因”。coarse、tail、ASR 与分类均已缓存。
- `run09-retry1`：只处理 S04；coarse 与 tail 复用，ASR 调用 0，新 head 调用 1 次 HTTP 200。
- head observations：`setup` `0.000–1.000s` → `formal` `1.000–3.000s`；无 uncertain 段。
- decision `trim`，endpoint `1.000s`，uncertainty `0.900–1.100s`。直接复核的 `1.000s` 未超过强制一秒，guard 保留原事实并得到最终起点 `1.000s`。
- final：`complete`；exact `1.000–5.403s`、render `1.000–5.400s`；warning “入点复核仅向内细化 1.000s，未超过强制 1 秒内缩；按原片边沿计算，避免重复裁切（原始复核值保留）”。

## 人工参考与缺口

| 样本 | 人工 s | 07 MAE | 08 MAE | 09 MAE | 09 入/出误差 s | 09 头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| S01 | 1.00–7.04s | 0.16850 | 0.17000 | 0.12000 | 0.000 / -0.240 | 0.000 / 0.240 |
| S02 | 1.00–6.60s | 0.45000 | 0.07500 | 0.04850 | 0.000 / -0.097 | 0.000 / 0.097 |

S01/S02 的 09 精确端点平均 MAE 为 `0.08425s`；run 07 为 `0.30925s`、run 08 为 `0.12250s`，历史固定内缩为 `0.0725s`。两条参考都不是独立留出。

- S03/S04–S07：仍没有人工边界真值，不能写“人工通过”。
- S05–S07：ASR 和范围是机器事实，尚未完成人耳听看。
- 新增人工标签：**0**；N01–N10 仍缺。

## 媒体、哈希与隔离

- run 09 新 previews：14 个；全部存在 `true`、SHA-256 匹配 `true`、当前完整解码 `true`、视频流时长在一帧内 `true`、首帧坐标 SSIM ≥0.95 `true`。
- 首帧 SSIM 范围：`0.997655–0.999470`。
- 七条原片运行前/后/当前哈希、size、mtime 未变：`true`。
- 生产 DB 主库前后 SHA-256：`01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`；运行期间未变 `true`；当前仍等于运行结束 `true`。
- run 09 使用隔离目录 `.cache/luna08-runs/luna08-20261117-09`；04–08 的 72 个证据文件 before/after SHA-256、size、mtime 全部相同，见 `prior-evidence-preservation.json`。
- 请求体、headers、签名、图片和音频字节均不写入证据；sanitization `true`，forbidden tokens `0`。

## 授权

用户明确授权本 run 将 S01–S07 的本地抽帧和音频发送到 `GPT-5-6-Luna-Standard`、Volc ASR，以及 COS `chanzhong-1314313902.linshimuye.com` / signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`，仅用于 Luna 取图。记录见 `authorization.md`；没有发现其他外传目的地。

## 默认启用判断

**不通过。** S02 的 live 结果满足起点要求，S04 的初始 502 已由同项目 child retry 恢复为 7/7；但：

1. S03 的 live 模型改变为 `trim` 且 uncertainty 标签与 observations 不一致，预期 `8.703s` 有界端点没有发生；
2. S01 出点发生 `+0.100s` 漂移；
3. S03–S07 仍无人工边界签认，S05–S07 仍无人工听看。

因此不能把本次写成“真实切点验收通过”，人工设置兜底必须保留。

## 执行记录

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-09'
$env:LUNA08_REAL_RUN_OUTPUT='docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-09'
$env:LUNA08_ISOLATED_ROOT='I:\实拍混剪工作台-PUIKIN\.cache\luna08-runs\luna08-20261117-09'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='luna08-20261117-09'
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-rerun-2-report.ts

# S04-only child retry
$env:LUNA08_PARENT_RUN_ID='luna08-20261117-09'
$env:LUNA08_RETRY_ID='run09-retry1'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-run09-s04-retry.ts
node scripts/luna-08-run09-combine.ts
$env:LUNA08_RUN_EVIDENCE_ROOT='real-run/authorized-luna08-20261117-09/run09-retry1/combined'
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
$env:LUNA08_LATEST_RUN_ROOT='real-run/authorized-luna08-20261117-09/run09-retry1/combined'
node scripts/luna-08-rerun-2-report.ts
```

## 文件

- `real-run/authorized-luna08-20261117-09/run09-retry1/combined/run.json`、`network-calls.json`、`stage-observations.json`、`readback.json`、`generation-snapshot.json`、`provider-usage.json`
- `real-run/authorized-luna08-20261117-09/run09-retry1/combined/comparison.json`、`comparison.csv`、`comparison-summary.json`
- `real-run/authorized-luna08-20261117-09/run09-retry1/combined/before-after-3way.json`、`before-after-3way.csv`、`run09-diagnostics.json`
- `real-run/authorized-luna08-20261117-09/run09-retry1/combined/previews/`：14 个真实片段，覆盖 7 条 complete。
- `real-run/authorized-luna08-20261117-09/run09-retry1/retry-result.json`、`run.json`、`network-calls.json`、`stage-observations.json`、`provider-usage.json`、`previews/S04-*.mp4`
- `real-run/authorized-luna08-20261117-09/authorization.md`、`real-run/authorized-luna08-20261117-09/run09-retry1/combined/sanitization.json`、`prior-evidence-preservation.json`
