Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 02: 单稿写文案按素材文件夹定位口播并放开抖音首尾限制

[所属规格](../spec.md)

**What to build:**
建立爆文写脚本共用的口播名额池与位置分类纯计算规则，直接复用素材库现有的 8 个素材文件夹映射为「适合开头 / 适合中段 / 适合结尾 / 位置不限」（口播开头、钩子开头、痛点开头、氛围开头→适合开头；卖点过程验证、体验过程验证→适合中段；促销结尾、氛围结尾→适合结尾；未分类→位置不限），供写脚本与预分配共用。同时升级单稿写文案能力：支持显式接收「预分配的 1 个口播镜头」或显式接收「无口播名额（纯配音模式）」。拿到预分配口播时，模型会收到对应的素材文件夹位置指导并优先将该句口播台词放在对应位置；拿到无口播名额时，单稿直接写纯配音文案，不再触发漏口播硬门禁或浪费局部修补，且禁止擅自偷用本平台其他口播台词。对于抖音专用爆文模板，解除“一刀切禁止口播放开头/结尾”的硬限制：开头类口播可直接用于第 1 段开场（不再与开场提示词矛盾），结尾类口播可直接用于最后一段结尾，未分类口播按语义自然放置，仅保持「不偷用未分配口播、单条最多引用 1 句且不重复」的约束。

## Acceptance criteria

- [x] 共享纯计算模块能按平台过滤可用口播镜头并按素材编号去重构建确定性的平台名额列表，能将 8 类素材文件夹准确映射为开头、中段、结尾或位置不限，并支持扣除同平台未删除旧稿已占用的名额（优先按已保存的预分配素材编号扣减，缺编号时按文本归一化匹配扣减）与按规则为单条脚本预分配至多 1 个口播镜头。
- [x] 单稿写文案接收显式预分配的口播镜头时，发给模型的口播清单和原声参考包含该口播的素材文件夹与位置提示，且仅要求逐字保留这一句预分配的口播台词；若首稿漏写该句，仍走既有单次局部修补补回。
- [x] 单稿写文案显式接收“无口播名额”时，提示词按纯配音文案生成，不再列出必填口播台词，不会触发漏口播失败或修补，且不会允许模型把本平台其他口播台词擅自写进正文。
- [x] 抖音专用爆文模板在分配到开头类口播镜头时，提示词与校验均允许该口播台词直接出现在第 1 段开头（且段落说明不再要求“开头必须用配音写新钩子”）；分配到结尾类或未分类口播镜头时，允许出现在最后一段结尾或最合适段落，不再被硬判不合格。
- [x] 抖音专用爆文模板未分配口播（或未传入允许口播）时，若模型擅自写入本平台已有口播台词，仍会被校验拦截并重取；单条脚本重复出现口播台词超过 1 次仍被拦截。
- [x] 未显式传入预分配字段的旧调用方式保持向后兼容；单稿同批判重继续以本平台全部已知口播台词做豁免，避免跨平台合法复用同一句全平台口播被误判雷同。
- [x] 通过现有单稿写文案测试接缝补齐自动化测试（使用可控假文本模型，仅断言对外可观察行为），且类型检查与相关测试套件全部通过。

## Comments

2026-12-09 完成（实现分支 `t02-voice-placement-copywriter`，提交 `df284c2`，合并 `c294233`，结尾类放行修正 `c2d4a98`）。

**实现要点**
- 新建 `lib/live-mixcut/viral/voice-quota.ts`（纯计算：不读库、不调模型、不碰文件）。导出 `ViralVoicePlacement`、`voicePlacementLabel`、`voiceSlotPlacementOf`、`normalizeVoiceOverLine`、`ViralVoiceSlot`、`buildPlatformVoiceSlots`、`ViralVoiceOccupation`、`deductVoiceSlots`、`ViralVoiceCandidate`、`assignVoiceSlots`。位置映射复用 `formula/material-placement.ts` 的 `FORMULA_OPENING_FOLDERS` / `FORMULA_ENDING_FOLDERS`，过程验证两类→中段，空/未分类→不限，多文件夹按 开头>结尾>中段>不限。
- `copywriter.ts`：`ViralCopyInput.voiceOverAssignment?: ViralVoiceSlot | null` 三态（有值 / `null` 纯配音 / `undefined` 向后兼容）；`voiceOverLines`、`voiceOverReference` 透传 `folders` + `placement` + 位置标签；有预分配时 `hardRules` 只要求这一句、漏写仍走一次局部修补；`null` 时不列必填口播、不触发 `vo_missing`，并新增 `vo_unauthorized` 硬门禁拦「擅自写进本平台其他口播台词」（截止台词来源 = 素材清单口播台词 ∪ 调用方冻结的 `voLines`）。
- 抖音：`fitsDouyinVoice` 改为按位置放行（开头类可第 1 段、结尾类可最后一段、显式预分配不受首尾限制），保留「未分配口播一律拦」「整篇最多 1 句且不重复」；`segmentRule` 与 `materialRules` 删掉「开头用配音写新的钩子」改成位置指导，并写明素材文件夹是软偏好、段内靠后不判废。
- 同批判重豁免仍以本平台全部已知口播台词为口径；`VIRAL_COPY_PROMPT_VERSION → viral-copy-v7`。

**测试与验证**
- 新建 `scripts/viral-voice-quota.test.ts`（位置映射、平台名额建池/扣减、抖音分配优先级），扩充 `scripts/viral-copywriter.test.ts`（第 14～24 组：预分配、纯配音、抖音首尾放行、未分配与重复仍被拦、向后兼容、结尾类放末段非末句），`scripts/viral-copy-run.test.ts` 只改提示词版本断言一行。
- `run-tests`：`viral-voice-quota` / `viral-copywriter` / `viral-copy-run` / `viral-planner` / `viral-schedule` / `viral-review-confirm` / `viral-review-edit` 7/7。
- `npx tsc --noEmit` 退出码 0；`npx eslint lib/live-mixcut/viral` 无输出。

**合并时修正的一处回归**：`fitsDouyinVoice` 初版把结尾类放行条件写成「必须是最后一段末句」，比改动前更严（会把结尾口播放末段倒数第二句判废），与规格「素材文件夹位置是软偏好、不因末段倒数第二句判废」冲突；已改为「落在最后一段即合规」并补测试第 24 组（该用例在修正前失败、修正后通过）。
