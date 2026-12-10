Status: ready-for-agent
Execution: resolved

# 06 让匹配的动作真正剪进成片

## What to build

排时间沿用逐句匹配得到的具体原片区间，让观众在台词出现时看见它描述的动作或细节。

## Acceptance criteria

- [x] 以「颈和腰都能靠住」验收：M39 等合适原片须取到人坐下、头肩接触靠包的有效时段，预览和导出的实际画面均可核对。若只剩空沙发时段，不能把整片的倚靠描述当作该时段的事实。
- [x] 在语义和有效片段合格的候选中，考虑相邻镜头的构图、景别、动作和批次使用情况；有意义的连续特写可以保留，无须固定使用某个素材编号。
- [x] 主镜头比实际人声短时，先用本句能承载的片段，再用同句合格候选补齐。无法覆盖剩余时长则报告该句缺口；正式成片无无关全景、静帧或空占位。
- [x] PS838 隔离副本中逐句听看皮纹段和倚靠段，同时检验人工有效片段、动作发生点和原声保护。

## Comments

- 2026-12-10 取段沿用匹配时段：`scheduling/types.ts` 增 `SchedulingFile.matchRange`、`SchedulingLineTake`、`SchedulingLineGap`、`TimelinePlan.lineGaps`；`formula/pipeline-v2.ts` 的 `buildFormulaSchedulingLineTakes` 把每句匹配的 `takeInUs/takeOutUs`、合格候选、动作打点带进定声音与排时间，`formula/schedule.ts` 的 `withFormulaFrozenTakeActions` 用冻结快照重建完整动作打点。`arrange-time.ts` 的 `selectTakeFrames` 优先在「匹配时段 ∩ 有效片段」内取，并保证覆盖动作做完 + 0.5 秒；交集不足时返回拒绝原因，**不**把入点夹回片段开头冒充动作。
- 2026-12-10 补镜只用本句候选：`fill` 与 `voice.ts` 的缺号替代改为从这一句 eligible 的候选取（同一候选可用未剪过的另一段，绝不重复同一截）；候选用尽就报这一句的 `short_take` 缺口，声音照常保留，不用整片相关排序、任意全景或「都用过了就重复用」兜底，也不静帧/黑场凑。`validate.ts` 识别缺口区间，不把有意留白当缝隙、静帧或声音越界；其他规矩不放宽。
- 2026-12-10 相邻镜头：同分次序增加构图分组与动作类型差异（`line-matching.ts` 候选补 `group`/`actionKind`），只在合格候选内生效；不合格候选不会因为景别不同被选中。
- 2026-12-10 混合模式缺口：有缺口时不再重整短镜头（否则会把缺口悄悄填掉并误报「声音超过最后一段画面」），统一配音与原声＋配音都能产出带缺口的草稿。
- 证据：`scripts/live-mixcut-take-ranges.test.ts` 覆盖取段落在匹配时段内、动作做完那一下覆盖、有效片段只剩空镜时拒绝并记缺口、1.2 秒主镜头 + 4 秒人声用同句候选补齐、候选用尽准确报缺多少秒、缺号替代只用本句候选、不合格候选即使景别不同也不当选；`scripts/live-mixcut-scheduling.test.ts`、`scripts/live-mixcut-scheduling-hard-range.test.ts` 的硬边界与 0.5 秒借用上限继续通过。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-take-ranges.test.ts scripts/live-mixcut-scheduling.test.ts scripts/live-mixcut-scheduling-hard-range.test.ts scripts/live-mixcut-voice-pipeline.test.ts scripts/live-mixcut-renderer.test.ts` 全部通过；`npx tsc --noEmit` 通过。
- 2026-12-10 真片验收：「颈和腰都能靠住」这句在 PS838 真片上选到 `M39`（`IMG_1041.MP4`），取段 **3.76–5.00 秒**；这份原片的动作打点是 3.75 秒开始坐下、4.50 秒头肩靠到靠背、8.13 秒离场，所以取段完整覆盖「做完 + 0.5 秒」，而不是切到空沙发或提前收。同一批里「皮面纹理」句选到 `M24`（`IMG_1026.MP4`，1.00–3.28 秒），两个镜头的有效片段都不含 NG 重来段。详见 `docs/verification/ps838-live-acceptance.md`。
- 未做：整篇外部配音是连续录音，按行均分不是「这一句说了这么久」，因此该场景不按逐句取段判缺口，仍按公式镜头 + 动态补镜铺满（既有行为）。
