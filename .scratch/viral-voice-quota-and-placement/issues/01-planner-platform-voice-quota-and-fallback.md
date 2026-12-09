Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 01: 配镜按平台计口播名额、勾选优先与超额降级

[所属规格](../spec.md)

**What to build:**
让剪辑师在「生成设置」点击生成时，不再因为同平台或跨平台口播镜头数量少于脚本条数而被硬拦截报错。配镜改为按「平台 × 素材编号」独立统计口播镜头占用：同一平台内每个口播素材编号最多使用 1 次，标注为「全平台」或不限平台的口播镜头在不同平台间可各使用 1 次；无论剪辑师选择「原声＋配音」还是「统一配音」的声音方式，都执行同一套规矩。生成准备触发配镜时，优先满足当前勾选要生成的脚本，未勾选的旧稿不再抢占已勾选脚本的口播名额。如果因历史旧稿或在审脚本表手动改稿导致勾选的同平台脚本仍出现口播超额，超出条数不再阻断整批生成，而是自动将该行降级为普通配音与非口播镜头排片，并附上黄标提醒；只有当该平台连可用的非口播镜头都不足时才按缺非口播镜头少出。

## Acceptance criteria

- [x] 同一批成片包含多个平台且使用标为「全平台」或不限平台的口播镜头时，不同平台（例如抖音与小红书）各自可独立分配到该口播镜头，不互占名额，也不因跨平台同时落在首行而误报跨平台开场重复。
- [x] 同一平台内多条成片出现同一句口播台词时，每个符合平台标注的不同素材编号最多分配 1 次；同编号多份文件合并计为 1 个名额。
- [x] 当同平台某句口播台词的可用素材编号全部用完后，后续仍包含该句口播台词的同平台脚本不会标记少出或阻断生成，该行自动降级为普通镜头槽位并选用可用非口播镜头排片，同时产生明确可读的黄标提醒（说明本平台口播名额已用完，已改为普通配音与非口播镜头）。
- [x] 降级为非口播镜头后，成片的编号公式不再包含该口播素材编号，确保下游定声音自然走配音朗读；若该平台连可用非口播镜头也确实缺失，仍按缺少非口播镜头标记少出并写明原因。
- [x] 在生成准备阶段，当未勾选的旧稿与已勾选的后续同平台脚本写了同一句口播台词且口播镜头只有 1 个时，已勾选脚本优先获得该口播镜头，未勾选旧稿不会抢占名额，且最终脚本表序号映射仍按原文案序号与份次保持稳定顺序。
- [x] 两种声音方式（「原声＋配音」与「统一配音」）下配镜结果一致，不因声音方式不同产生分叉。
- [x] 通过现有纯计算配镜、配镜编排与生成准备确认的测试接缝补齐并更新自动化测试（仅断言对外可观察行为，不调用真实收费模型），且类型检查与相关测试套件全部通过。

## Comments

2026-12-09 完成（实现分支 `t01-planner-voice-quota`，提交 `f80da1d`，合并 `1477346`，注释更正 `dcb5653`）。

**实现要点**
- `planner.ts`：口播占用改为独立 `voUsage: Map<'平台#编号', number>`，同平台某编号用 1 次即耗尽、跨平台各自独立；非口播计数 `usage`、重合度上限、同片不重复规则原样保留。
- 口播开场去重改为 `Map<ViralPlatform, Set<string>>`，`openings` 只保留非口播开场（全批不重复）；手动指定/固定位置口播的「已被别条用过」「开场重复」红灯都改按平台判断。
- 口播行在本平台名额用完（或本平台没有该台词的口播镜头）时不再 `skip`，改为推一条黄标后落入既有非口播 `selectShot`/`chooseFallback`，槽位 `kind: 'shot'`、编号公式不含口播编号；只有降级后连非口播镜头都排不出时才少出，且原因文案不含「口播」。
- `ViralPlannerInput.priorityScriptIds`：每份次轮次内先按给定顺序处理，返回前 `films`/`skipped` 按 `(scriptIndex, copy)` 稳定排序；`scheduleViralReview` 透传，`prepareViralDraftGeneration` 在 `canSchedule` 时把当前勾选按选择顺序映射成去重保序的 `copy-<copyIndex>`。
- 版本号：`VIRAL_PLANNER_VERSION → viral-planner/4`、`VIRAL_ARRANGEMENT_VERSION → viral-arrangement/2`（旧配镜结果按「需要重新配镜」处理）。
- 两种声音方式：`planViralBatch` / `scheduleViralReview` / `prepareViralDraftGeneration` 全程无声音方式入参或分支。

**测试与验证**
- 新增/改写 `scripts/viral-planner.test.ts`（跨平台各用 1 次且不误报开场重复、同平台超额降级、同编号多份文件算 1 个名额、本平台无该台词口播镜头也降级、连非口播都没有才少出、勾选优先 + 稳定排序），`scripts/viral-schedule.test.ts`（整批不少出 + 降级行黄标与公式无 VO1），`scripts/viral-review-confirm.test.ts`（未勾选旧稿不抢名额、`scriptNumbers` 仍为 `['2']`）。
- `run-tests`：`viral-planner` / `viral-schedule` / `viral-review-confirm` / `viral-review-edit` 4/4；旁套件 `live-mixcut-placement-boundary-acceptance` / `live-mixcut-script-handoff` / `viral-comparisons` 3/3。
- `npx tsc --noEmit` 退出码 0；`npx eslint lib/live-mixcut/viral` 无输出。

**已知边界**：降级行会正常占用非口播镜头，若该平台非口播素材本来就紧，降级行可能把别的成片挤成少出（这是「用完口播转普通镜头」的必然代价，非规则冲突）；「同一文案几份最多共用一半」的基数仍只数原始非口播行，未把降级行计入。
