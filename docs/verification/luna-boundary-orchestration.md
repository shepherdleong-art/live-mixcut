# Luna 两阶段边界：显式分析编排、缓存与并发

日期：2026-11-16\
Ticket：`.scratch/luna-material-boundaries/issues/04-analysis-orchestration-and-cache.md`

## 接入点

`organizeFormulaMaterialNotes()` 是唯一业务编排入口。公开的「分析素材」POST 总会传入
`lunaBoundary` 模式，并在这同一次运行中完成：

1. 复用或补齐稀疏画面观察、口播身份与用途；
2. 复用或执行原声检查，先做完整现场口令判断；
3. 人工范围存在时直接完成人工决策；
4. 确认口播时只走 ASR 清洗取段，不调用 Luna；
5. 非口播两端都有完整口令时不调用 Luna；
6. 否则复用或执行全片粗定位，再只执行未被口令确定的端点；
7. 调用 ticket 03 的确定性决策入口，分别保存精确、渲染和来源事实。

没有新增第二个用户按钮或第二条公开请求路径。

## 持久化

迁移 `v19` 追加两张表：

- `live_mixcut_formula_luna_stage_cache`：按项目任务、内容、阶段和完整
  `LunaStageCacheIdentity.cacheKey` 保存粗定位、入点复核、出点复核的完整结构化事实与
  原始模型响应。失败、超时、取消和结果未知不写入。
- `live_mixcut_formula_luna_binding_decisions`：按资料集合和绑定追加最终
  `luna-boundary-facts/1`。计划台词、口播身份来源、人工范围修订和 ASR 证据属于绑定输入，
  因此不能放进唯一键为 `(projectId, contentFingerprint)` 的旧分析行后由多个别名共享。

资料回读把当前绑定的最新事实投影到既有 `analysis.boundary.automaticFacts` 形状。旧分析行
仍保存内容观察，但不再在每次读取时被旧首尾一秒规则重写。

阶段 key 覆盖：

- 项目任务范围、内容身份、真实视频流起点／终点／时长／帧率／VFR／帧数；
- 文件身份、实际提供方 ID／模型／执行范围；
- 粗定位、端点、提示词、采样、运动估计、解析方法版本；
- 抽帧时间与图片哈希、候选端点、复核窗口；
- 素材文件名／编号的提示词输入哈希；
- ASR 原文／词级时间、ASR 行身份、服务和清洗方法身份。

阶段缓存只保留同一内容／阶段最近的 24 个身份，避免提示词变化无限增长；当前命中的行不会被
清理。临时 JPEG 和运动估计文件只存在于本次分析的受控目录，结束时递归删除。

## 并发、取消与提交

- 画面、口播、粗定位、两个端点仍共用一次运行内的动态工作闸门；429 会降低闸门并退避。
- ticket 02 服务把上游异常包成失败事实。编排层识别其中的 429 文案后重新抛出，使其进入
  原有 `callWithRateLimit()`；最终耗尽重试才作为可重试阶段失败显示。
- 每个 Luna 阶段使用独立超时信号；共享取消信号中止排队、抽帧、模型等待和退避等待。
- 每次阶段缓存写入都在 immediate transaction 中重新检查运行租约与源输入。
- 最终绑定事实提交时再次核对内容指纹、当前输入指纹、人工范围修订和有效口播身份。
- 上游忽略取消并迟到返回时，信号检查发生在缓存和最终提交之前。

## 自动化证据

新增 `scripts/live-mixcut-luna-material-orchestration.test.ts`，使用真实隔离 SQLite 和
真实媒体登记，强制控制 Luna 阶段与 ASR 返回，覆盖：

- 一次「分析素材」完成粗定位、两端复核、最终范围与阶段进度；
- 相同输入再次运行零新增阶段调用；
- 仅缺失出点复核时，重试只调用该端点；
- 实际提供方模型改变时使阶段失效；
- 同内容两个绑定保存不同计划台词，不最后写入者覆盖；
- 阶段失败与归类失败互不清空；
- 3 条素材并发时共享 4 上路；其中一次 429 降速重试后全部完成；
- 取消时另一条成功保留，迟到并忽略取消的响应不写阶段缓存或最终事实；
- 分析中新增人工范围或改正口播身份，旧结果不提交；
- 只读资料视图不调用阶段、不推进集合版本；
- 生成 gap 读取绑定级完成事实；
- 分析回读与生成 gap 不再把 `boundary.policy` 当作新事实版本标记；排时间链路的
  `policy` 分支仍按 ticket 06 的 `/2` 快照与 `renderRangeUs` 工作处理。

`scripts/live-mixcut-luna-boundary-service.test.ts` 另外验证：

- 阶段缓存命中发生在 provider completion 之前，命中时 provider 调用为零；
- 提示词文件名／编号哈希变化会改变阶段身份；
- ASR 服务、清洗方法和文本证据变化会改变阶段身份。

## 2026-11-17 边界质量修订

真实运行 S02/S03 的受控复核暴露了两个边界质量问题：

- S02 粗定位为 `0–8.620s`，入点复核把正式起点细化到 `0.800s`；旧流程再叠加强制一秒，得到 `1.800s`。现在若入点复核晚于零但不超过强制一秒，确定性决策先把该细化折回视频边沿，再只减一次一秒，得到 `1.000s`。原始复核 `0.800s` 保留，最终事实和端点理由记录纠正；`1.200s` 等清晰准备段仍按复核值加一秒。
- S03 粗定位为 `uncertain`，但 `2.252–8.936667s`、两端不确定区间和证据帧均合法。旧解析把范围置空，编排因此不调用端点复核。现在该范围只作为临时候选去定位入点/出点和两端密集复核；最终仍只能由复核端点组成。复核不确定或失败时不采用粗范围，继续 `needs_evidence`。

临时候选按内容身份写入阶段缓存，重试可复用；粗定位 `rangeStatus`、原始响应和警告保留。端点提示词升级为 `luna-edge-prompt/2`，解析升级为 `luna-boundary-parser/2`，最终绑定决策升级为 `formula-luna-binding-final/2`。阶段缓存 key 因提示词／解析版本变化而失效，最终决策也会显式拒绝旧 `cacheIdentity.method`，不会静默沿用旧结果。

## 2026-11-17 有界端点不确定

run `luna08-20261117-08` 的 S03 tail 与 S04 head 都返回了 `uncertain`，但观察分别形成
`formal → uncertain → release` 和 `setup → uncertain → formal`。解析器现在只在这两组
相邻清晰状态、观察顺序、密集证据和复核窗口全部一致时，把端点保守合成为
S03 `8.703s`（出点区间起点）和 S04 `0.900s`（入点区间终点）；不使用
`boundary.timeSec` 或中点。原始响应、`uncertaintyUs` 和
`resolution="bounded_uncertainty"` 进入阶段事实，最终绑定事实同时保留不确定区间与
保守 warning；端点理由区分直接复核和保守合成。

最终决策仍只应用一次强制一秒：S03 精确 `1.000–7.703s`、渲染 `1.000–7.680s`；
S04 精确 `1.900–5.303s`、渲染 `1.920–5.280s`。通用冗余入点细化 guard 继续保留，
只对直接 `0 < head ≤ 1s` 复核生效，不折叠有界不确定合成端点。解析与最终方法分别升级为
`luna-boundary-parser/3`、`formula-luna-binding-final/3`。

后续授权 run `luna08-20261117-09` 表明 live 模型仍可能改变端点标签：S03 本次返回
`decision="trim"`，其 `boundary.uncertaintySec`（`8.803–8.903s`）也与 observations 的
`uncertain` 段（`8.703–8.803s`）不一致，因此有界合成正确未触发；S04 的 head 在产生
observations 前收到 HTTP 502，最终继续 fail closed。该 live 结果不改变本轮实现语义，
详见 `luna-boundary-quality-fixes.md` 和 run 09 证据。

同项目 S04-only child retry `run09-retry1` 随后复用 coarse/tail/ASR，只调用 head 一次
HTTP 200；live 观察到 `setup → formal` 且无 uncertain 段，最终按直接 `1.000s` trim
得到 `1.000–5.403s`。合并后的 run 09 达到 7/7，但该结果仍是机器事实，不是人工边界验收。

## 2026-11-17 最终正确性修复

本修订把最终方法提升为 `formula-luna-binding-final/4`，端点提示词与解析分别为
`luna-edge-prompt/3`、`luna-boundary-parser/4`。资料回读、生成冻结和重新分析共用
`final-method.ts` 的单一当前版本谓词；旧 `/1`–`/3` 事实仍可展开审计，但状态为
`incomplete`／`needs_evidence`，没有可用渲染范围，也不能满足生成 gap。

端点不确定合成现在要求整个区间落在同一个复核窗口内，并在两个端点附近都有密集非
`contextOnly` 帧。明确不确定的完整端点事实会写入阶段缓存，原始观察可供后续重试复用；
只有可持久化事实才带缓存引用。清晰标签与观察到的不确定状态冲突时返回
`status="uncertain"`、端点为空，不进入保守合成。run 09 S03 的 `trim` 原始事实回放由
完整编排确认不会生成 `1.000–7.803s`；一致的 `decision="uncertain"` 形状仍得到
`1.000–7.703s`／渲染 `1.000–7.680s`。

混合口令中只有停拍口令、入点复核缺失／失败／不确定时，决策返回具体的入点待补原因和
pending edge，`finalRangeUs`／`renderRangeUs` 为空。详见
`docs/verification/luna-final-correctness-fixes.md`。

授权 live run `luna08-20261117-10` 随后确认了一个尚未闭合的差异：S02 和 S04 完成，
但 S03 明确返回 `decision="uncertain"`、报告 uncertainty `8.703–8.903s`，observations
的 uncertain 段却是 `8.703–8.803s`；S01 同样只差 0.003s。当前 `/4` 要求区间与观察段
精确相等，因此两者都不合成端点，最终 `needs_evidence`。这安全 fail closed，却未满足
“必须产生连贯最终范围”的 run 10 验收；不能把该结果或条件预期范围写成 live 通过。
