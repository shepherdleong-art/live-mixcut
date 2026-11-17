# Luna 边界质量修复（S02/S03/S04）

日期：2026-11-17\
分支：历史 S02/S03 修复在 `spec/luna-boundary-quality-fixes`；有界不确定修复在 `spec/luna-bounded-uncertainty`\
证据：`real-run/authorized-luna08-20261117-07/stage-observations.json`；有界不确定回放使用 `real-run/authorized-luna08-20261117-08/stage-observations.json`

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

## 2026-11-17 有界端点不确定

run `luna08-20261117-08` 的两个端点并非“整段无法判断”，而是被相邻清晰状态夹住：

- S03 tail：`formal` 结束于 `8.703s`，`uncertain` 为 `8.703–8.903s`，
  `release` 始于 `8.903s`。
- S04 head：`setup` 结束于 `0.600s`，`uncertain` 为 `0.600–0.900s`，
  `formal` 始于 `0.900s`。

端点解析现在只在这些观察形成完整、有序、无异常重叠的相邻状态，且不确定区间没有覆盖整个
复核窗口、附近有密集边界证据时继续：

- 出点取不确定区间起点；最终出点只减一次强制 `1s`。
- 入点取不确定区间终点；最终入点只加一次强制 `1s`。

端点直接复用观察时间，不使用模型 `boundary.timeSec`、区间中点或另一条估计。原始响应、
`uncertaintyUs`、`resolution="bounded_uncertainty"`、warning 和 correction 均保留；
最终绑定事实也投影不确定区间与保守标记。任一相邻清晰状态缺失、区间反向或畸形、观察重叠
不一致、证据不足或不确定区间覆盖整个窗口时，仍保持 `uncertain`/`failed`，不生成范围。

使用 run 08 记录的原始端点响应和窗口、在隔离临时媒体与无 provider/ASR 网络调用的条件下，
经生产编排与最终决策回放得到：

| 样本 | 原始不确定端点 | 保守端点 | 精确最终范围 | 25 fps 渲染范围 |
| --- | --- | ---: | ---: | ---: |
| S03 | tail `8.703–8.903s` | `8.703s` | `1.000–7.703s` | `1.000–7.680s` |
| S04 | head `0.600–0.900s` | `0.900s` | `1.900–5.303s` | `1.920–5.280s` |

S01/S02/S05/S06/S07 的既有精确／渲染回归未改变；直接 `0 < 入点复核 ≤ 1s` 的冗余内缩
guard 仍会把直接复核 `0.900s` 折回视频边沿后得到 `1.000s`，只有带
`resolution="bounded_uncertainty"` 的保守合成端点绕过该折叠并正常加一秒。

方法版本：`luna-boundary-parser/3`、`formula-luna-binding-final/3`；端点提示词仍为
`luna-edge-prompt/2`。旧解析阶段缓存和旧最终决策因版本不同不能冒充本次语义。

这不是新的真实模型观测，也不是人工切点验收。S03/S04 的真实边界是否位于保守端点仍需人工
看片；S03/S04 新增人工范围仍为空。

## 2026-11-17 有界不确定后真实 run 09

授权真实 run `luna08-20261117-09` 已使用同一冻结素材验证 live 行为：

- S02 的入点复核 raw 为 `0.000s`，最终 exact 起点仍为 `1.000s`，没有重复一秒。run 07 的
  raw `0.800s` 分支未重现，继续由零网络确定性回放覆盖。
- S03 的 tail observations 仍为 `formal 5.902–8.703s → uncertain 8.703–8.803s →
  release 8.803–8.937s`，但模型返回 `decision="trim"`，且
  `boundary.uncertaintySec="8.803–8.903s"` 与 observations 的 uncertain 区间不一致。解析器
  没有合成为保守端点，直接采用 `8.803s`，最终 exact `1.000–7.803s`、render
  `1.000–7.800s`。预期 `8.703s → exact 1.000–7.703s / render 1.000–7.680s` 的保守分支
  本次没有发生。
- S04 的 head 请求在返回 observations 前收到 HTTP 502；若观察到
  `setup → uncertain → formal`，条件预期为 exact `1.900–5.303s` / render `1.920–5.280s`，
  但本次前提不成立。虽然 tail `complete @ 6.403s` 已保存，最终仍为 `needs_evidence`、
  无 exact/render。没有用 tail 或历史范围拼接结果。
- S01 出点较 run 08 移动 `+0.100s`，S05–S07 不变。S01/S02 旧人工参考 MAE 为
  `0.30925 → 0.12250 → 0.08425`，仍不是独立留出或全量精度承诺。

完整调用、成本、逐段范围和媒体校验见
`docs/verification/luna-08-real-material-validation/report.md` 与
`real-run/authorized-luna08-20261117-09/`。这不是人工切点验收，S03–S07 人工边界和
S05–S07 听看仍为空。

### S04 child retry 完成

随后在同一 isolated project/batch/data root 内只重试 S04（`run09-retry1`），复用
coarse、tail、ASR 和分类，只发出 1 次 head HTTP 200、0 次 ASR、0 次 502。live head
观察到 `setup 0.000–1.000s → formal 1.000–3.000s`，没有 uncertain 段；decision 直接
`trim @ 1.000s`，经冗余内缩 guard 后 final exact `1.000–5.403s`、render
`1.000–5.400s`。有界 `1.900–5.303s` 分支因此不适用。合并 run 09 为 7/7 complete；
报告与 HTML 使用 `real-run/authorized-luna08-20261117-09/run09-retry1/combined/`。
