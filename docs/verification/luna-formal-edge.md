# Luna formal-state edge fallback

日期：2026-11-17

## 诊断

Run 11 的实时响应中，模型对“正式状态在哪里”给出的观察段是清楚的，但单点 `boundary.timeSec` 和 `uncertaintySec` 并不稳定：

- S01 tail：observations 为 `formal 6.000–7.700s → release 7.700–9.020s`，没有 uncertain 段；模型仍给出不确定数值。
- S03 tail：observations 为 `formal 5.902–8.803s → uncertain 8.803–8.937s`，没有 release 段。
- S03 head：observations 为 `setup 0.000–0.700s → uncertain 0.700–1.500s → formal 1.500–3.000s`。

此前只接受“uncertain 段 + 两侧清楚状态”的一种形状，因此把“formal→release”和“formal→uncertain（到片尾）”误判为无范围。

## 修复

- 对 `decision=uncertain` 的端点，在有完整、有序观察且密集证据支持时，使用明确的 formal 状态边缘：
  - 入点取最早 formal 段起点；若前面有 uncertain，必须还能看到更早的 setup。
  - 出点取最晚 formal 段终点；后面允许是 release 或 uncertain。
- 报告 uncertainty 必须完整落在单个复核窗口内，但不再要求与观察段逐微秒相等；观察区间作为 `observedUncertaintyUs` 单独保留。
- formal 边缘与相邻状态不得超过 0.10 秒抽帧容差；边缘 `±0.10s` 内必须有非 `contextOnly` 密集证据。
- 无 formal 段、缺 setup、窗口跨越、覆盖整窗、观察重叠或证据不足继续 fail closed。
- 直接 `trim`/`keep_edge` 落入不确定段仍不进入自动合成。
- 版本升级：`luna-boundary-parser/6`、`formula-luna-binding-final/6`；端点 prompt 保持 `/3`。

## Run 11 实时观察的确定性重放

| sample | observed formal edge | exact | render |
| --- | ---: | ---: | ---: |
| S01 | tail 7.700s | 1.000–6.700s | 1.000–6.680s |
| S02 | tail 7.403s (bounded) | 1.000–6.403s | 1.000–6.400s |
| S03 | head 1.500s / tail 8.803s | 2.500–7.803s | 2.520–7.800s |
| S04 | tail 5.802s (bounded) | 1.000–4.802s | 1.000–4.800s |
| S05 | ASR | 2.510–6.310s | 2.520–6.280s |
| S06 | ASR | 2.080–5.120s | 2.080–5.120s |
| S07 | ASR | 1.640–5.400s | 1.640–5.400s |

## 验证

聚焦矩阵 `11/11` 通过，`npm run typecheck` 和定向 ESLint 通过。生产构建在隔离 worktree 受打包依赖目录缺失影响，未作为本次逻辑验证的通过项。

以上是 run 11 真实模型阶段事实的确定性后处理重放，不是新 provider/ASR 调用，也不是人工切点验收。
