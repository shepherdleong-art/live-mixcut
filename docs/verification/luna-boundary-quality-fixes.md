# Luna S02/S03 边界质量修复

日期：2026-11-17\
分支：`spec/luna-boundary-quality-fixes`\
证据：`docs/verification/luna-08-real-material-validation/real-run/authorized-luna08-20261117-07/stage-observations.json`

## 诊断

S02 的粗定位为 `0–8.620s`，入点复核在 `0.800s` 返回 `trim`。确定性规则又在复核端点上加一秒，得到 `1.800s`；保存的人工入点是 `1.000s`，因此多裁了 `0.800s`。这里的小方向反转只让复核向内移动了不足一秒，强制内缩本来已经完全覆盖该不确定性。

S03 的粗定位返回 `range.status="uncertain"`，但范围 `2.252–8.936667s`、`cameraSegments`、`inBoundary`、`outBoundary` 和证据帧都结构合法。旧解析把 `rangeUs` 置空，编排因此没有发出任何端点复核请求，最终只留下 `needs_evidence`。

## 修复

- 在确定性最终决策里增加通用、与模型无关的 redundant-head-trim guard：`0 < 入点复核端点 <= 1s` 时，先把基准折回视频边沿，再应用唯一一次一秒内缩。原始 `startReview.endpointUs` 不改写；最终 warnings 与入点理由说明“强制一秒已覆盖该细化”。清晰长准备段不触发，例如 `1.200s` 仍按复核基准得到 `2.200s`。
- `range.status="uncertain"` 且范围结构合法时，解析器保留 `rangeUs` 作为临时候选，同时保留 `rangeStatus="uncertain"`、原始响应和警告；`no_usable`、非法时间或缺证据仍不产生候选。
- 编排只在存在候选范围时执行缺失的端点复核；临时候选不能直接组成最终有效片段。两端复核完整后才可能完成，复核不确定、失败或缺失时继续 fail closed。
- 临时候选可写入并读回内容级阶段缓存；同内容重试可以跳过粗定位和已完成端点。
- 端点提示词增加通用判据：构图和主体已清楚建立后，普通方向／速度变化本身不证明准备或测试拍摄，须有等待、构图不完整、遮挡、反复调平或明确预卷等正面证据。
- 版本升级：`luna-edge-prompt/1 → /2`、`luna-boundary-parser/1 → /2`、`formula-luna-binding-final/1 → /2`。端点提示词与解析版本进入阶段缓存 key；最终决策显式核对最终方法版本。

## 受控范围结果

| 场景 | 修复前 | 修复后 | 说明 |
| --- | --- | --- | --- |
| S02 形状 | 精确 `1.800–6.500s` | 精确 `1.000–6.500s`，渲染 `1.000–6.480s` | 原始入点复核仍为 `0.800s`；新增纠正 warning |
| S03 形状 | 无候选、无端点调用 | 两端复核后完成，受控结果 `1.000–7.800s` | 粗定位保持 `pending` / `rangeStatus=uncertain` |
| S04 形状 | 入点复核 `1.200s`，最终入点 `2.200s` | 不变 | 清晰准备段仍由复核决定 |
| S01 形状 | `1.000–6.800s` | 不变 | 既有回归 |
| S05/S06/S07 | ASR 范围不变 | 不变 | 既有精确/渲染回归 |

S03 的 `1.000–7.800s` 是受控端点事实下的工程回归结果，不是新的真实模型观测。本次分支没有发出真实 provider/ASR 请求；S03 的真实端点范围和 S02 的真实重跑仍需后续授权运行确认。

## 自动化

主要新增/更新：

- `scripts/live-mixcut-luna-boundary-quality-fixes.test.ts`：S03 临时候选触发两端复核、失败时 fail closed、缺范围不调用复核。
- `scripts/live-mixcut-effective-boundary-decision.test.ts`：S02 形状 `0.800s → 1.000s`，原始端点保留；S04 形状 `1.200s → 2.200s`；S01/S05/S06/S07 既有范围。
- `scripts/live-mixcut-luna-boundary-contract.test.ts`：`uncertain` 临时候选、`no_usable` fail closed、提示词规则、方法版本。
- `scripts/live-mixcut-luna-material-orchestration.test.ts`：临时候选持久化/复用、旧最终决策版本失效、运行成功而非阶段失败。
- `scripts/live-mixcut-luna-boundary-service.test.ts`：真实服务命中临时候选缓存时零 provider 调用。
- `scripts/live-mixcut-luna-workflow-regression.test.ts`：完整分析、保存、回读、生成消费和无效范围 fail closed。

合并当前 `spec/luna-material-boundaries` tip `0db0b3b` 后复验：

- `git merge --no-ff spec/luna-material-boundaries`：`Already up to date.`
- 15 个聚焦 Luna/边界测试：`15/15 通过`，其中完整工作流回归约 40 秒。
- `npm run typecheck`：通过。
- 15 个改动实现/测试文件的定向 ESLint：通过。
- `npm run build`：生产编译、静态页面生成和 standalone 资源同步通过；仅有仓库既存的两条 Turbopack NFT tracing 警告。

## 残余风险

- 一秒阈值是当前规则常数；未来若调整强制内缩，guard 和测试必须同步修改。
- 临时候选只代表“可以用于定位复核”，不代表模型粗定位已可信。最终结果必须保留该警告，不能把它当成独立验收结论。
- 真实 S03 仍未由新端点复核产生范围；受控测试不能替代真实切点人工复核。

## 2026-11-17 授权真实重跑

修复后独立 run `luna08-20261117-08` 已用同一冻结源片执行真实 Luna/Volc ASR：

- S02 live 的 raw head 为 `0.000s`、无 warning、final exact 为 `1.000–6.450s`，没有重演 run 07 的 `0.800s`。用 run 07 的真实持久化事实执行 0 网络调用的当前决策回放，raw `0.800s` 保持、final exact `1.000–6.500s`、redundant-trim warning 出现；重复内缩 guard 由实际 raw 事实确认修复。
- S03 live 的 coarse 为 `confident 2.252–8.936667s`，head/tail 均已调用；head `complete @ 0.000s`，tail `uncertain 8.703–8.903s`，最终 `needs_evidence` 且无 exact/render。端点不确定时 fail closed 已确认；本次没有重现 run 07 的 `uncertain` coarse，临时候选触发复核仍需以受控测试为证据。
- S04 live 出现回归：head review `uncertain 0.600–0.900s`，未生成最终范围。自动完成从 6/7 降至 5/7。
- 人工缺口未补齐，不能把本 run 写成切点验收通过。完整 before/after、调用、成本和媒体证据见 `docs/verification/luna-08-real-material-validation/report.md` 及 `real-run/authorized-luna08-20261117-08/`。
