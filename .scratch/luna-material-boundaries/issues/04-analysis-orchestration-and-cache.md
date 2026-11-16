Status: ready-for-agent
Execution: resolved
Blocked by: 02, 03

# 04 · 将新边界流程接入显式分析、缓存与进度

关联：[spec D06](../spec.md#implementation-decisions)。要先完成 [02](02-luna-two-stage-review.md)、[03](03-routing-and-range-policy.md)。

## 要解决的问题

两阶段分析增加了实际请求和中间结果。若绕过原有分析运行，会导致取消不生效、限流失控、重复付费或并发覆盖人工资料。应在现有显式分析入口内完成全部必要步骤。

## 工作范围

- 复用现有分析运行、素材核验和进度，编排身份观察、ASR／口令、粗定位、所需端点复核与最终计算。依赖已满足时才执行下一步，向用户展示真实等待与失败阶段。
- 有人工范围不为取段强制增加 Luna 调用；口播只补 ASR 取段需要的资料；双端口令可省边界视觉调用；无口令非口播完整路径最多新增一次粗定位和两次独立端点请求，已有相容结果可复用。
- 所有实际上游调用，包括内部端点请求和重试，都经过现有并发／429 闸门。沿用单条超时与取消，不能在子服务里自行旁路并发。
- 以完整内容、提供方、方法和证据身份缓存成功阶段；失败端点重试不得重复已成功粗定位或另一端。临时图片复用与清理有明确生命周期。
- 保留现有声音缓存复用；口播身份、计划台词或 ASR 清洗版本改变，只使相关最终决策／受其影响的阶段失效。缓存不可跨内容或不同绑定语义错用。
- 保存前重新核验运行状态、内容身份、资料输入版本和人工更新。取消后迟到结果不写缓存；原片被替换后不把结果挂到新内容上。
- 某个边界步骤失败不删除已成功的画面观察、原声或素材文件夹；归类失败同样不清空边界。保留可重试的具体错误，避免已过短素材重复调用。

## 验收条件

- [x] 通过现有“分析素材”入口完成新分流，无需用户另点复核；进度与阶段成功／失败相符。
- [x] 相同成功输入再次分析零新增边界推理；只失败一个端点时重试仅补该端及必要计算（T09）。
- [x] 方法版本或实际模型改变会使对应阶段失效，底层仍相容的 ASR／帧证据可复用；不同绑定不串写计划台词。
- [x] 多条素材的两端请求仍受统一调用上限约束，429 降并发和退避不中断其他已成功数据（T10）。
- [x] 排队、抽帧、推理和 ASR 期间取消／超时均终止后续提交；模拟忽略取消的迟到响应也不写入。
- [x] 分析中新增人工范围、修正口播身份、修改输入或替换原片，旧结果不会覆盖新资料。
- [x] 只读页面、切换文件夹和软件启动不会触发新模型调用或隐式重分析。
- [x] 边界失败仍保留用途／说明；归类失败仍保留已完成边界（T15）。

## 验证与导航

在现有业务入口的隔离真实数据库 fixture 上模拟提供方／ASR 返回；验证用户可见运行状态、保存事实和必要调用次数，不断言内部函数排布。

参考：[显式分析编排](../../../lib/live-mixcut/formula/material-notes.ts)、[边界存储](../../../lib/live-mixcut/formula/material-analysis.ts)、[素材分析测试](../../../scripts/live-mixcut-material-analysis.test.ts)、[并发测试](../../../scripts/live-mixcut-material-analysis-concurrency.test.ts)、[自动边界整链测试](../../../scripts/live-mixcut-automatic-boundary.test.ts)。

## 交付与完成规则

交付运行集成、阶段复用、进度、取消与并发行为测试。各请求记录配置身份和脱敏错误，不保存凭据或可直接访问媒体的签名链接。证据写入 Comments 后 resolved。

## Comments

2026-11-16：现有旧流程在视觉返回后重新计算原片默认范围；本次接入应改为调用统一分流决策，避免保存时已经丢失复核事实。

2026-11-16：已实现并提交到 `spec/luna-04`，实现提交 `daa55ab`。完成后复查 integration tip 仍为 `6bfa9e5`，`git merge --no-ff spec/luna-material-boundaries` 返回 already up to date；远端分支查询因本机 GitHub 凭据不可用而无法执行，未伪称远端已更新。工作树保留在
`I:\实拍混剪工作台-PUIKIN\.cache\worktrees\luna-04`。

实现结果：

- `organizeFormulaMaterialNotes()` 在现有显式分析内完成画面身份、ASR／现场口令、粗定位、所需端点和最终决策；公开 POST 不再走旧 `reviewBoundary`，也没有第二个用户入口。
- 新增 v19 追加迁移。`live_mixcut_formula_luna_stage_cache` 按项目任务＋内容＋阶段＋完整阶段 key 保存成功粗定位／入点／出点及原始响应；`live_mixcut_formula_luna_binding_decisions` 按集合＋绑定保存最终 `luna-boundary-facts/1`，解决同内容多绑定不能共享一份 `bindingInputs` 的冲突。
- 阶段身份加入素材文件名／编号提示词哈希、ASR 行／服务身份和清洗方法。阶段命中在 provider completion 前返回；失败、取消和超时事实不落缓存。每内容／阶段保留最近 24 个方法身份，临时抽帧目录在每条结束时清理。
- 429 初始由 ticket 02 服务包成失败事实；编排层重新识别并抛入现有 `callWithRateLimit()`，因此仍会降两个工作闸门、按配置退避并重试。每个主阶段使用独立超时信号。
- `readFormulaMaterialNotes()` 按绑定向最新事实投影；不再用旧首尾规则覆盖已存新事实。`formulaMaterialAnalysisGap()` 读取绑定级完成事实和人工范围，失败／未知事实不再被本地默认规则补成完整。
- 本票分析和 gap 路径不再使用 `boundary.policy` 推断新事实版本；排时间仍按 ticket 06 的 `/2` 快照与 `renderRangeUs` 工作处理，不伪称本票已完成调度侧改造。
- 进度新增粗定位、入点、出点、最终计算及复用计数；错误带具体 phase。公开 API 在边界缺口时要求模型，完整缓存／人工范围不额外要求 Luna。
- ADR-0009 与 `docs/verification/luna-boundary-orchestration.md` 记录了 content-keyed stage／binding-keyed final 的实现修订。

验证命令与结果（均使用现有隔离测试运行器；Windows 沙箱 `spawn EPERM` 时在沙箱外执行）：

- 实现后与本地 integration tip 复查后均运行 ticket 04 主矩阵 17 项：
  `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-luna-material-orchestration.test.ts scripts/live-mixcut-material-analysis.test.ts scripts/live-mixcut-automatic-boundary.test.ts scripts/live-mixcut-effective-boundary.test.ts scripts/live-mixcut-effective-boundary-decision.test.ts scripts/live-mixcut-boundary-facts-contract.test.ts scripts/live-mixcut-luna-boundary-service.test.ts scripts/live-mixcut-material-flow-acceptance.test.ts scripts/independent-material-analysis.test.ts scripts/live-mixcut-migration-compatibility.test.ts scripts/live-mixcut-material-view.test.ts scripts/live-mixcut-manual-range-override.test.ts scripts/live-mixcut-material-atmosphere-opening.test.ts scripts/live-mixcut-material-auto-classify.test.ts scripts/live-mixcut-original-speech-reference.test.ts scripts/live-mixcut-generation-material-snapshot.test.ts scripts/live-mixcut-generation.test.ts`
  → 最终 `17/17 通过`。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-analysis-concurrency.test.ts` → 最终 `1/1 通过`（240s；该既有 300 条 fixture 在 Windows 上包含 ffmpeg 建片和进程收尾，原 240s runner 上限会误判超时，故测试运行器上限改为 300s）。
- `npm run typecheck` → exit 0。
- 对本票源码、迁移、路由、进度 UI 与测试文件运行定向 `npx eslint ...` → exit 0。

`scripts/live-mixcut-luna-material-orchestration.test.ts` 覆盖：一次分析完成三阶段并保存范围；相同输入零新增调用；只失败出点时仅补出点；模型身份改变使阶段失效；同内容两绑定保存不同计划台词；3 条并发共享 4 上限且其中 429 退避后全部完成；取消时另一条成功保留、迟到不写缓存／事实；分析中新增人工范围和改正口播身份均拒绝旧提交；只读回读零调用零版本推进；生成 gap 读取绑定事实；阶段失败与归类失败互不清空；429 不写成永久失败事实。

`live-mixcut-luna-boundary-service.test.ts` 另覆盖真实阶段 load hook：缓存命中时 provider completion 为零；素材名／编号哈希、ASR 服务和清洗方法改变会改变阶段身份。

剩余风险：

- 自动化使用受控 provider／ASR，证明编排、缓存和提交边界，不证明真实 Luna 切点准确率；真实素材效果仍由 ticket 08 独立验收。
- 单端完整口令＋另一端 Luna 的混合分支仍只有规则测试，尚无真实样本结论。
- 4 fps 全片粗定位仍受 50 张图片／12.5 秒容量约束；超限明确失败，不截片或稀释，长视频分段不在本票范围。
- `scripts/live-mixcut-content-pipeline.test.ts` 在未修改的 integration tip `6bfa9e5` 上已因短素材生成前置缺口失败（P1／P2 的 1–3 秒素材不符合既有最短范围），本票未改其行为；相关生成测试的 0.5 秒旧夹具已更新为可验证的 3 秒素材。
