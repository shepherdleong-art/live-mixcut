Status: needs-triage
Execution: claimed
要先做完：02、03

# 先分配买家问题和可拍画面，再写稿

复用现有模板、卖点轮换和口播预分配。写稿前只记录证据需要，最终生成时按已确认文案决定编号公式。

[总方案及试验条件](../spec.md) · [核对记录](../evidence.md)

## 验收

- [ ] 沿用「准备脚本、审脚本表、生成设置」及现有导入脚本表入口。新增选题信息不挤掉生成设置。切换页签、改稿或补写后，核对已选声音方式、配音、配乐、画幅、包装与整批 LUT 设置仍保留。只沿用现有 LUT，不开发新调色功能。
- [x] 同型号三稿明确各自的买家问题、商品原文、适用款、画面动作和结尾。覆盖率不足时显示原因，不能虚构测试过程或规格。
- [x] 实拍只展示外形时，不得把原文参数写成现场测量结果。口播提问要有回答，插入口播仍使用真实原声引用及配额。
- [x] 保留审脚本表、单稿和有上限的局部修补。确认后不自动改稿。修改一句时重验相关稿、口播占用及候选，不重复识别整批原片。
- [ ] 覆盖模板变体、追加写稿、删除释放名额、跨平台限制和旧脚本。记录单稿调用、漏证据、重合及审稿修改次数。

## Comments

2026-12-17 实现完成并合入集成分支；提交 `2710266`、`268b330`，合并 `c8ce75e`（lead 集成合并 `1e347fe`）。

- 新增 `lib/live-mixcut/viral/copy-plan.ts`（`copy-plan/1`）：每条写稿计划含买家问题、主卖点、原文证据/结构化限定/适用款、候选动作（只在 02 有 actionEvidence 时给真实事实与时段，不伪造）、结尾意图与覆盖不足原因；跨平台/补写按未用问题与少用卖点轮换，旧稿占用/删除释放沿用。`copy-run` 冻结为 `viral-write-frozen/3`、素材快照 `/2`，旧 `/1` 继续可读。
- `copywriter` 提示词/解析/检查新增 buyerQuestion、evidenceRefs、actionRefs、ending 与计划核对：未回答问题、数字/单位/材质/认证/功效/适用款不符、原文参数写成现场实测、动作方向/对象/前后状态不符、缺结尾；与既有首稿→最多一次局部修补→失败/黄标及 `COPY_MAX_CALLS` 上限共用，不扩轮次；口播真实引用与名额规则保留。`review-edit` 改稿只重验受影响行+邻句、计划与口播占用/释放，不重新识别整批原片；补写沿用新计划。
- 验证：`npm run typecheck` 通过；lead 合并后实跑 `viral-copy-plan`、`viral-copy-single-pass`、`viral-copy-run`、`viral-copywriter`、`viral-review-edit`、`viral-voice-preallocation`、`viral-voice-quota`、`live-mixcut-script-handoff`、`live-mixcut-script-rewrite`、`viral-material-catalog`、`viral-recheck-batching`、`viral-selling-points` 共 12 项全部通过。
- 明确未做/风险：未调用真实模型/真实素材做批次验收；新计划若真实模型完全不返回 05 新字段，目前为兼容旧稿仅降级黄标而非硬拦；买家问题/实测口吻/动作方向仍是保守规则；写稿计划证据尚未反向传入最终 formula line-matching 作为提示；切换页签设置保留仅由未改设置存储与既有回归保证，浏览器 UI 实测待 06。

2026-12-17 代码审查后修复（`3a41f24`）：新计划（有 planVersion/copy-plan/1）要求模型实际返回 buyerQuestion(id/text)、ending(type/text)、每段 evidenceRefs/actionRefs 数组；缺字段重新请求后仍不合规按 `draft_invalid`，不再因缺字段把未回答问题/无据参数/缺动作/缺结尾降级为黄标，修补稿同样受约束；旧无 planVersion 调用仍走 legacy。真实口播豁免收窄为本次采用且逐字完整引用的原声（不接受正文只含已知口播的短子串），`measurement_claim` 也不再误拦真实口播；未分配台词检查按已分配长句引用区间判断，消除短台词被包含误报。复测：typecheck 与 viral-copy-plan/copywriter/single-pass/run/review-edit/copy-check 及 29 项整合回归通过；生产构建、审片/包装浏览器回归通过。仍未勾第 1 项（切换页签/改稿/补写的浏览器实测）与第 5 项中审稿修改次数等真实运行指标实测；工单暂保持 `claimed`。
