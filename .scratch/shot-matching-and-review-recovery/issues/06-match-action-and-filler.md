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
- 2026-12-10 真片验收：「颈和腰都能靠住」这句在 PS838 真片上选到 `M39`（`IMG_1041.MP4`），取段 **3.76–5.00 秒**；这份原片的动作打点是 3.75 秒开始坐下、4.50 秒头肩靠到靠背、8.625 秒动作结束，所以取段完整覆盖「做完 + 0.5 秒」，而不是切到空沙发或提前收。同一批里「皮面纹理」句选到 `M24`（`IMG_1026.MP4`，1.00–3.28 秒），两个镜头的有效片段都不含 NG 重来段。详见 `docs/verification/ps838-live-acceptance.md`。
- 2026-12-10 脚本 4 历史旁白复核。保留两份完整 WAV 和原逐字时间，在一次性副本回放已验证候选，走生产排时间、草稿预览媒体和导出入口。皮纹关键词 0.960 秒中只有前 0.535 秒有 M24；M39 的头肩贴靠发生在“靠背又是双段外翻”期间，“颈和腰都能靠住”全句落在缺口。两处缺口分别为 0.80、2.24 秒，正式导出返回 `skipped`。人工缩窄 M39 至空沙发区间后候选被拒；脚本 4 开头原声在内存中截短后触发 `speech_incomplete`。人物动作选段可见，带真实旁白且两句均完整配齐的正式成片仍待验。[逐句时间、证据及覆盖范围](../../../docs/verification/ps838-live-acceptance.md#issue06-script4)
- 2026-12-10 分句正例已正式导出。取脚本 4 原 WAV 中“皮面纹理细”和“颈和腰都能靠住”两段，M39 自动选段 3.76–5.00 秒之后，人工用同原片相邻 5.00–5.68 秒补齐；补前拦截、补后预览就绪，审核后发布。正式 MP4 的 0.945–1.905 秒可见皮纹，“靠住”3.175–3.685 秒可见头肩贴靠。原完整两句的缺口记录仍有效。完整旁白与预览音轨的盲转写均相符；分句成片的“皮面”被识别为“平面”，已核对波形。剪辑师已观看正式成片，确认皮纹和靠住两处的声音、画面衔接均通过。[正式成片与抽帧核对](../../../docs/verification/ps838-live-acceptance.md#issue06-script4)
- 未做：整篇外部配音是连续录音，按行均分不是「这一句说了这么久」，因此该场景不按逐句取段判缺口，仍按公式镜头 + 动态补镜铺满（既有行为）。
