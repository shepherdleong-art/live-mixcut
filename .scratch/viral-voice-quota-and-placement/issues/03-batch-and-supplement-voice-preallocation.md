Status: ready-for-agent
Execution: resolved
Blocked by: 02 (单稿写文案按素材文件夹定位口播并放开抖音首尾限制)

# 03: 批量写脚本、追加生成与审脚本表补写按平台预分配口播名额

[所属规格](../spec.md)

**What to build:**
将按平台口播预分配规则完整接入批量「生成脚本」（含保留旧稿的追加模式、全新替换模式、中断后继续与单条失败重试）以及审脚本表「补写」全链路。启动写脚本或补写前，系统按每个平台独立统计可用口播镜头名额，先扣除当前批次未删除旧稿在同平台已占用的名额，再将剩余名额按「每条脚本最多 1 个」优先预分配给前 N 条脚本并随写作计划持久化：并发写作时各条只使用自己的预分配名额，绝不互相争抢；名额用完后的其余脚本自动转为纯配音文案正常生成，不再受口播镜头数量限制。对于抖音专用爆文模板，开头类、结尾类与未分类口播可直接预分配给任意抖音脚本，中段卖点口播仍只配给主卖点对照一致的脚本，并优先消费与主卖点精确匹配的口播。每条写完的脚本记录其实际占用的口播素材编号，剪辑师在审脚本表删除某条旧稿后，对应口播名额自动释放，后续追加生成或补写可再次优先领用；单条脚本写作失败后点击继续或重试，沿用原先预分配给自己的口播名额不串位。

## Acceptance criteria

- [x] 同平台有 M 个可用口播素材编号但批量生成 N 条脚本（N > M）时，前 M 条脚本各自拿到不同的 1 个预分配口播镜头，第 M+1 至第 N 条脚本显式以纯配音模式生成，全部 N 条脚本均可顺利完成且不报漏口播错误。
- [x] 同一批同时生成多个平台（例如抖音与小红书）且存在「全平台」或不限平台标注的口播镜头时，各平台独立计算并消费名额，全平台口播可在两个平台各分配 1 次，同一平台内严格不超过 1 次。
- [x] 抖音专用爆文模板在预分配时，开头类、结尾类与未分类口播不强绑单一主卖点即可优先分配给抖音脚本；中段卖点口播仅配给主卖点对照一致的抖音脚本，无匹配主卖点时不强塞给不相关脚本。
- [x] 在默认追加模式下再次点「生成脚本」，或在审脚本表点「补写」时，先扣除同平台未删除旧稿已占用的口播名额，只把剩余未用口播优先分给新脚本，名额用完后新脚本正常走纯配音。
- [x] 在审脚本表手动删除占用了某个口播镜头的旧稿后，再次追加生成或补写时，该口播名额自动释放并重新参与优先分配。
- [x] 批量写脚本并发执行时不会出现两条同平台脚本分配到同一个口播素材编号；某条脚本中途失败后点击「继续」或「单条重试」，仍沿用原计划项预分配的口播信息（或原纯配音身份）；历史旧运行（计划项无预分配字段）继续或重试仍向后兼容。
- [x] 整批冻结快照继续保留各平台完整可用口播台词清单，不影响审脚本表查看与跨平台判重口播豁免。
- [x] 通过现有批量写脚本运行与审脚本表补写测试接缝补齐端到端自动化测试（注入内存数据库与可控假文本模型，不调用真实收费模型），且类型检查与相关测试套件全部通过。

## Comments

2026-12-09 完成（实现分支 `t03-batch-voice-preallocation`，提交 `2952758`，合并 `2e13f61`；整理 `7fa6e42`）。

**实现要点**
- `copy-run.ts`：`ViralWritePlanItem.voiceOver?: ViralVoiceSlot | null`（有值＝分配；`null`＝明确纯配音；字段缺失＝旧运行）。新增 `preallocatePlanVoiceOvers`，在 `startViralWriteRun` 的**启动事务内**按平台 `buildPlatformVoiceSlots(冻结素材快照)` → `deductVoiceSlots` 扣掉同平台 `ready` 且 `deleted=0` 旧稿占用 → 按计划项顺序 `assignVoiceSlots`（每条最多 1 个）→ 写回 `templatePlanJson`。并发执行只读自己的计划项，不再争抢。
- `copy-run.ts`：`executeRun` 三态传 `voiceOverAssignment`（槽位 / `null` / 不传并回退冻结 `voLinesByPlatform`）；成功落库写 `notesJson.voiceOver`。
- `review-edit.ts`：`supplementViralCopies` 先按目标平台扣除当前运行未删除 `ready` 行的占用，再为每条补写逐条预分配，带 `voiceOverAssignment` 调 `writeViralCopy`，落库同样写 `notesJson.voiceOver`；用完走纯配音。
- `voice-quota.ts`：把「占用识别」与「抖音卖点口播匹配」收归模块导出（`voiceOccupationsOf` / `relatedDouyinVoiceLines` 口径），`copy-run.ts`、`review-edit.ts` 改为调用。
- 冻结快照 `voLines` / `voLinesByPlatform` / `materialSnapshot` 保持完整，不因某条没名额而删减。

**测试与验证**
- 新建 `scripts/viral-voice-preallocation.test.ts`（真 SQLite + 假模型端到端）：M<N 全部成功且后段纯配音、多平台共用全平台口播各 1 次、抖音中段匹配/开头结尾/未分类/不强塞、追加扣减与删稿释放、并发编号两两不同、失败重试与停止继续沿用原分配、旧运行兼容、补写扣减 + 用完纯配音 + 删稿释放。
- `run-tests`：`viral-voice-preallocation` / `viral-copy-run` / `viral-review-edit` / `viral-planner` / `viral-schedule` / `viral-review-confirm` / `viral-voice-quota` / `viral-copywriter` / `live-mixcut-script-handoff` 9/9 通过；`npx tsc --noEmit` 退出码 0；`npx eslint lib/live-mixcut/viral` 无输出。

**取舍（有意为之）**
- 「全新替换模式」不扣旧稿占用：replace 语义下旧稿不进入新运行，硬扣会白锁名额；两种模式都做预分配。
- 旧运行（计划项无 `voiceOver` 字段）成功时不写 `notesJson.voiceOver`：旧运行可能一行逐字引用多句口播，只记单句会少扣，保留正文逐字匹配兜底。
- `scripts/live-mixcut-script-handoff.test.ts` 的夹具与 3 处断言随新契约更新（每条只列分配的那一句、小红书公式由 `VO2` 变 `M1`、纯配音提示词文案），属于规格要求的行为变化，不是迁就实现。
