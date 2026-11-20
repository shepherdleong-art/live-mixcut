# Luna 最终正确性修复

日期：2026-11-17\
基线：`29e2cfd`（integration tip）\
范围：有效片段最终决策、解析、阶段缓存、资料回读与生成冻结

## 版本

- 事实结构：`luna-boundary-facts/1`（不变）
- 端点提示词：`luna-edge-prompt/3`
- 端点解析：`luna-boundary-parser/4`
- 最终绑定决策：`formula-luna-binding-final/4`
- 单一当前版本判定：`lib/media-core/luna-boundary/final-method.ts`

`/1`、`/2`、`/3` 的 Luna 最终事实保留原始 JSON 和阶段证据，但材料视图、分析回读和新生成
不再把它们当作当前完整语义。合法人工有效片段不依赖 Luna 版本，继续满足生成要求；历史
冻结快照的存储内容不改写。

## 修复与测试映射

| 审查问题 | 行为 | 回归证据 |
| --- | --- | --- |
| 混合口令空视觉基点 | 只有停拍口令且入点复核为 pending／failed／uncertain 时返回 `needs_evidence`、入点 pending edge，不抛错 | `live-mixcut-effective-boundary-decision.test.ts` 的 end-only loop |
| 旧最终方法被当成当前 | `/1`–`/3` 不能成为材料可用范围、生成 gap 或完整冻结；人工范围仍可用 | `live-mixcut-boundary-facts-contract.test.ts`、`live-mixcut-luna-material-orchestration.test.ts`、`live-mixcut-generation-boundary-snapshot-v2.test.ts` |
| 不相交窗口被包络成一个大窗口 | 不确定区间必须完整位于单个复核窗口；跨窗口间隔继续 uncertain | `live-mixcut-luna-boundary-contract.test.ts` 的 disjoint accepted／gap-spanning rejected |
| 只凭一个密集帧放行 | 不确定区间两端都必须有不大于 0.1 秒的密集非 `contextOnly` 帧 | 同文件 missing start／missing end／全部远离 tests |
| 清晰标签与 observations 冲突 | run 09 S03 `trim @ 8.803s` 改为 uncertain／无端点；完整编排保持 `needs_evidence` | `live-mixcut-luna-bounded-uncertainty.test.ts` 的 run 09 raw replay |
| 一致 uncertain 仍可保守合成 | 明确 uncertain 且状态、窗口、证据一致时 S03→`8.703s`、S04→`0.900s` | `live-mixcut-luna-boundary-contract.test.ts`、`live-mixcut-luna-bounded-uncertainty.test.ts` |
| 不确定端点缓存引用悬空 | 结构完整的 uncertain 端点和 raw response 写阶段缓存，后续重试复用；引用与落库 key 一致 | `live-mixcut-luna-material-orchestration.test.ts` 的 uncertain endpoint cache case |
| 既有范围／分支 | S01 范围保留；S02 冗余入点 guard；S05–S07 与工作流 fail-closed 不变 | `live-mixcut-effective-boundary-decision.test.ts`、`live-mixcut-luna-workflow-regression.test.ts` |

## run 09 S03 回放

历史 raw fact 的关键状态：

```text
decision: trim
boundary.timeSec: 8.803
boundary.uncertaintySec: 8.803–8.903
observations:
  formal    5.902–8.703
  uncertain 8.703–8.803
  release   8.803–8.937
```

修复后的阶段事实为 `status="uncertain"`、`endpointUs=null`，原始 `trim` 响应仍保存在
`response.raw`。最终事实为 `needs_evidence`，`finalRangeUs` 与 `renderRangeUs` 均为
`null`；回归明确断言不再出现旧的 `1.000–7.803s`。

同一形状但原始响应明确为 `decision="uncertain"`、不确定区间为 `8.703–8.903s` 时，
观察 `formal → uncertain → release`、单窗口和两端密集证据成立，端点保守取 `8.703s`，
最终精确 `1.000–7.703s`、渲染 `1.000–7.680s`。

## 最终 live run 10

2026-11-17 的授权 run `luna08-20261117-10` 在独立 worktree 和隔离 DB 中执行了
S01–S07。实际方法为 `luna-edge-prompt/3`、`luna-boundary-parser/4`、
`formula-luna-binding-final/4`。19 次 Luna HTTP 全部 HTTP 200，7 次 ASR 全部 HTTP 200，
没有 502 或重试；模型响应均为 `GPT-5-6-Luna-Standard`。

live 结果暴露了本轮最终验收仍未覆盖的差异：

- S02 raw head `0.000s`、最终起点 `1.000s`，exact `1.000–6.403s`、render
  `1.000–6.400s`，没有 double trim。
- S04 完成。head 直接 `keep_edge @ 0.000s`，tail 有界不确定 `6.303–6.403s` 保守取
  `6.303s`，最终 exact `1.000–5.303s`、render `1.000–5.280s`。
- S03 的 tail 明确返回 `decision="uncertain"`、报告 uncertainty `8.703–8.903s`，
  但 observations 的 uncertain 段为 `8.703–8.803s`。解析器 /4 要求报告区间与观察段
  完全相等，因此没有合成 `8.703s`；最终 `needs_evidence`、exact/render 为空。
- S01 的 tail 也返回 `decision="uncertain"`，报告区间 `7.700–7.900s`，观察 uncertain
  段 `7.703–7.903s`，仅差 `0.003s`；同样因精确等号条件变为 `needs_evidence`，较 run 09
  的 `1.000–6.800s` 发生 no-range 回退。
- S05–S07 的 exact/render 保持稳定。

因此，本文件此前描述的“一致 uncertain 可保守合成”只在报告区间与观察 uncertain 段
精确相等时成立；真实模型经常给出一个 0.1 秒量化区间，和帧观察时间存在数毫秒到 0.1 秒的
差异，当前 `/4` 会安全 fail closed，但因此无法满足“必须产生连贯最终范围”的验收。
Ticket 08 仍保持 `Execution: claimed`，不能把本轮描述为切点验收通过。完整调用、成本、
媒体和哈希证据见 `luna-08-real-material-validation/report.md` 和 run 10 目录。

## 验证

已执行：

```text
node scripts/live-mixcut-port/run-tests.mjs \
  scripts/live-mixcut-boundary-facts-contract.test.ts \
  scripts/live-mixcut-effective-boundary-decision.test.ts \
  scripts/live-mixcut-generation-boundary-snapshot-v2.test.ts \
  scripts/live-mixcut-luna-boundary-contract.test.ts \
  scripts/live-mixcut-luna-boundary-quality-fixes.test.ts \
  scripts/live-mixcut-luna-boundary-service.test.ts \
  scripts/live-mixcut-luna-boundary-sampling.test.ts \
  scripts/live-mixcut-luna-boundary-video-end-routes.test.ts \
  scripts/live-mixcut-luna-bounded-uncertainty.test.ts \
  scripts/live-mixcut-luna-material-orchestration.test.ts \
  scripts/live-mixcut-material-readback.test.ts \
  scripts/live-mixcut-material-view.test.ts \
  scripts/live-mixcut-generation-material-snapshot.test.ts \
  scripts/live-mixcut-luna-workflow-regression.test.ts
```

结果：`14/14` 通过。

```text
npm run typecheck
```

结果：通过。

```text
npx eslint <changed source and focused test files>
npm run build
```

结果：定向 ESLint `0 errors, 0 warnings`；生产构建通过，仅保留仓库既有的 2 条 Turbopack
NFT tracing 警告。构建所需的依赖与打包运行时通过临时 junction 使用已安装资源，构建后已移除，
没有写入或改写素材原片。

## 剩余限制

run 10 已完成授权真实 provider 重跑，并明确记录 S01/S03 的 no-range 回退；文件保留它，
不把精确等号条件的 fail closed 写成验收通过。人工边界签认和 S05–S07 人工听看缺口保持不变。
