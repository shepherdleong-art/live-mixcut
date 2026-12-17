Status: needs-triage
Execution: resolved
要先做完：01

# 让动作、位置和结果状态决定候选资格

先用现有动作事实修复正反方向和位置。多动作按区间存储，只有证据含糊时才做局部补证。

[总方案及试验条件](../spec.md) · [核对记录](../evidence.md)

## 验收

- [x] 向素材池「智能推荐」和「配镜核对」提供同一份候选、动作区间及淘汰原因。推荐结果与素材池原有列表分开，推荐为空、超时或关闭时不限制原有浏览、手动换镜和拖拽补镜。保留既有硬约束，人工选择不被后台结果覆盖。
- [x] 为每句单独保留需要，允许没有候选。引用只认输入清单内的绑定和时段，拒绝未知 ID、过期指纹和方向冲突。区分明确动作、静态展示与引导语。
- [x] 校验主镜头、补镜、替代和最终实际取段。讲放书时 M85 不得为补镜，讲拿书时可用。角落堆放时不能出现已装入床箱的状态。测试同号多原片、同片多动作和反向时段。
- [x] 保留人工指定、平台、废片、有效片段、原声、已有缺口和重试语义。旧数据不可推定为已验证。兼容旧版回读，新结果变更版本及缓存身份。
- [x] 扩展 scripts/live-mixcut-line-matching.test.ts、live-mixcut-shot-gap-draft.test.ts 和 live-mixcut-scheduling-hard-range.test.ts。记录候选召回损失和复核量。

## Comments

2026-12-17 实现进度（后端规则已合入，待 06 接入统一审片投影后关闭第一条 UI 验收）：

- 提交 `f51fd7c`、`e94d048`、`feff895`、`2635740`，集成合并 `6f5626f`（已包含 03）。
- 新增 `lib/media-core/action-evidence.ts` 与 `lib/live-mixcut/editorial/action-state-policy.ts`：版本化多动作/稳定状态事实（对象、位置、前后状态、原片微秒、证据时间点、不确定原因）；整句独立 need；eligible/rejected/uncertain 三态；TakePolicy 与最终实际区间复验。
- 视觉分析可选返回 actions 列表并映射回原片时间；持久化只增量 patch `actionEvidence`，不覆盖旧单 action/边界；冻结快照新规则写 `/3`，旧 `/1`、`/2` 保持原读法。
- 配镜显式 `editorialRulesVersion='action-state-evidence/1'` 才启用 `/2` 短候选 ID 协议；模型只认程序发出的 candidateId/factId，程序映回真实绑定/文件/时段；同号多文件不广播分数，同片多动作不按 assetId 吞并，新规则不以 3 分否决唯一合格候选；人工固定锁文件并选合格动作窗，不确定单列。旧 `/1` 与新 `/2` 指纹隔离、未知版本 fail closed。
- 排片主镜、borrow 0.5s、补镜、替代、尾延都使用同一 TakePolicy；validate 对最终 clip 再验安全窗/required/forbidden，旧无 policy 输入仍走原检查。指标记录 issuedCandidates/rejectedRefs/overflowRefs/eligible/rejected/uncertain/evidenceCalls/evidenceCacheHits。
- 已实跑：`npm run typecheck` 通过；`live-mixcut-action-state-policy`、`live-mixcut-line-matching`、`live-mixcut-shot-gap-draft`、`live-mixcut-scheduling-hard-range`、`live-mixcut-scheduling`、`mixcut-01-replay` 及 03 的 4 项回归通过。`live-mixcut-take-ranges.test.ts:300` 的 B1!==B2 失败为改动前已有，未扩大修改。
- 已知边界：尚未实现冻结前独立局部视觉补证调用/预算/缓存闭环（缺证保持 uncertain 并留缺口）；固定公式稿仅用保守 inferLineNeed；人工补镜 override 尚无独立 policy 证明；UI 素材池「智能推荐」与右侧「配镜核对」的统一只读投影计划在 06 完成。

2026-12-17 收尾补充：06 已合入 `review-guidance` 只读投影与素材池「智能推荐」/右侧「配镜核对」/A-B 预演/问题标记，素材池与核对面板共用 02 的 decision/eligible/rejectedReason/takeIn/takeOut/policy 数据；无候选/不可用时明确提示并可切回全部素材，不阻止原手动剪辑。审查后修复：`readLineNeed` 对 explicit 但缺 action/afterStates 的不完整需求返回 null；幂等请求补校验 `editorialRulesVersion`；`cut-fit` 完成点改按所选 policy 对应事实；guidance 在素材表读取异常时 fail-closed 不可用；06 采用判断改为在 policy 安全窗内找与目标片段等长的 25fps 对齐可行窗（不再把 raw take 当唯一窗）。复测通过 `typecheck`、action-state-policy、line-matching、shot-gap-draft、cut-fit、scheduling、review-guidance、review-ux、manual-media、trial-rules 及审片浏览器回归。第一条验收由 `review-ux` 纯状态测试 + 既有审片浏览器回归佐证；尚未在真实素材上做智能推荐/A-B 听感人工验收。`Execution: resolved`。
