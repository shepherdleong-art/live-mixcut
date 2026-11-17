# Luna 08 · Run 07 → 08 → 09 → 10 最终 live 验收

日期：2026-11-17\
Worktree：`luna-08-final`（`spec/luna-08-final`，基于 `8c717f6`）\
本次 run：`luna08-20261117-10`\
实际方法：`luna-edge-prompt/3` / `luna-boundary-parser/4` / `formula-luna-binding-final/4`\
证据：`real-run/authorized-luna08-20261117-10/`

## 结论

**S02 通过。** 最终精确起点为 `1.000s`，raw head 为 `0.000s`，head warning 为无；最终 exact/render 分别为 `1.000–6.403s` / `1.000–6.400s`。没有重复内缩。tail 首次打开有界不确定分支，保守端点 `7.403s`。

**S04 通过自动完成。** head 为 `keep_edge @ 0.000s`，没有 502，也没有重试；tail 为 `trim`，`bounded_uncertainty`，保守端点 `6.303s`。最终 exact `1.000–5.303s`、render `1.000–5.280s`。条件分支 `1.900–5.303s` 不适用，因为 live head 没有 uncertain 段。

**S03 未满足“产生连贯最终范围”的验收。** live tail 明确返回 `decision="uncertain"`，区间 `8.703–8.903s`；observations 为 `formal 5.902–8.703s → uncertain 8.703–8.803s → release 8.803–8.937s`。解析器 /4 只接受报告区间与观察 uncertain 段完全相等，因此没有合成预期端点 `8.703s`，最终状态为 `needs_evidence`、exact/render 均为空。它安全地 fail closed，没有生成旧的无效范围，但验收要求的是连贯范围，所以本次不能写 S03 通过。

**S01 也变为 fail closed。** live tail 为 `decision="uncertain"`，报告区间 `7.700–7.900s`，observations 为 `formal 6.003–7.703s → uncertain 7.703–7.903s → release 7.903–9.020s`。报告区间与观察 uncertain 段仅差 0.003s，但 /4 的精确相等条件仍然拒绝有界合成；最终 exact/render 均为空，较 run 09 的 `1.000–6.800s` 发生了可见回退。模型输出确实变化了，不能被描述成“稳定”。

**S05–S07 稳定。** 三条口播的 exact/render 与 run 07、08、09 完全不变。S02 的尾部由本 run 新触发有界不确定，因此出点从 run 09 `6.503s` 变为 `6.403s`；这是模型输出变化后的实际结果。

**人工验收仍未完成。** 只存在 S01/S02 两条旧人工参考，S03–S07 的人工边界和 S05–S07 的人工听看都为空。Ticket 08 保持 `Execution: claimed`；本报告不宣称人工切点通过，也不建议把自动边界作为已验收默认。

## 请求验收结果

| 项目 | 结果 | 实际事实 |
| --- | --- | --- |
| S02 最终起点 `1.000s` | **PASS** | raw head `0.000s`；exact `1.000–6.403s` |
| S02 无 double trim | **PASS** | final start 只从原片边沿加一次 `1.000s` |
| S03 连贯最终范围 | **FAIL** | `needs_evidence`；exact/render 均空；安全 fail closed |
| S03 有界端点 `8.703s` | **未应用** | 报告区间与观察 uncertain 段不是精确相等 |
| S03 矛盾 trim 不得产生无效范围 | **PASS（安全约束）** | 没有生成范围；但该安全行为不能替代连贯范围验收 |
| S04 自动完成 | **PASS** | exact `1.000–5.303s` / render `1.000–5.280s` |
| S04 head 有界 `0.900s` | **不适用** | 直接 head keep_edge @ 0.000s；tail 有界不确定 6.303s |
| S01 稳定 | **FAIL** | `needs_evidence`，无 exact/render；报告区间与观察段差 0.003s |
| S05–S07 稳定 | **PASS** | exact 与 render 均与 07/08/09 相同 |

## S02 头尾

| run | raw head | head warning | exact | render |
| --- | ---: | --- | ---: | ---: |
| 07 | 0.800 | 无 | 1.800–6.500 | 1.800–6.480 |
| 08 | 0.000 | 无 | 1.000–6.450 | 1.000–6.440 |
| 09 | 0.000 | 无 | 1.000–6.503 | 1.000–6.480 |
| 10 | 0.000 | 无 | 1.000–6.403 | 1.000–6.400 |

run 10 的 head observations：`formal 0.000–0.700s → formal 0.700–2.985s`。尾部 `bounded_uncertainty`：`formal 5.602–7.403s → uncertain 7.403–7.503s → release 7.503–8.620s`。

## S03 live 诊断

- coarse：`0.000–8.937s`
- head：`complete` / `keep_edge` @ `0.000s`
- tail：`uncertain` / `uncertain` / resolution `none`
- 报告 uncertainty：`8.703–8.903s`
- 观察 uncertain：`8.703–8.803s`
- observations：`formal 5.902–8.703s → uncertain 8.703–8.803s → release 8.803–8.937s`
- 有界分支：`false`
- 拒绝原因：`model decision is uncertain, but bounded synthesis requires the reported uncertainty interval to match the single observed uncertain segment exactly`；`reported uncertainty 8.703–8.903s differs from observed uncertain 8.703–8.803s`；`no fallback range was synthesized; the final status is needs_evidence`
- 实际 exact/render：`—` / `—`
- 条件保守 exact/render：`1.000–7.703s` / `1.000–7.680s`（未应用）

该结果说明 /4 的“有界不确定”实现仍然过严：它要求模型报告区间和观察 uncertain 段完全相等。run 10 的尾部明确被 `formal → uncertain → release` 夹住，但因为模型把 `8.703–8.903s` 报成区间、观察只到 `8.803s`，保守端点没有生成。不能为了通过验收把 `8.703s` 回填到本次 live 结果；该结果仍是 `needs_evidence`。

## S04 live 诊断

- coarse：`0.000–6.803s`
- head：`complete` / `keep_edge` @ `0.000s`
- head observations：`formal 0.000–1.100s → formal 1.100–3.000s`
- tail：`complete` / `trim` / `bounded_uncertainty`
- tail uncertainty：`6.303–6.403s`
- tail observations：`formal 3.802–5.902s → formal 5.902–6.303s → uncertain 6.303–6.403s → release 6.403–6.803s`
- 最终：`complete`，exact `1.000–5.303s`，render `1.000–5.280s`
- warning：模型端点不确定；已按相邻清晰状态保守定在 6.303s，原始响应与 6.303–6.403s 不确定区间保留
- 初始 502 / child retry：无 / 不需要

## 四段范围

| sample | 07 exact | 08 exact | 09 exact | 10 exact | 10 render | 09→10 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| S01 | 1.000–6.703 | 1.000–6.700 | 1.000–6.800 | needs_evidence | — | — |
| S02 | 1.800–6.500 | 1.000–6.450 | 1.000–6.503 | 1.000–6.403 | 1.000–6.400 | 0.000 / -0.100 |
| S03 | needs_evidence | needs_evidence | 1.000–7.803 | needs_evidence | — | — |
| S04 | 2.200–4.903 | needs_evidence | 1.000–5.403 | 1.000–5.303 | 1.000–5.280 | 0.000 / -0.100 |
| S05 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.520–6.280 | 0.000 / 0.000 |
| S06 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 0.000 / 0.000 |
| S07 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 0.000 / 0.000 |

## 调用、成本与耗时

| 指标 | 07 | 08 | 09 | 10 |
| --- | ---: | ---: | ---: | ---: |
| run state | `failed` | `failed` | `completed` | `completed` |
| complete boundaries | 6/7 | 5/7 | 7/7 | 5/7 |
| Luna HTTP attempts | 17 | 19 | 20 | 19 |
| Luna HTTP 200 | 17 | 19 | 19 | 19 |
| Luna HTTP 502 | 0 | 0 | 1 | 0 |
| retry surplus | 0 | 0 | 0 | 0 |
| ASR HTTP 200 / attempts | 7/7 | 7/7 | 7/7 | 7/7 |
| model wall time | 284267 ms | 345314 ms | 369370 ms | 370928 ms |
| run duration | 142383 ms | 153091 ms | 203868 ms | 162820 ms |
| recorded model cost | 340000 micros | 380000 micros | 380000 micros | 380000 micros |
| prompt / completion tokens | 389192/11908 | 446386/13899 | 440567/13515 | 441013/13210 |
| COS requests | 648 | 555 | 551 | 517 |
| previews | 12 | 10 | 14 | 10 |
| S01/S02 exact MAE | 0.30925 s | 0.12250 s | 0.08425 s | n/a |

run 10 共 **19 次 Luna HTTP 200**、**0 次 502 / 其他**，模型成功响应均为 `GPT-5-6-Luna-Standard`；ASR 为 **7/7 HTTP 200**，状态计数 `{"transcribed":5,"no_speech":2}`。没有模型或 ASR 重试。run 10 的模型累计 HTTP 时间为 **370928 ms**，整次 run 为 **162820 ms**，usage ledger 合计 **380000 micros**（账本未编码币种），输入/输出 token 为 **441013/13210**。

run 10 阶段耗时：

| stage | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| vision | 7 | 7 | 0 | 203657 | 37816 |
| prepare | 4 | 4 | 0 | 76595 | 25672 |
| coarse | 4 | 4 | 0 | 90548 | 25203 |
| head | 4 | 4 | 0 | 98150 | 25140 |
| tail | 4 | 4 | 0 | 113397 | 30814 |

## 人工参考与缺口

| sample | 人工 s | latest MAE | latest 入/出误差 s |
| --- | ---: | ---: | ---: |
| S01 | 1.000–7.040 | — | — |
| S02 | 1.000–6.600 | 0.09850 | 0.000 / -0.197 |
| S03 | — | — | — |
| S04 | — | — | — |
| S05 | — | — | — |
| S06 | — | — | — |
| S07 | — | — | — |

run 10 只有 S02 仍有可计算的人工端点误差（入 `0.000`、出 `-0.197`）；S01 没有范围，因此不能把“两条旧参考的 MAE”继续当成 10 的完整指标。新增人工标签仍为 **0**，S03–S07 边界与 S05–S07 听看仍缺。

## 媒体、哈希与隔离

- run 10 新 previews：**10**；存在 `true`、SHA-256 匹配 `true`、完整解码 `true`、视频流时长在一帧内 `true`、坐标首帧 SSIM ≥0.95 `true`。
- 首帧 SSIM 范围：`0.997655`–`0.999470`；最大视频流时长差 `13667 µs`。
- 七条原片运行前/后/当前哈希、size、mtime 未变：`true`。
- 生产 DB 主库运行前/后 SHA-256 均为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`；运行期间未变 `true`；当前等于运行结束 `true`。
- run 10 使用隔离目录 `.cache/luna08-runs/luna08-20261117-10`；04–09 共 **167** 个证据文件、**25443908** 字节 before/after 全部相同，见 `prior-evidence-preservation.json`。
- 请求体、headers、签名、图片和音频字节均不写入证据；sanitization `passed=true`，forbidden tokens `0`。

## 授权

用户明确授权本 run 将 S01–S07 的本地抽帧和音频发送到 `GPT-5-6-Luna-Standard`、Volc ASR，以及 COS `chanzhong-1314313902.linshimuye.com` / signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`，仅用于 Luna 取图和分析。记录见 `real-run/authorized-luna08-20261117-10/authorization.md`；没有发现其他外传目的地。

## 默认启用判断

**不通过。** S02 与 S04 满足本次自动目标，S05–S07 稳定；但 S03 没有产生连贯范围，S01 也从 run 09 的完整范围退回到 `needs_evidence`。这是本轮真实 provider 输出与 /4 严格区间等号判定的组合结果。应保留人工边界兜底；Ticket 08 保持 `Execution: claimed`，不能升级为人工验收或默认启用。

## 执行记录

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-10'
$env:LUNA08_REAL_RUN_OUTPUT='real-run/authorized-luna08-20261117-10'
$env:LUNA08_ISOLATED_ROOT='I:/实拍混剪工作台-PUIKIN/.cache/worktrees/luna-08-final/.cache/luna08-runs/luna08-20261117-10'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='luna08-20261117-10'
$env:LUNA08_RUN_EVIDENCE_ROOT='real-run/authorized-luna08-20261117-10'
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-run10-report.ts
```

## 文件

- `real-run/authorized-luna08-20261117-10/run.json`、`network-calls.json`、`stage-observations.json`、`readback.json`、`generation-snapshot.json`、`provider-usage.json`
- `real-run/authorized-luna08-20261117-10/before-after-4way.json`、`before-after-4way.csv`、`run10-diagnostics.json`
- `real-run/authorized-luna08-20261117-10/comparison.json`、`comparison.csv`、`prior-evidence-preservation.json`、`sanitization.json`
- `real-run/authorized-luna08-20261117-10/previews/`：10 个真实片段，覆盖 5 条 complete
- `real-run/authorized-luna08-20261117-10/authorization.md`
