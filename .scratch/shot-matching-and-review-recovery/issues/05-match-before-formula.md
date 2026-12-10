Status: ready-for-agent
Execution: resolved

# 05 一次生成，先逐句配镜再定主镜头

## What to build

从日常使用的「生成」按钮启动，按本次勾选的文案先找相关实拍素材，得到有逐句依据的编号公式。

## Acceptance criteria

- [x] 一次点击锁定勾选脚本、份数、声音方式、设置和素材依据；只为勾选稿准备匹配，复用已有素材分析，以全文为上下文逐句找画面。相同有效依据可复用匹配，多份分别保存实际选择。
- [x] 每句候选带可见主体、细节或动作及原片有效区间，通过素材身份、平台、废片状态和声音保护检查。保留人工指定和已确认的顺序；指定原片已失效时提示缺口。
- [x] 在候选成立后才定主镜头和编号公式。合格镜头不存在时指明脚本、句子和缺少的画面；模型超时或无效返回显示匹配未完成，允许重试。两者均不能借用无关素材凑齐公式。
- [x] 从正式生成入口用 PS838 皮纹句回归：能选出可显示纹理的片段，后续预览可核对。移除全部合格片段后，系统指出该句缺口。只需对应素材的现有使用状态，不依赖新增废片按钮。

## Comments

- 2026-12-10 新增 `lib/live-mixcut/formula/line-matching.ts`（逐句配镜：提示词、解析、候选核验、同分次序选择）与 `line-match-store.ts`（新表 `live_mixcut_formula_line_matches`，带 `inputFingerprint`、模型身份、revision/CAS）。`createFormulaGenerationRequest` 在读库之前对新规矩（`formula-generation/2`）运行一次按稿匹配：输入是 `captureInput` 冻结的脚本全文、素材快照（说明 / 动作打点 / 有效区间 / 用途 / 平台 / 废片）与原声引用，同一文案的多个份次共享这一次句意判断、分别保存实际选片。
- 2026-12-10 候选核验：素材身份与来源可用、平台标注、废片状态、有效片段；动作句要求候选看到的动作时段与当前可取片段有交集且够约 1 秒；口播句要求原声引用完整、受保护台词在可取区间内。不合格候选留在结果里并写 `rejectedReason`，不参与选择；整片描述有「后仰/坐下」但动作打点不在有效片段里时不能被选中。
- 2026-12-10 先候选后公式：编号公式来自每句匹配结果（按句序），缺口句保留槽位、`logicalCode=''`；不再走「本批用得最少 / 相邻编号 / 任意全景」兜底。`selection-v2.ts` 只用匹配结果里的 `assetId` 核验文件，有缺口时 `status:'needs_attention'` 并带 `lineGaps`，不再按编号轮换换文件。
- 2026-12-10 导入公式与人工顺序：导入脚本表一行一个编号时保留原编号顺序，只在同编号的文件里选；AI 脚本的旧编号不当硬指定，交给这次生成重新匹配。按句人工指定与按编号固定主片优先，指定原片失效就是缺口（`formulaLineManualChoices` / `resolveFormulaLineMatches`）。
- 2026-12-10 匹配未完成与重试：模型未配置、超时或无效返回重试一次仍失败 → 受影响句 `match_failed`，`progress.ts` 显示「匹配未完成（可重试）」并给 `retryMatching`；新增 `POST .../formula/outputs/[planId]/matching/retry` 只重跑这一条，保留已定句位、人工决定和其他条，重复点击/迟到旧结果由 revision/CAS 拒绝。同稿、同素材依据、同模型的判断按 `inputFingerprint` 复用，不重复调模型。
- 证据（PS838 皮纹句等价）：`scripts/live-mixcut-line-matching.test.ts` 用「皮面纹理近景」与「空沙发全景」两个真实 mp4 断言讲皮纹的句子选到纹理素材并带建议取段；把纹理素材设为废片后该句变缺口且 `missing` 写「缺少能看清『皮面纹理』的画面」；动作句只有打点在有效片段内的素材当选（不在片段内的 M40 被拒并留原因）；模型候选为空则该句缺口不填无关镜头；模型两次失败 → `match_failed` + 可重试；人工按句指定失效 → 缺口；同请求标识不重复调模型，重试幂等且迟到旧版本被 CAS 拒绝。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-line-matching.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-selection.test.ts scripts/live-mixcut-judgment.test.ts scripts/live-mixcut-scheduling.test.ts scripts/live-mixcut-script-line-shots.test.ts scripts/live-mixcut-voice-pipeline.test.ts scripts/live-mixcut-placement-boundary-acceptance.test.ts` 全部通过；`npx tsc --noEmit` 通过。
- 2026-12-10 真片验收：PS838 素材已到位，用公司网关 DeepSeek 从真实「生成」入口跑三条句子，5.1 秒出结果——皮纹句 → `M24`（`IMG_1026.MP4`，1.00–3.28 秒，靠垫皮面纹理近景）；倚靠句 → `M39`（`IMG_1041.MP4`，3.76–5.00 秒，动作 3.75 秒坐下 → 4.50 秒靠到靠背）；显大句 → `M12`（`IMG_1014.MP4`，1.00–4.20 秒，空沙发客厅全景）。三条都带主体/细节/动作与合格候选。跑通真片时修掉两个既有缺陷（Luna 粗定位输出预算写死 8192 截断推理模型、证据帧只认完整帧号不认序号），已补回归用例。详见 `docs/verification/ps838-live-acceptance.md`。
- 未做/兼容：本改动之前的旧 V2 请求没有匹配记录，会显示「匹配未完成，请重试匹配」，需按条重试一次；旧规矩（`formula-generation/1`）仍走原 `timeline.ts` 链，不受影响。
