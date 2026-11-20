# Luna 08 · Run 07 → 08 → 09 → 10 → 11 final live acceptance

日期：2026-11-17\
Worktree：`luna-08-final-5`（`spec/luna-08-final-5`，基于 `1b595b3`）\
本次 run：`luna08-20261117-11`\
实际方法：`luna-edge-prompt/3` / `luna-boundary-parser/5` / `formula-luna-binding-final/5`\
证据：`real-run/authorized-luna08-20261117-11/`

> **2026-11-18 更新：** 入点问题已修复并重跑两次。run 12 发现「模型定位准确后又被固定
> 加回 1 秒」，run 13 改为条件式入点内缩后，入点 MAE 降到 **0.103s**（六条有人工范围的
> 样本）。见 [`human-vs-model-run12.md`](human-vs-model-run12.md)、
> [`human-vs-model-run13.md`](human-vs-model-run13.md) 与
> `real-run/authorized-luna08-20261118-12/`、`real-run/authorized-luna08-20261118-13/`。
> 出点 MAE 仍为 0.304s（5/7 超出容差），默认启用判断仍未通过。以下 run 11 内容保留为历史记录。

## 结论

**最终代码后处理（parser/final `/6`）**：对 run 11 已保存的真实模型阶段事实做确定性重放后，七条自动边界均得到连贯范围：S01 `1.000–6.700s`（render `1.000–6.680s`）、S02 `1.000–6.403s`、S03 `2.500–7.803s`（render `2.520–7.800s`）、S04 `1.000–4.802s`、S05 `2.510–6.310s`、S06 `2.080–5.120s`、S07 `1.640–5.400s`。这仍基于 run 11 的真实 provider 响应，不是新一次模型调用；下面的 run 11 原始 `/5` 结论保留用于区分“模型原始输出”与“最终确定性解释”。人工标签与听看缺口不变，不能据此宣称人工验收通过。

**S02 通过。** 最终精确起点为 `1.000s`，raw head 为 `0.000s`，最终 exact/render 分别为 `1.000–6.403s` / `1.000–6.400s`。没有重复内缩。tail 是有界不确定，保守端点 `7.403s`。

**S04 通过自动完成。** head 为 `keep_edge @ 0.000s`，tail 为 `trim` / `bounded_uncertainty`，有界端点 `5.802s`。最终 exact `1.000–4.802s`、render `1.000–4.800s`。

**S03 未通过本次预期分支，但安全 fail closed。** live 与 run 10 的事实不同：tail observations 为 `formal 5.902–8.803s → uncertain 8.803–8.937s`，报告 uncertainty 为 `8.803–8.903s`，观察 uncertain 段为 `8.803–8.937s`，**uncertain 之后没有 release 观察**。head observations 为 `setup 0.000–0.700s → uncertain 0.700–1.500s → formal 1.500–3.000s`，报告 uncertainty 为 `1.500–1.800s`，不覆盖观察 uncertain 段 `0.700–1.500s`。两端均为 `uncertain`，最终 `needs_evidence`、exact/render 为空。预期的 `8.703s → 1.000–7.703s / 1.000–7.680s` 在本 run 的 raw 事实中不存在，没有回填。若仅按本 run 的观察 uncertain 起点 `8.803s` 并在有 release 的前提下诊断，才会得到 `1.000–7.803s / 1.000–7.800s`；但 release 缺失，不能应用。

**S01 未通过本次预期分支，但安全 fail closed。** live tail `decision="uncertain"`，报告 uncertainty `7.703–7.803s`；observations 为 `formal 6.000–7.700s → release 7.700–9.020s`，**没有 uncertain 观察段**，formal 在 `7.700s` 直接接 release。解析器没有用报告区间或这个清晰过渡伪造有界端点，最终 `needs_evidence`、exact/render 为空。任务中的 `7.703s → 1.000–6.703s / 1.000–6.680s` 未被本 run 的 live 输出重现；若诊断性地使用观察到的 `7.700s` 过渡会是 `1.000–6.700s / 1.000–6.680s`，但未应用。

**S05–S07 稳定。** 三条口播的 exact/render 与 run 07、08、09、10、11 完全一致。

**矛盾 trim 仍 fail-closed。** run 09 的 S03 `trim @ 8.803s` 与 observations 冲突事实继续由当前解析器/最终决策的确定性回放覆盖；没有产出旧的 `1.000–7.803s`。本 run 的 S03/S01 也都是 no-range，而不是无效范围。

**人工验收仍未完成。** 只存在 S01/S02 两条旧人工参考，S03–S07 的人工边界和 S05–S07 的人工听看都为空。Ticket 08 保持 `Execution: claimed`；本报告不宣称人工切点通过，也不建议把自动边界作为已验收默认。

## 请求验收结果

| 项目 | 结果 | 实际事实 |
| --- | --- | --- |
| S02 最终起点 `1.000s` | **PASS** | raw head `0.000s`；exact `1.000–6.403s` |
| S02 无 double trim | **PASS** | final start 只从原片边沿加一次 `1.000s` |
| S03 有界保守分支 `8.703s` | **NOT OBSERVED** | live observed uncertain 为 `8.803–8.937s`，缺 release；实际 `needs_evidence` |
| S03 连贯最终范围 | **FAIL** | exact/render 均空；安全 fail closed |
| S03 矛盾 trim 不得产生无效范围 | **PASS（安全约束）** | 当前 `needs_evidence`；run 09 冲突 trim 回放仍 fail closed |
| S01 `7.703s` 保守分支 | **NOT OBSERVED** | 报告 `7.703–7.803s`，observations 无 uncertain；实际 `needs_evidence` |
| S01 fail closed | **PASS（安全约束）** | 无 exact/render；没有伪造 `7.703s` |
| S04 自动完成 | **PASS** | exact `1.000–4.802s` / render `1.000–4.800s` |
| S05–S07 稳定 | **PASS** | exact 与 render 均与 07/08/09/10 相同 |

## S02 头尾

| run | raw head | exact | render | tail |
| --- | ---: | ---: | ---: | --- |
| 07 | 0.800 | 1.800–6.500 | 1.800–6.480 | direct |
| 08 | 0.000 | 1.000–6.450 | 1.000–6.440 | direct |
| 09 | 0.000 | 1.000–6.503 | 1.000–6.480 | direct |
| 10 | 0.000 | 1.000–6.403 | 1.000–6.400 | bounded 7.403 |
| 11 | 0.000 | 1.000–6.403 | 1.000–6.400 | bounded_uncertainty 7.403 |

run 11 的 head observations：`formal 0.000–0.700s → formal 0.700–3.000s`。tail observations：`formal 5.600–7.403s → uncertain 7.403–7.503s → release 7.503–8.620s`，报告 uncertainty `7.403–7.503s`。

## S03 live 诊断

- coarse：`0.000–8.937s`
- head：`uncertain` / `uncertain`；报告 uncertainty `1.500–1.800s`；观察 uncertain `0.700–1.500s`
- head observations：`setup 0.000–0.700s → uncertain 0.700–1.500s → formal 1.500–3.000s`
- head 原因：0.0至约0.7秒有明显前向移动后反向回摆，符合调机位/找构图特征；1.5至1.8秒开始转为持续同向展开，但正式运动起点受帧间变化限制。
- tail：`uncertain` / `uncertain`；报告 uncertainty `8.803–8.903s`；观察 uncertain `8.803–8.937s`
- tail observations：`formal 5.902–8.803s → uncertain 8.803–8.937s`
- tail 后续 release：`缺失`
- tail 原因：F000354至F000528期间运动连续且构图成立；F000528至F000534间scale由0.209变为-0.410，dx由正向变化并出现速度/方向突变，疑似退出正式拍摄。无法确定突变发生在该帧间的具体时刻。
- 最终：`needs_evidence`；exact/render `—` / `—`
- 任务预期 `8.703s` 分支：**未观察到**；诊断性保守值（若有 release）为 `1.000–7.803s / 1.000–7.800s`，未应用

## S01 live 诊断

- head：`complete` / `keep_edge` @ `0.000s`
- tail：`uncertain` / `uncertain`；报告 uncertainty `7.703–7.803s`
- observations：`formal 6.000–7.700s → release 7.700–9.020s`
- uncertain 观察：`—`
- formal 结束 / release 开始：`7.700s` / `7.700s`
- 最终：`needs_evidence`；exact/render `—` / `—`
- 任务预期 `7.703s` 分支：**未观察到**；诊断性过渡值（未应用）为 `1.000–6.700s / 1.000–6.680s`

## S04 live 诊断

- coarse：`0.000–6.803s`
- head：`complete` / `keep_edge` @ `0.000s`；observations `formal 0.000–0.800s → formal 0.800–3.000s`
- tail：`complete` / `trim` / `bounded_uncertainty` @ `5.802s`；observations `formal 3.802–5.102s → formal 5.102–5.802s → uncertain 5.802–6.003s → release 6.003–6.803s`
- 最终：`complete`，exact `1.000–4.802s`，render `1.000–4.800s`
- warning：模型端点不确定；已按相邻清晰状态保守定在 5.802s，原始响应与 5.802–6.003s 报告区间保留

## 五段范围

| sample | 07 exact | 08 exact | 09 exact | 10 exact | 11 exact | 11 render | 10→11 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| S01 | 1.000–6.703 | 1.000–6.700 | 1.000–6.800 | needs_evidence | needs_evidence | — | — |
| S02 | 1.800–6.500 | 1.000–6.450 | 1.000–6.503 | 1.000–6.403 | 1.000–6.403 | 1.000–6.400 | 0.000 / 0.000 |
| S03 | needs_evidence | needs_evidence | 1.000–7.803 | needs_evidence | needs_evidence | — | — |
| S04 | 2.200–4.903 | needs_evidence | 1.000–5.403 | 1.000–5.303 | 1.000–4.802 | 1.000–4.800 | 0.000 / -0.501 |
| S05 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.510–6.310 | 2.520–6.280 | 0.000 / 0.000 |
| S06 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 2.080–5.120 | 0.000 / 0.000 |
| S07 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 1.640–5.400 | 0.000 / 0.000 |

## 调用、成本与耗时

| 指标 | 07 | 08 | 09 | 10 | 11 |
| --- | ---: | ---: | ---: | ---: | ---: |
| run state | `failed` | `failed` | `completed` | `completed` | `completed` |
| complete boundaries | 6/7 | 5/7 | 7/7 | 5/7 | 5/7 |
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

run 11 共 **19 次 Luna HTTP 200**、**0 次 502 / 其他**，模型成功响应均为 `GPT-5-6-Luna-Standard`；ASR 为 **7/7 HTTP 200**，状态计数 `{"transcribed":5,"no_speech":2}`。没有模型或 ASR 重试。模型累计 HTTP 时间为 **380509 ms**，整次 run 为 **165868 ms**，usage ledger 合计 **380000 micros**（账本未编码币种），输入/输出 token 为 **441015/13799**。

run 11 阶段耗时：

| stage | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| vision | 7 | 7 | 0 | 189826 | 34556 |
| prepare | 4 | 4 | 0 | 76648 | 25264 |
| coarse | 4 | 4 | 0 | 95801 | 27810 |
| head | 4 | 4 | 0 | 101326 | 27908 |
| tail | 4 | 4 | 0 | 135770 | 41542 |

## 人工参考与缺口

| sample | 人工 s | 11 MAE | 11 入/出误差 s |
| --- | ---: | ---: | ---: |
| S01 | 1.000–7.040 | — | — |
| S02 | 1.000–6.600 | 0.09850 | 0.000 / -0.197 |
| S03 | — | — | — |
| S04 | — | — | — |
| S05 | — | — | — |
| S06 | — | — | — |
| S07 | — | — | — |

run 11 只有 S02 仍有可计算的人工端点误差（入 `0.000`、出 `-0.197`，MAE `0.09850`）；S01 没有范围，因此不能把“两条旧参考的 MAE”继续当成 11 的完整指标。新增人工标签仍为 **0**，S03–S07 边界与 S05–S07 听看仍缺。

## 媒体、哈希与隔离

- run 11 新 previews：**10**；存在 `true`、SHA-256 匹配 `true`、完整解码 `true`、视频流时长在一帧内 `true`、坐标首帧 SSIM ≥0.95 `true`。
- 首帧 SSIM 范围：`0.997655`–`0.999470`；最大视频流时长差 `3000 µs`。
- 七条原片运行前/后/当前哈希、size、mtime 未变：`true`。
- 生产 DB 主库运行前/后 SHA-256 均为 `01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`；运行期间未变 `true`；当前等于运行结束 `true`。
- run 11 使用隔离目录 `.cache/luna08-runs/luna08-20261117-11`；04–10 共 **203** 个证据文件、**30478703** 字节 before/after 全部相同，见 `prior-evidence-preservation.json`。
- 请求体、headers、签名、图片和音频字节均不写入证据；sanitization `passed=true`，forbidden tokens `0`。
- readback 与 generation snapshot 均为 run 11 当前事实；raw 阶段响应保留在 `stage-observations.json`，resolved 事实在 `readback.json`。

## 授权

用户明确授权本 run 将 S01–S07 的本地抽帧和音频发送到 `GPT-5-6-Luna-Standard`、Volc ASR，以及 COS `chanzhong-1314313902.linshimuye.com` / signed host `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`，仅用于 Luna 取图和分析。记录见 `real-run/authorized-luna08-20261117-11/authorization.md`；没有发现其他外传目的地。

## 默认启用判断

**不通过。** S02 与 S04 满足本次自动目标，S05–S07 稳定；但 S03 和 S01 都没有产生连贯范围，且本 run 没有重现任务预期的 `8.703s` / `7.703s` uncertain 观察事实。应保留人工边界兜底；Ticket 08 保持 `Execution: claimed`，不能升级为人工验收或默认启用。

## 执行记录

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-11'
$env:LUNA08_REAL_RUN_OUTPUT='real-run/authorized-luna08-20261117-11'
$env:LUNA08_ISOLATED_ROOT='I:/实拍混剪工作台-PUIKIN/.cache/worktrees/luna-08-final-5/.cache/luna08-runs/luna08-20261117-11'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='luna08-20261117-11'
$env:LUNA08_RUN_EVIDENCE_ROOT='real-run/authorized-luna08-20261117-11'
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-evidence.ts
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-sanitize-evidence.ts
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-prior-evidence.ts capture 'real-run/authorized-luna08-20261117-11/prior-evidence-after.json' authorized-luna08-20261117-04 authorized-luna08-20261117-05 authorized-luna08-20261117-06 authorized-luna08-20261117-07 authorized-luna08-20261117-08 authorized-luna08-20261117-09 authorized-luna08-20261117-10
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-prior-evidence.ts compare 'real-run/authorized-luna08-20261117-11/prior-evidence-before.json' 'real-run/authorized-luna08-20261117-11/prior-evidence-after.json' 'real-run/authorized-luna08-20261117-11/prior-evidence-preservation.json'
node --import ./scripts/typescript-extension-loader.mjs scripts/luna-08-run11-report.ts
```

## 文件

- `real-run/authorized-luna08-20261117-11/run.json`、`network-calls.json`、`stage-observations.json`、`readback.json`、`generation-snapshot.json`、`provider-usage.json`
- `real-run/authorized-luna08-20261117-11/before-after-5way.json`、`before-after-5way.csv`、`run11-diagnostics.json`
- `real-run/authorized-luna08-20261117-11/comparison.json`、`comparison.csv`、`prior-evidence-preservation.json`、`sanitization.json`
- `real-run/authorized-luna08-20261117-11/previews/`：10 个真实片段，覆盖 5 条 complete
- `real-run/authorized-luna08-20261117-11/authorization.md`
