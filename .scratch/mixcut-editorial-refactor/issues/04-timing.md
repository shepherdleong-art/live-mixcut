Status: needs-triage
Execution: claimed
要先做完：02

# 按关键词与动作完成点排时间

完全固定选稿与音频，先在淘宝信息流统一配音中试验。保留原时点作为可选解。

[总方案及试验条件](../spec.md) · [核对记录](../evidence.md)

## 验收

- [x] 新切点保留原时间轴编辑能力。对已有包装、字幕、原声、配音、配乐和人工锁定做前后对照。仅调整画面切点时不改动无关轨道、音量、样式和 LUT 选择，问题标记仍指向正确的成片、句位和实际时间段。
- [x] 用原词级时间和动作时段计算候选切点。允许同一句先全景后细节，连续两句对同一原片均合格时可共用连续画面。保留每句真实来源。
- [x] 动作完成后留出看清结果的时间。提前切入不得覆盖前句必要动作或违反本句资格。无可靠时间、手工锁定、原声保护或缺口时回到原规则。
- [ ] 对照绘本、床板、杂志样本及原节奏方案。比较剪点移动、动作截断、相邻跳接、人工换镜和审片用时。不要为追求更短的镜头消耗合格片段。
- [x] 扩展 scripts/live-mixcut-scheduling.test.ts 与硬范围测试，校验输出帧对齐、声音不变、字幕不漂移、无新重叠和无静帧。

## Comments

2026-12-17 实现完成并合入集成分支；提交 `1c3802c`、`9fe901f`、`bb19da5`，合并 `0ece21b`（由 lead 集成为 `0ece21b` 后进入主干）。

- 新增 `lib/live-mixcut/scheduling/cut-fit.ts` 纯函数：用真实逐字时间与逐句 need/动作完成点规划可行切点，沿用 25fps 向内对齐、0.5s 动作后余量、12 帧借用上限；只对已合格候选排序，完整覆盖优先；相邻同原片完整主镜可连续共用，同句候选不足按同句其余合格候选补镜；无可靠词/关键词对不上/manual/带原声 VO/策略不允许/缺口时整句回退旧规则。
- `arrange-time.ts` 新增显式 opt-in `cutFitVersion:'cut-fit/1'`，输出可选 `cutDecisions`（行、候选/原片、源窗、锚点、hold、borrow、sharedFromLine、理由）并把实际 clip 再交 `verifyActualClip`；声音、TimelineWord/字幕、音量/样式/LUT 未触碰。`SCHEDULING_VERSION` 升至 9，生成请求→pipeline→schedule stage/store→排时间全链透传并校验版本。
- 验证：`npm run typecheck` 通过；`live-mixcut-cut-fit`、`live-mixcut-scheduling`、`live-mixcut-scheduling-hard-range`、`action-state-policy`、`line-matching`、`shot-gap-draft`、`mixcut-01-replay`、`viral-recheck-batch/batching` 共 9 项经 lead 在合并后重跑全部通过。
- 明确未做/边界：自动只做同资产相邻连续共用，未新做“前句尾差<25 帧让下一镜提前”的 pictureLead；真实样片盲评、剪点位移统计和审片用时仍待真实数据实验，不用合成耗时替代；`live-mixcut-take-ranges.test.ts:300` 为改动前已有失败。

2026-12-17 代码审查后修复：`cut-fit` 的动作完成点/余量优先取所选候选 policy 对应 fact（`actionEvidence.facts` 按 policy.factIds 匹配），只有无 policy/无匹配事实才回退旧 `file.action`，同片取/放正反时段回归通过；生成请求幂等回读补校验 `editorialRulesVersion`；试验开关已通过生成设置显式透传 `cutFitVersion`。复测：typecheck 通过，`live-mixcut-cut-fit`、`scheduling`、`scheduling-hard-range`、`line-matching`、`shot-gap-draft`、`review-guidance`、`review-ux`、`unified-narration-*` 与既有 29 项整合回归通过；生产构建及审片/包装浏览器回归通过。第 4 项仍缺真实绘本/床板/杂志样片的剪点位移、动作截断、人工换镜与审片用时实测，因此保持未勾、工单保持 `claimed`（不伪造实测）。
