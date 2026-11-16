# Luna 生成边界快照与排时间约束

日期：2026-11-16  
任务：[ticket 06](../../.scratch/luna-material-boundaries/issues/06-generation-snapshot-and-scheduling.md)

## 交付内容

- 新生成快照升级为 `formula-generation-material-snapshot/2`，旧 `/1` 仍可解析并按旧行为排时间。
- `/2` 新增 `formula-generation-boundary-freeze/1`，按绑定冻结生效有效片段：
  - `exactRangeUs`：人工范围或 `luna-boundary-facts/1` 的精确决策值；
  - `renderRangeUs`：按 25 fps 向内对齐完整帧后唯一可供成片取用的范围；
  - 方法版本、每端来源／偏移、人工修订、ASR／音频状态、缓存身份与绑定级输入；
  - 旧视觉、旧 `filming-commands/1` 与未知版本分别保留本来语义。
- 新规矩生成前置检查只接受合法人工范围或完整 Luna 事实。旧自动结果、未知版本、待补／失败／过短事实均 fail closed；失败不会退回整片。
- 生成阶段只读冻结快照，不用今天的素材时长、分析行或 ASR 配置重算；有 `speechReference.speechCacheId` 时同时冻结被引用的 ASR 行。
- `buildFormulaSchedulingMaterials()` 对 `/2` 只使用冻结 `renderRangeUs` 和冻结视频时长。
- 排时间统一使用一个有效边界：`max(usableIn, hardRange.in)` 到 `min(duration, usableOut, hardRange.out)`。公式、补镜、替代、结尾、续放、动作余量和口播都走这条边界。
- 成片校验新增 `hardRange` 越界检查。

## 关键验收

- S02：冻结精确决策 `1.00–6.55` 秒，渲染范围 `1.00–6.52` 秒；所有排时间出点不超过 `6.52` 秒，没有向外取整到 `6.56`／`6.60`。
- 冻结后修改人工范围或禁止查当前素材行，旧请求仍使用旧快照；新快照使用新人工范围。
- 合法人工范围可满足新规矩生成缺口；旧自动边界不冒充已完成新流程。
- 口播 ASR 事实保留 `asr_cleaned` 两端来源；统一配音只取同一画面硬边界，不追加第二次一秒裁切。

## 自动化

```powershell
node scripts/live-mixcut-port/run-tests.mjs `
  scripts/live-mixcut-generation-boundary-snapshot-v2.test.ts `
  scripts/live-mixcut-scheduling-hard-range.test.ts `
  scripts/live-mixcut-generation-material-snapshot.test.ts `
  scripts/live-mixcut-generation.test.ts `
  scripts/live-mixcut-effective-boundary.test.ts `
  scripts/live-mixcut-scheduling.test.ts `
  scripts/live-mixcut-automatic-boundary.test.ts
```

结果：`7/7 通过`。

```powershell
node scripts/live-mixcut-port/run-tests.mjs `
  scripts/live-mixcut-material-flow-acceptance.test.ts `
  scripts/live-mixcut-luna-material-orchestration.test.ts `
  scripts/live-mixcut-material-analysis.test.ts `
  scripts/live-mixcut-manual-range-override.test.ts `
  scripts/live-mixcut-material-view.test.ts `
  scripts/live-mixcut-effective-boundary-decision.test.ts `
  scripts/live-mixcut-boundary-facts-contract.test.ts `
  scripts/live-mixcut-boundary-frame-timing.test.ts `
  scripts/live-mixcut-boundary-review.test.ts `
  scripts/live-mixcut-automatic-boundary-policy.test.ts
```

结果：`10/10 通过`。

## 已知限制

- `live-mixcut-voice-pipeline.test.ts` 与 `live-mixcut-content-pipeline.test.ts` 在未修改的 integration tip `c734ddc` 上已因短素材缺少新边界事实而失败；本票未重写这两个旧 fixture。
- 本票不验证真实 Luna 切点准确率；真实素材效果仍由 ticket 08 验收。
