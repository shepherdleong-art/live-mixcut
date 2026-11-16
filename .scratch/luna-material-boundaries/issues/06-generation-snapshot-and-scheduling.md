Status: ready-for-agent
Execution: resolved
Blocked by: 04

# 06 · 冻结新有效片段并约束所有排时间路径

关联：[spec D07](../spec.md#implementation-decisions)。要先完成 [04](04-analysis-orchestration-and-cache.md)。

## 要解决的问题

资料显示正确不等于成片遵守范围。当前生成与排时间按 policy 是否存在区分部分行为，口播、补镜和片尾续放还可能重新计算或扩大范围。新旧版本必须明确解释，并冻结同一份结果。

## 工作范围

- 新生成快照记录生效的人工／自动有效片段、方法版本和每端来源，读取统一事实，不在生成阶段额外调用 Luna 或再次内缩。
- 按版本解释现有自动边界，不以“存在 policy”笼统套新旧规则；旧生成继续使用冻结当时的范围和行为。
- 公式镜头、补镜、替代镜头、结尾镜头与续放、动作完成余量、口播均受冻结硬边界限制；保持现有输出帧向内对齐和不静帧约定。
- 口播使用被冻结的 ASR／人工范围，统一配音也不叠加一秒。自动范围应完整容纳合法正式台词；人工主动切到台词仍尊重人工边界并保留提醒。
- 新生成遇到边界不完整、错误或过短，不退回整段；旧自动分析未补齐新规则时提示显式分析或设置人工范围。历史快照不因此重写。
- 素材重新分析或修改人工范围只影响后续新快照；不重新排旧批次、旧成片或已经确认的脚本。

## 验收条件

- [x] 从分析入口取得结果再冻结，排时间全部 source in／out 都落在被冻结有效片段内（T12）。
- [x] S02 的 1.00–6.55 作为决策范围冻结，最终输出按现有规则向内对齐而不会为帧整齐向外扩张。
- [x] 公式、补镜、替代、结尾续放与动作余量各有越界回归，不能重新带回收机画面。
- [x] 有／无口令口播和统一配音均不再次减一秒；完整 ASR 台词无自动误切。
- [x] 冻结后改人工范围或重分析，旧生成不变，新生成使用新范围；人工值仍优先。
- [x] 旧版本／缺 policy 的历史快照走兼容行为，不能被新默认回写（T14）。
- [x] 新生成不能把失败／未知／过短边界变成全片，合法人工范围可以满足边界缺口。
- [x] 生成准备和排时间不重新触发边界推理。

## 验证与导航

沿用主业务流程末段，真实捕获素材快照并调用排时间验证生成片段；无需为每个内部消费者另建 mock。

参考：[生成素材快照](../../../lib/live-mixcut/formula/generation-materials.ts)、[排时间素材构建](../../../lib/live-mixcut/formula/pipeline-v2.ts)、[排时间](../../../lib/live-mixcut/scheduling/arrange-time.ts)、[快照测试](../../../scripts/live-mixcut-generation-material-snapshot.test.ts)、[自动边界整链测试](../../../scripts/live-mixcut-automatic-boundary.test.ts)、[有效片段测试](../../../scripts/live-mixcut-effective-boundary.test.ts)。

## 交付与完成规则

交付版本化冻结／消费规则和全路径边界回归证据。只在隔离 fixture 中创建生成，不重排真实批次；通过后写入 Comments 再 resolved。

## Comments

2026-11-16：本任务可在 04 后独立于 05 实施，但 07 必须联合验证两者读到同一范围。

2026-11-16：已实现并提交到 `spec/luna-06`，实现提交 `c02956a`。

- 快照升级为 `formula-generation-material-snapshot/2`，新增 `formula-generation-boundary-freeze/1`。每个绑定冻结精确决策范围、25 fps 向内对齐的渲染范围、方法版本、每端来源／偏移、人工修订、音频／ASR 状态、缓存身份和绑定级输入；`/1` 继续按旧行为解析。
- `generation-boundaries.ts` 按 `luna-boundary-facts/1`、`filming-commands/1`、旧视觉、人工范围和未知版本分别解释；人工范围优先。新规矩生成前置检查只接受合法人工范围或完整 Luna 事实，旧自动结果、未知、待补、失败和过短事实全部 fail closed。
- 生成快照按 `speechReference.speechCacheId` 冻结被引用的 ASR 行；当前识别服务更换或未配置不再使已冻结证据消失。
- `buildFormulaSchedulingMaterials()` 对 `/2` 只使用冻结 `renderRangeUs` 和冻结视频时长，不再读当前素材时长或重新内缩。
- `arrange-time.ts` 用统一有效边界约束公式、补镜、替代、结尾、续放、动作余量和口播；`validate.ts` 新增 `hardRange` 越界检查。
- S02 冻结精确 `1.00–6.55`、渲染 `1.00–6.52`，测试证明所有排时间出点不超过 `6.52`。
- 验证记录见 [`docs/verification/luna-generation-boundary-snapshot.md`](../../../docs/verification/luna-generation-boundary-snapshot.md)。

验证命令与结果（均使用现有隔离运行器；Windows 沙箱 `spawn EPERM` 时在沙箱外执行）：

- 票 06 主矩阵 7 项：
  `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-generation-boundary-snapshot-v2.test.ts scripts/live-mixcut-scheduling-hard-range.test.ts scripts/live-mixcut-generation-material-snapshot.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-effective-boundary.test.ts scripts/live-mixcut-scheduling.test.ts scripts/live-mixcut-automatic-boundary.test.ts`
  → `7/7 通过`。
- 相邻边界／资料流矩阵 10 项：
  `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-flow-acceptance.test.ts scripts/live-mixcut-luna-material-orchestration.test.ts scripts/live-mixcut-material-analysis.test.ts scripts/live-mixcut-manual-range-override.test.ts scripts/live-mixcut-material-view.test.ts scripts/live-mixcut-effective-boundary-decision.test.ts scripts/live-mixcut-boundary-facts-contract.test.ts scripts/live-mixcut-boundary-frame-timing.test.ts scripts/live-mixcut-boundary-review.test.ts scripts/live-mixcut-automatic-boundary-policy.test.ts`
  → `10/10 通过`。
- `npx tsc --noEmit` → exit 0。
- 对本票源码、测试及 `scripts/live-mixcut-material-folders-e2e.playwright.test.mjs` 的版本断言运行定向 `npx eslint ...` → exit 0。
- 合并前复查 integration tip 为 `c734ddc`；`git merge spec/luna-material-boundaries --no-edit` → `Already up to date.`。合并后重新运行上述 7 项和 10 项矩阵，分别 `7/7`、`10/10` 通过，类型与定向 lint 仍为 exit 0。

剩余风险：

- `live-mixcut-voice-pipeline.test.ts` 和 `live-mixcut-content-pipeline.test.ts` 在未修改的 integration tip `c734ddc` 上已因 1–2 秒短素材缺少新边界事实而失败；本票未重写这两个旧 fixture，已在票 07 的整链整改范围保留。
- Playwright 浏览器验收未在本票执行；只更新了快照版本断言，留给票 07 的浏览器烟测。
- 本票证明冻结、消费和 fail-closed 行为，不证明真实 Luna 切点准确率；后者仍由票 08 验收。
