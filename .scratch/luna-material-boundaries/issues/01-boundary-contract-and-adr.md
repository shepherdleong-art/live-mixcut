Status: ready-for-agent
Execution: resolved
Blocked by: none

# 01 · 建立版本化边界事实并更新决策

关联：[spec D01、D02、D07](../spec.md#implementation-decisions)。实施记录见 Comments。

## 要解决的问题

现有自动边界只有现场口令／原片默认裁切来源，资料回读无条件按旧方法重算。需要先建立可表达 Luna 复核、ASR 口播、逐端来源和最终范围的新契约，后续实现才能共享同一份事实。

## 工作范围

- 扩展现有自动边界数据结构与版本识别，不另建与素材身份脱节的结果仓库。区分观察事实、自动建议和人工有效片段。
- 明确粗定位、入点复核、出点复核、ASR 引用、口令引用、每端偏移、最终范围、声音状态、失败／待核对原因及方法身份。
- 区分旧视觉分析版本、旧自动边界版本与新边界版本；保存和读取不能仅凭存在 policy 字段就视为同一种语义。
- 明确缓存身份与绑定级计算输入，支持同内容底层证据复用和不同计划台词／人工身份的隔离。
- 新增 ADR 记录本次替代关系，并同步修订领域术语。保留 ADR-0007；部分替代 ADR-0008 以及 ADR-0006 中口播静音时改走非口播范围的例外，历史决策保留可追溯说明。
- 如需要数据库迁移，采用追加兼容迁移；不重写既有人工记录、原始实验或历史生成快照。

## 验收条件

- [x] 新事实能表达三种口播／非口播／混合口令结果，并准确记录两个端点的不同来源。
- [x] 复核原始范围与内缩后的最终范围分别保存，重复序列化／读取无二次裁切。
- [x] 缺结果、失败、短片段和声音未确认可区分；空或非法结果不能被反序列化为完整全片。
- [x] 新旧方法混存时保持原值；没有新事实的旧结果不能被标成已完成 Luna 复核（T14）。
- [x] 人工范围与自动事实分开，保留原内容身份、并发版本与批次可编辑约束。
- [x] ADR 与术语明确说明口播不额外裁一秒、非口播内缩以复核结果为基准，以及尚未实测的组合分支。

## 验证与导航

沿用已有存储／回读 fixture，验证新旧记录往返及新方法缺字段行为。只在迁移确有新增时添加迁移验证，不为文档改动编写测试。

优先查看：[边界策略](../../../lib/media-core/effective-boundary-policy.ts)、[视觉结果类型](../../../lib/media-core/adapters/video-analysis.ts)、[分析存储与回读](../../../lib/live-mixcut/formula/material-analysis.ts)、[生成快照测试](../../../scripts/live-mixcut-generation-material-snapshot.test.ts)、[术语表](../../../GLOSSARY.md)、[ADR-0007](../../../docs/adr/0007-人工有效片段优先于分析建议.md)、[ADR-0008](../../../docs/adr/0008-有效片段按拍摄口令与首尾一秒.md)。

## 交付与完成规则

交付契约、必要兼容代码、ADR／术语和针对性验证证据。不在本 ticket 自动迁移全量分析结果或启用新默认。验收通过后在 Comments 写明命令、结果和受影响的版本，才将 Execution 改为 resolved。

## Comments

2026-11-16：从已完成实验整理为待实施任务；用户已确认整条业务流程作为主测试接缝。

2026-11-16：已实施并提交到 `spec/luna-01`，实现提交 `0813216`。

- 新事实版本为 `luna-boundary-facts/1`，嵌在既有 `boundary.automaticFacts`，复用分析表，无数据库迁移。
- 版本识别明确区分旧视觉边界、旧 `filming-commands/1` 策略、新 Luna 事实和未知版本；未知/缺字段一律 fail closed。
- 事实记录粗定位、两端复核、ASR 清洗引用、口令、逐端来源／基准／偏移／最终值、`reviewedRangeUs`、`finalRangeUs`、声音状态、待补／失败、缓存身份和绑定输入。
- 保存与数据库回读会把边界规范化到新契约；新事实只采用 `finalRangeUs`，顶层范围冲突或事实非法时返回未完成，不二次内缩。
- ADR-0009 记录部分替代 ADR-0008，并取代 ADR-0006 的口播纯画面例外；ADR-0007 保留。`GLOSSARY.md` 已同步“正式拍摄状态”“有效片段”“自动边界事实”“现场口令”。

验证命令与结果（媒体夹具因沙箱禁止 ffmpeg 子进程，在沙箱外执行）：

- `node scripts/live-mixcut-boundary-facts-contract.test.ts` → `routes, fail-closed states, versions, storage and idempotent read passed`
- `node scripts/live-mixcut-automatic-boundary-policy.test.ts` → `default/both/one-sided/split/Chinese/false positives/timestamps/short/full frames passed`
- `node scripts/live-mixcut-effective-boundary.test.ts` → `entire/continuous/occlusion/discrete/incomplete/manual/scheduling/speech passed`
- `node scripts/live-mixcut-automatic-boundary.test.ts` → `nonvoice ASR/cache/default/cues/manual/frozen/scheduling/short passed`
- `node scripts/live-mixcut-boundary-review.test.ts` → `windows/trigger/local frames/parser/audio evidence passed`
- `node scripts/live-mixcut-manual-range-override.test.ts` → `continuous motion trim/save/read/edit/undo passed`
- `node scripts/live-mixcut-generation-material-snapshot.test.ts` → `generation material snapshot tests passed; tts=0, model=3`
- `npx tsc --noEmit --pretty false` → exit 0
- `npx eslint lib/media-core/effective-boundary-policy.ts lib/media-core/adapters/video-analysis.ts lib/live-mixcut/formula/material-analysis.ts scripts/live-mixcut-boundary-facts-contract.test.ts` → exit 0
- `git merge --no-edit spec/luna-material-boundaries` → `Already up to date.`（integration tip `9c29b1c`）

残留范围：本票只建立契约、兼容读取和文档，不产生 Luna 新结果、不迁移旧分析、不启用新默认；实际两阶段调用、ASR／口令路由、编排缓存、界面和生成消费分别由后续 tickets 完成。
