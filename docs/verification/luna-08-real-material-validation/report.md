# Luna 08 · S02/S03 修复后真实重跑

日期：2026-11-17\
分支：`spec/luna-08-rerun`\
基于：`b5c05e3`\
修复前：`luna08-20261117-07`\
修复后：`luna08-20261117-08`\
证据：`real-run/authorized-luna08-20261117-08/`

## 结论

**S02 的最终入点已回到 `1.000s`，但这次真实调用没有再次出现 `0.800s` 原始端点。** 真实重跑的入点复核原始值为 `0.000s`、warning 为 `无`、最终精确起点为 `1.000s`；修复前是原始 `0.800s` → 最终 `1.800s`。用 run 07 的真实 S02 事实做无网络、确定性当前决策回放，原始 `0.800s` 保持不变，最终为 `1.000s` 且生成“强制一秒已覆盖该细化”的 warning。因此**重复内缩缺陷在确定性回放中确认已修复；本次线上模型未重新命中 0.8s 分支**。

**S03 的端点失败路径正确 fail closed。** 重跑粗定位为可用的 `2.252–8.937`（`confident`），入点复核完成于 `0.000`，出点复核仍为 `uncertain`，不确定区间 `8.703–8.903`。两端复核都已发出，但出点没有确定值，最终没有制造范围：`needs_evidence`，唯一 pending 原因是“出点复核未完成”。由于这次粗定位已经是 `confident`，live run 没有重演 run 07 的 `uncertain` 粗定位；临时候选触发复核仍只有受控回归证据。

**稳定性与回归。** S01 出点由 `6.703s` 变为 `6.700s`（-0.003s），S05/S06/S07 精确范围逐项不变；S02 入点修正且出点改为 `6.450s`。**S04 从自动完成退化为 `needs_evidence`**：新入点复核在 `0.600–0.900s` uncertain，完整结果从 `2.200–4.903s` 消失。自动完成数由 6/7 降至 5/7。

**仍不能宣称验收通过。** 没有人对 S03/S04–S07 的有效边界签认，也没有人耳听看 S05–S07；新增人工标签仍为 **0**。S02–S07 不能写成“人工通过”。本票继续保持 `Execution: claimed`。

## 请求验收结果

| 项目 | 结论 | 证据 |
| --- | --- | --- |
| S02 最终起点 | **PASS**：`1.000s` | run 08 readback |
| S02 raw=0.800s → final=1.000s | **PASS（确定性回放）**，raw 保留、warning 存在 | `fix-acceptance-replay.json` |
| S02 live 是否重现 raw=0.800s | **未重现**；live raw=`0.000s` | run 08 stage facts |
| S03 两端复核 | **PASS**：head/tail 各 1 次调用 | stage timing |
| S03 复核不确定时 fail closed | **PASS**：tail=`uncertain`，无 exact/render | readback |
| S03 live 是否经过 uncertain 粗定位 | **未重现**；本次 coarse=`confident` | stage facts |
| S01/S05/S06/S07 稳定性 | S05–S07 不变；S01 出点仅 -0.003s | before/after table |
| 回归 | **S04 新失败** | status/ranges |

## 调用、成本与耗时

| 指标 | luna08-20261117-07 | luna08-20261117-08 | 变化 |
| --- | ---: | ---: | ---: |
| Luna HTTP POST / logical | 17 / 17 | 19 / 19 | +2 |
| Luna coarse/head/tail | 4/3/3 | 4/4/4 | +0/+1/+1 |
| 模型重试 | 0 | 0 | 0 |
| ASR HTTP POST | 7 | 7 | 0 |
| ASR 重试 | 0 | 0 | 0 |
| 模型累计 HTTP 时间 | 284267 ms | 345314 ms | +61047 ms |
| 整次 run 时间 | 142383 ms | 153091 ms | +10708 ms |
| 记录成本 | 340000 micros | 380000 micros | +40000 |
| 输入 / 输出 token | 389192 / 11908 | 446386 / 13899 | +57194 / +1991 |
| COS requests | 648 | 555 | -93 |
| 新 previews | 12 | 10 | -2 |

身份：provider `gpt / GPT-5-6-Luna-Standard / company`；19 个响应模型均为 `GPT-5-6-Luna-Standard`。ASR 状态计数：`{"transcribed":5,"no_speech":2}`。成本数字是 usage ledger 的 micros 原值，账本未编码币种。

阶段耗时：

| 阶段 | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| vision | 7 | 7 | 0 | 187702 | 34105 |
| prepare | 4 | 4 | 0 | 81509 | 26224 |
| coarse | 4 | 4 | 0 | 87013 | 22763 |
| head | 4 | 4 | 0 | 97240 | 25509 |
| tail | 4 | 4 | 0 | 104209 | 28197 |

## 逐条 before / after

| 样本 | 07 状态 | 07 粗定位 s | 07 head / tail | 07 精确 s | 08 状态 | 08 粗定位 s | 08 head / tail | 08 精确 s | 07→08 入/出差 s |
| --- | --- | ---: | --- | ---: | --- | ---: | --- | ---: | ---: |
| S01 | 自动完成 | 0.000–7.750 | complete @ 0.000s / complete @ 7.703s | 1.000–6.703 | 自动完成 | 0.000–9.020 | complete @ 0.000s / complete @ 7.700s | 1.000–6.700 | +0.000 / -0.003 |
| S02 | 自动完成 | 0.000–8.620 | complete @ 0.800s / complete @ 7.500s | 1.800–6.500 | 自动完成 | 0.000–8.000 | complete @ 0.000s / complete @ 7.450s | 1.000–6.450 | -0.800 / -0.050 |
| S03 | 证据不足 | 未生成 | 未调用（无候选） / 未调用（无候选） | 未生成 | 证据不足 | 2.252–8.937 | complete @ 0.000s / uncertain @ —s | 未生成 | — |
| S04 | 自动完成 | 0.000–6.803 | complete @ 1.200s / complete @ 5.903s | 2.200–4.903 | 证据不足 | 0.000–6.803 | uncertain @ —s / complete @ 6.303s | 未生成 | — |
| S05 | 自动完成 | 未生成 | 未调用 / 未调用 | 2.510–6.310 | 自动完成 | 未生成 | 未调用 / 未调用 | 2.510–6.310 | +0.000 / +0.000 |
| S06 | 自动完成 | 未生成 | 未调用 / 未调用 | 2.080–5.120 | 自动完成 | 未生成 | 未调用 / 未调用 | 2.080–5.120 | +0.000 / +0.000 |
| S07 | 自动完成 | 未生成 | 未调用 / 未调用 | 1.640–5.400 | 自动完成 | 未生成 | 未调用 / 未调用 | 1.640–5.400 | +0.000 / +0.000 |

S03 的粗定位保留 `2.252–8.937` 仅用于定位端点；它没有被当成最终范围。端点 uncertain 的不确定区间为 `8.703–8.903s`。S04 没有生成任何最终范围，也没有用旧 `2.200–4.903s` 回填。

## S02 头部重复内缩

| 证据路径 | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| run 07 实跑 | 0.800s | 无 | 1.800–6.500s | 1.800–6.480s |
| run 08 实跑 | 0.000s | 无 | 1.000–6.450s | 1.000–6.440s |
| run 07 事实 → 当前决策回放 | 0.800s | 入点复核仅向内细化 0.800s，未超过强制 1 秒内缩；按原片边沿计算，避免重复裁切（原始复核值保留） | 1.000–6.500s | 1.000–6.480s |

确定性回放的四项检查：raw 仍为 800ms=true，final start=1000ms=true，最终事实保留 raw=true，guard warning=true。该回放 **0 次网络调用**，只读取 run 07 的持久化事实，不使用人工范围。

## S03 失败事实

- run 07：coarse `uncertain` 且没有候选范围；没有 head/tail 调用。
- run 08：coarse `confident`，范围 `2.252–8.937`；head `complete`，端点 `0.000`；tail `uncertain`，端点 `—`，消息“模型明确表示端点无法确定，未生成默认范围”。
- 最终：status `needs_evidence`，final/render 均为 null，pending “出点复核未完成”。没有伪造范围。

## 人工参考与缺口

| 样本 | 人工 s | 07 精确 MAE | 08 精确 MAE | 08 入/出误差 s | 08 头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| S01 | 1.00–7.04s | 0.1685 | 0.1700 | 0.000 / -0.340 | 0.000 / 0.340 |
| S02 | 1.00–6.60s | 0.4500 | 0.0750 | 0.000 / -0.150 | 0.000 / 0.150 |

S01/S02 精确端点平均 MAE：run 07 `0.30925` → run 08 `0.12250`；历史固定内缩为 `0.0725`。仍是两条旧人工范围、非独立留出，不能宣称普遍精度。

- S01：08 入点误差 0、出点 -0.340s，尾部误裁 0.340s。
- S02：08 入点误差 0、出点 -0.150s；run 07 的入点为 +0.800s。头部误差消失，但尾部误差由 -0.100s 增至 -0.150s。
- S03/S04–S07：没有人工边界真值；不能判定自动结果“通过”。
- S05–S07：ASR 与范围是机器事实，尚未人耳听看。S06 新转写少一个“，”标点，范围未变。
- 新增人工标签：**0**。N01–N10 仍缺。

## 媒体、哈希与隔离

- 新 previews 10 个，仅覆盖 5 条 complete；S03/S04 因没有最终范围而没有片段，未用历史范围代替。
- 全部存在：true；SHA-256 匹配：true；当前完整解码：true；视频流时长在一帧内：true；首帧坐标 SSIM ≥0.95：true。
- 10 个 preview 的首帧 SSIM 范围：0.997655–0.999470。
- 七条原片运行前/后/当前哈希、size、mtime 一致：true。
- 生产 DB 主库运行前后 SHA-256：`01bdf10d7886a15f1246a15dcd0dd0f68d7ab5b363c0904dc1629d0f012062a1`；运行期间未变：true；当前仍与运行结束一致：true。WAL 0 字节，SHM 哈希相同、mtime 变化。
- 新 run 使用隔离目录 `.cache/luna08-runs/luna08-20261117-08`；run 07 及 04–06/blocked 证据未覆盖。
- 请求体已从 stage observations/cache 中剥离，只留 prompt hash、图片 hash、budget 和响应 metadata；见 `sanitization.json`。网络日志不含 headers、query、签名、请求体、图片或音频。

## 授权

本次运行得到明确授权：S01–S07 抽帧可发往 `chanzhong-1314313902.linshimuye.com` / `chanzhong-1314313902.cos.ap-guangzhou.myqcloud.com`，仅用于 `GPT-5-6-Luna-Standard` 获取图片；Luna 与 Volc ASR 沿用先前授权。记录见 `authorization.md`。没有发现其他未授权目的地。

## 默认启用判断

**不通过。** S02 的重复内缩缺陷已被当前决策回放确认修复，S03 在端点不确定时正确失败；但本次 live 运行：

1. 没有重新命中 S02 的 0.800s raw 分支，也没有重新命中 S03 的 uncertain coarse 分支；
2. S04 退化为无自动范围，完成率从 6/7 降到 5/7；
3. S03/S04–S07 缺少人工边界签认，S05–S07 缺少人工听看；
4. S01/S02 相对人工参考仍有 0.340s / 0.150s 尾部误裁。

因此不能把本运行写成“真实切点验收通过”，仍应保留人工设置兜底。

## 执行记录

```powershell
$env:LUNA08_RUN_ID='luna08-20261117-08'
$env:LUNA08_REAL_RUN_OUTPUT='real-run/authorized-luna08-20261117-08'
$env:LUNA08_ISOLATED_ROOT='I:\实拍混剪工作台-PUIKIN\.cache\luna08-runs\luna08-20261117-08'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='luna08-20261117-08'
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-fix-acceptance-replay.ts
node scripts/luna-08-rerun-report.ts
```

当前集成分支 `spec/luna-material-boundaries` 的 tip 为 `b5c05e3`；执行
`git merge --no-ff spec/luna-material-boundaries` 返回 `Already up to date.`，
因为该 tip 已是本验证分支的祖先。没有伪造空合并提交。

## 文件

- `real-run/authorized-luna08-20261117-08/run.json`、`network-calls.json`、`stage-observations.json`、`readback.json`、`generation-snapshot.json`、`provider-usage.json`
- `real-run/authorized-luna08-20261117-08/comparison.json`、`comparison.csv`、`comparison-summary.json`
- `real-run/authorized-luna08-20261117-08/before-after.json`、`before-after.csv`、`fix-acceptance-replay.json`
- `real-run/authorized-luna08-20261117-08/previews/`：10 个真实片段，S03/S04 明示失败。
- `real-run/authorized-luna08-20261117-08/authorization.md`、`sanitization.json`、`html-smoke.json`、`html-smoke.png`
