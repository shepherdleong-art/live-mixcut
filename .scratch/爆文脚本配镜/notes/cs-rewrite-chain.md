# creative studio 爆文改写：整条链、提示词、字数与预算

面向任务 **07（写文案：按爆文模板改写）**。规格依据：`.scratch/爆文脚本配镜/spec.md` 第 4 节（L165–177）、用户故事 16～36、40～69；架构约定：`.scratch/爆文脚本配镜/notes/ARCHITECTURE.md` 第 3～7 节。模板导入见 `cs-template-import.md`，卖点提取见 `cs-selling-points.md`。

## 0. 读取基准

- 源码：`/Users/liangpeijian/for-cc/creative-studio`，固定提交 **`25bbbe25`**；行号按该提交。`viral-templates.ts`/`runner.ts`/`generator.ts`/`llm-contract.ts`/`schema.ts` 在工作区 HEAD 有改动，行号会偏移，**以函数名为准**。
- 运行时不读 creative studio 的数据/配置/代码（规格 73）。本文只描述算法与提示词要点，不贴整段业务文案。
- 实测：`data/workbench.db` 里只有 6 条 `template_rewrite` 脚本，`targetChars` 全是 90（15 秒 × 6），`template-rewrite-v2` 3 条、`v3` 3 条；1 条 `expert` 文风、1 条 `grass`、4 条通用。**本功能按 4 字/秒重算，15 秒 = 60 字。**

## 1. 总览

一条文案 = 一条模板 = 一次 `runTemplateRewrite` 调用。步骤与真实链路（`generator.ts` `runTemplateRewrite` L778–1184）：

| # | 步骤 | 调用 | 输入 | 输出 | 必需 | 失败策略 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 卖点筛选 | 1 | 参考文案前 600 字 + 候选卖点（标题（详解）） | 白名单卖点 ID | 否（<2 条/参考文案 <20 字跳过） | 降级：保留全部合格卖点 |
| 2 | 文风分析 | 1（缓存命中 0） | 参考文案全文 | 风格 JSON | 否（<20 字跳过） | 降级：`null` + 用本地文风预设 |
| 3 | 首稿 | 1～2 | 白名单卖点、参考文案、结构、风格要求、目标字数、历史标题、同模板变体 | 标题+封面两行+分段正文+修改说明 | **是** | 2 次仍非法 → 这条失败 |
| 4 | 字数修正（1） | 0～1 | 当前稿 + 目标区间 | 修正稿 | 否（已在区间内跳过） | 失败 → 记 warning，保留原稿 |
| 5 | 去 AI 味 | 0～1 | 分段正文 | 全稿文本 | 否 | 失败/结构变了 → 保留原稿 + 降级标记 |
| 6 | 朗读顺畅检查 | 0～1 | 分段正文 + 封面主副标题 | 全稿文本（+可选副标题） | 否 | 失败/改动过大 → 保留原稿 + 降级标记 |
| 7 | 终检字数 | 0～1 | 当前稿 | 修正稿 | 否 | 同 4 |
| 8 | 结尾检查 | 0～1 | 当前稿 | 修正稿 | 否 | 修复失败/仍缺 → warning（本仓库建议改为失败，见 8.6） |
| 9 | 参考文案残留检查 | 0～1 | 参考文案 + 正文 | 修正稿 | **是** | 修一次仍 ≥12 字连续相同 → 这条失败 |
| 10 | 同模板变体判重 | 0～1 | 正文 + 同模板已生成变体 | 修正稿 | **是** | 修一次仍像 → 这条失败 |
| 11 | 修改说明 | 0～1 | 参考文案 + 终稿 + 卖点 | note | 否 | 失败 → `noteMissing=true` |
| 12 | （creative studio）标题修复 / 校验 / 保存 | 0～2 | 全稿 | 脚本行 | — | 标题不过 → 这条失败（本功能不阻断，见 9.3） |

最坏组合正好 **12 次**文本调用：筛选 1 + 文风 1 + 首稿 2 + 字数修正 1 + 去 AI 味 1 + 朗读 1 + 终检 1 + 结尾 1 + 残留 1 + 判重 1 + 说明 1。规格「上限定 12」就来自这里，不要再额外留 title repair 的额度。

## 2. 每一步的 I/O 与提示词要点

### 2.1 卖点筛选（`buildFilterRequest` L254–260，`parseFilterKeep` L266–275）

- 候选 = 运行前筛出的合格卖点（本仓库：勾选 ∧ 证据可用；有 06 结果时附「有无镜头」），格式 `标题（详解）`，先过 `sanitizeSellingPointText`（L162–175）剥掉免责声明整句（仅供参考/以实际为准/以实际 SKU 等，不是口播素材）。
- 触发条件：候选 ≥2 且 `refText.trim().length ≥ 20`；否则跳过并写 `filterDegraded` 原因（L800–807）。
- 提示词：system 一句角色；user 给「参考文案 + 候选卖点编号列表」，问「哪些与参考文案同品类方向 / 能对上核心卖点、人群、场景，可被直接替换来卖」，输出严格 JSON `{"keep":[编号]}`，按原始顺序，都不像输出 `[]`。
- 解析：非法/越界/重复编号剔除；`keep` 为空或解析失败 → **保留全部合格卖点**并写降级原因（不能因为筛选失手丢卖点）。
- 输出：`whitelistPointIds`。**一旦冻结，后续任何步骤不得改**（`template-rewrite-execution.ts` L102–105 有断言）。

### 2.2 文风：本地预设 + 模型分析（`template-rewrite.ts` L66–146、L190–213）

1. 本地预设（不调模型）：`detectTemplateStyle`（L77–104）对 `标题/名称/参考文案/结构摘要/品类` 做关键词计数 × 权重（hot 1.6、friend 1.5、expert 1.5、grass 1.3、feel 1.3），再叠加品类先验（3C/家电/数码 → expert +2.2；食品/日百/美妆 → friend +2.2）；最高分 ≥2 才采用，否则通用。5 个预设（L114–146）：激情叫卖 / 理性种草 / 情感共鸣 / 闺蜜安利 / 专家测评，各带 `role`（角色）、`guide`（写法约束）、`neg`（该文风禁止项）。
2. 模型分析（参考文案 ≥20 字才做）：问 6 个问题——说话感觉、最爱的开头词（3～5 个）、句长、钩子套路、结尾方式、绝对不用的词（2～3 个）；输出 `{"说话感觉","开头词":[],"句长","钩子套路","结尾方式","禁用词":[]}`。
3. 缓存：只缓存完整成功结果；失败/非法 → `styleAnalysis=null` + `styleDegraded`，用预设继续。
4. 生成 `styleGuide`（`styleGuideFromAnalysis` L222–242）：把分析结果转成写作约束，并强制加两段「铁律」：
   - 开头 3 秒铁律：贴出参考文案前 1～2 句，要求模仿句式/语气/钩子节奏，先立钩子再引产品，禁止铺垫客套；
   - 结尾模仿铁律：贴出末 1～2 句（`refClosingExcerpt` L216–219，≤80 字），要求模仿收束节奏，结尾段不得省，行动引导换成本家说法、不得照抄。

### 2.3 首稿（`buildDraftRequest` L302–321；解析 L370–481）

**请求拼装顺序（重要，约束靠后更有效）**：
1. system：角色「带货文案改写专家」+ 参考文案只是骨架（借鉴语气/节奏/钩子/结构，不是统一改写成痛点套路）+ 用我的卖点重新组织 + 禁止照抄成句 + 广告法。
2. user 开头任务句（把参考里讲它家产品的话换成讲我家）。
3. 严格输出格式：`{"title","coverTitleParts":{"primary","secondary"},"note","segments":[{"label","text","refs"}]}`；`label` 只填纯段名（不带【】）；`text` 只填口播正文；`refs` 填用到的卖点编号（1-based，至少一段非空）。
4. 字数要求：约 `targetChars`，明确区间 `min~max`，写完自己数一遍。
5. `TPL_GEN_HINT`（L152）：痛点只留 1～2 个、段落顺序严格照模板、卖点和人群全换本家、文末单独一段以【修改说明】开头（不计字数）。
6. 字数修正段：`fixHint` + 「当前稿件——在它基础上修正，保留合格内容与【段名】结构」+ 当前稿全文。
7. 我的产品卖点（编号列表，来自冻结白名单）。
8. 结构：`用 segments 的 label 标注纯段名；结构：钩子>痛点>卖点>逼单`（无结构字段时用 `TPL_FALLBACK_STRUCTURE` L155）。
9. 参考文案全文。
10. 创作主线（同模板第 N 个变体时给 `focusPointNumber`，让本条围绕一个主卖点写一个具体生活事件，其他卖点只作支撑，主副标题也围绕它）。
11. 同模板已生成变体列表（标题 + 前 500 字），要求钩子/开头两句/卖点组织顺序/措辞/结尾句式全部换一套。
12. 文风要求段（2.2 的 styleGuide）+ 「原文风格优先于文风预设」。
13. 已生成标题（避开）。
14. 广告法 + 文风预设 `guide`/`neg` + `TPL_NEG_HINT`。
15. 标题要求（`scriptTitleRequirements({requireCoverHook:true})` L230–242）：标题 4–16 字、封面主 4–12、副 4–10；标题必须写本方案具体卖点/场景，不能只写商品名；副标题只回答主标题提出的那一个问题；不得用型号、话题符号、序号。

**输出解析规则**：
- `label` 去掉外层【】；`text` 兼容 `narration`；`refs` 兼容 `sellingPointIds`；空 text 段丢弃。
- refs 按 1-based 映射到白名单，**越界立即失败**（`generated_script_out_of_package_ref`，L898–902），首稿重试一次。
- 清洗 AI 元注释段（字数统计/已修改/以上为…，`cleanMetaSegments` L398–409）；【修改说明】等段/尾注抽成 note、不混进正文（`extractScriptNote` L370–396）。
- 标题去掉《》""''「」；封面两行只留字符串。
- 两次都拿不到合法结构 → 这条失败。

### 2.4 字数修正（`fixLengthIfNeeded` L935–953）

- 口径：`cnOf(draft) = cnLen(标题) + Σ cnLen(正文)`，`cnLen` 只数中文字符（L41–43）；目标 `targetChars = 秒 × 6`（本功能改 ×4），区间 `[max(20, target*0.85), target*1.15]`（L50–55）。
- 不在区间 → 发一次「repair」：`fixHint` 明确「当前约 N 字，目标约 T 字（范围 min~max），请精简/扩写；只调篇幅，保留全部卖点和【段名】结构，不增删卖点」+ 当前稿全文（带标题/封面两行）。
- 失败 → `warnings` 记 `template_length_fix_skipped`，保留原稿（不阻断）。
- 首稿后一次、终检字数时再一次，最多 2 次。

### 2.5 去 AI 味（`buildHumanizeRequest` L328–334）

- 只发分段正文（`【段名】正文` 逐段），输出 `{"text":"改写后的完整文案（保留【段名】分段）"}`。
- 提示词 6 条：句首别重复；换掉「不仅…而且…/让您…/带来…体验」；长句（>15 字）拆短；加 1～2 个语气词（别多）；去无意义夸张词；结尾别用「赶紧/马上/现在就」，但 CTA 必须保留。
- 硬约束：保留全部卖点和 CTA，总字数与原文一致（±5 字），不扩写不加重复。
- 守卫（L964–979）：`parsePolishedText` 要求文本 ≥10 字且含【】；重解析后**段数必须与改前一致**，否则丢弃（「去 AI 味改变了段落结构，保留原稿」）；note 合并进 draft.note。

### 2.6 朗读顺畅检查（`buildSmoothCheckRequest` L336–344）

- 输入同上 + 封面两行；要求「出声朗读一遍，最小修改」：拆长句、书面词换口语（以便/从而/因此）、调别扭语序；保留【】分段、不增删卖点、每段内容一致、总字数 ±20 字；已经顺就原样返回。
- 额外核对封面主副标题是否围绕同一个问题：主标题不动，副标题只回答主标题，4–10 字，返回 `coverSecondary`（合格就原样返回）。
- 守卫（L999–1015）：段数一致 **且** 新旧正文长度差 ≤300 字才接受；否则「朗读检查改动过大，保留原稿」。
- 注意：300 的上限很松（creative studio 源实现如此），本功能可收紧到与提示词一致（±20 字），避免润色把口播句冲掉。

### 2.7 终检字数

润色可能微调篇幅，再跑一次 2.4（L1021–1022）。

### 2.8 结尾检查（`templateEndingMissing` L496–506）

- 本地判定：末段 label 命中 `逼单|催单|促单|结尾|收尾|CTA|引导|号召|行动|福利|购买|下单|上车|转化` → 合格；否则看末句是否命中 `链接|点[击下]|了解|看看|试试|挑选|比较|咨询|下单|拍下|入手|带回家|冲|上车`；都不中 → 缺失。
- 缺失时定向 repair：把参考文案结尾摘录（`refClosingExcerpt`）写进 fixHint，要求补一个模仿其句式/语气/收束节奏的结尾（换本家卖点说法、不照抄），保留现有段落结构、其他段不动。
- 修复后仍缺 → creative studio 只记 `template_ending_still_missing` warning；失败 → `template_ending_fix_skipped` warning。**规格 33 要求「最后一行是号召下单」，本仓库应升级为：修复一次仍缺 → 这条失败**（否则下游配镜最后一行不是 CTA，违反规格）。

### 2.9 参考文案残留检查（`findResidualRuns` L514–532）

- 归一化：只保留中文字符（去标点/字母/数字/空白）；在生成正文里滑窗取 12 字，若出现在参考文案里，扩展到最长命中段；返回所有命中片段（去重叠）。
- 有命中 → 一次定向 repair：fixHint 引用前 30 字，要求改成本家说法；修后仍残留 → `template_rewrite_residual_reference_text`，**这条失败**（硬门禁）。

### 2.10 同模板变体判重（`templateVariantsTooSimilar` L17–35；使用 L1060–1073）

- 归一化：去掉开头的「标题：…」行、去掉【】标记、NFKC、去空白标点、小写。
- 判重条件（任一）：完全相同；两边长度 ≥14 且**前 14 字相同**；LCS 长度 / 较短串长度 **≥ 0.72**。
- 命中 → 一次定向 repair（换具体事件、换主卖点，重写开头两句/卖点展开/结尾，不能只换标题或同义词）；仍重复 → `template_rewrite_duplicate_variant`，这条失败；修完还要再跑一次残留检查。
- 本功能规格 35 要求扩到**整批**（见 8.5）。

### 2.11 修改说明（`buildEnsureNoteRequest` L350–356）

- 首稿/修复稿里的 note 优先；为空才补一次：对比参考模板与终稿，输出 3～5 句——替换了哪些卖点/参数、人群换成什么、痛点精简到几个、保留了模板什么结构；输出 `{"note":"..."}`，去掉前缀。
- 失败或仍空 → `noteMissing=true`（不阻断）。
- 本仓库落 `live_mixcut_viral_scripts.notesJson`，**不进正文字数**。

### 2.12 组装与元数据（L1106–1183）

`content.templateRewrite` 快照必须记全：`version`、`entryId/revisionId/sourceTemplateId/scriptCode`、模板名/标题/品类/子类目、**完整 refText**、`structure`+`structureOrigin(source|fallback)`、`contentHash`、`stylePresetKey/Name`、`styleAnalysis`、`styleDegraded`、`whitelistPointIds`、`filterDegraded`、`targetChars`、`note/noteMissing`、`humanizeDegraded`、`smoothDegraded`；正文侧：`title/coverTitleParts`、`segments`（含 `sellingPointIdRefs`）、`fullScript`、字数/时长、`sellingPointUsage`。
本仓库对应列：`templateSnapshotJson`（含白名单/文风/字数/降级标记）、`title`、`coverTitleJson`、`bodyText`、`linesJson`、`notesJson`、`callCount`。

## 3. 提示词要点与负面词表

### 3.1 通用负面词表（`TPL_NEG_HINT` L149，必须照搬）

- 极限词/绝对化：最好、最佳、第一、唯一、顶级、极致、100%、零风险、根治、永久、绝对有效等；
- 虚假紧迫：仅此一天、最后一天、限时抢购、错过不再有、秒杀；
- 伪科学/无依据「专家说」；
- AI 套话：总而言之、综上所述、值得拥有、不容错过；
- **禁止把型号/货号念进口播**（字母数字组合），用「这款 / 这款产品的…」指代；
- 禁止详情页免责声明进正文：仅供参考、以实际为准、以实物为准、具体以实际 SKU 为准、数据有偏差等；
- 每段只讲一个卖点，严禁重复或注水。

文风预设专属禁止项（L120/126/132/138/144）：感叹号堆砌与「家人们冲」式空喊；形容词刷屏；硬广词/价格直给/命令式；书面腔/数据轰炸/官方话术；无依据对比/恐吓式营销/虚假参数。

### 3.2 生成侧附加约束（`TPL_GEN_HINT` L152）

痛点只留 1～2 个；段落顺序严格照模板；卖点、人群、场景、参数全部换本家；【修改说明】单独一段且不计字数。

### 3.3 写时看素材（**本功能新增，creative studio 没有**）

在首稿 prompt 的「我的产品卖点」之后追加：
- 本平台可用素材清单（按素材分组汇总画面内容；只给该平台能用的、有画面分析的、有编号的）；
- 全部口播台词（12 句左右，带序号）；
- 规矩：主卖点只从「有镜头」的卖点里挑（06 有结果时）；拍到但详情页没写的效果**只写动作不写结果/承诺**（例：写「钥匙刮一刮，你自己看」，不写「防刮」「不留痕」）；数字只用卖点原文里的，不推算；每条至少**逐字**写进一句口播台词，放在模板里意思最合适的位置（多半是开场钩子）。
- 口播台词是原片原声：写文案时逐字照抄，不要改字、不要加语气词。

## 4. 字数口径（creative studio → 本功能）

creative studio 有**两套**计数，别混：

| 用途 | 函数 | 口径 | 速率 |
| --- | --- | --- | --- |
| 写作目标 | `targetCharsForDuration` / `charBoundsForTarget` / `scriptCnLen`（`template-rewrite.ts` L41–60） | 标题 + 正文的**中文字符**（不含标点/空白/字母数字） | `TPL_DUR_WPS = 6` 字/秒，区间 ±15%，下限 20 |
| 配音时长估算 | `countScriptContentCharacters` / `estimateNarrationDurationSec`（`lib/script-duration-policy.ts` L20–31） | 字母+数字（`\p{L}\p{N}`） | `SCRIPT_CALIBRATED_CHARS_PER_SECOND = 4.2` |

这就是规格 18 说的坑：15 秒按 ×6 写 90 个中文字，按 4.2 字/秒实际约 21 秒（规格原话「配出来不会变成 22 秒」）。本功能：

- **写作目标**：`targetChars = round(目标秒数 × 4)`；区间 `[max(20, round(T×0.85)), round(T×1.15)]`。
- 平台默认目标时长：淘宝信息流 15、抖音 15、小红书 30、详情页 30（可改）。时长**不再走 15/20/30/45/60 白名单**（creative studio 的 `generation-contract.ts` L17–39 是那条限制）。
- **配音估算**：沿用 03 的 4.1 字/秒（issue 03 明确写「配音时长按每秒 4.1 字估」），用于审表/配镜的「会插补镜」判断，不参与写作目标。
- 两个常量分开命名（如 `COPY_CHARS_PER_SECOND = 4`、`NARRATION_CHARS_PER_SECOND = 4.1`），注释写清用途，避免下一个人又混。
- 示例（编造）：30 秒 → 120 字目标，区间 102～138；实际配音 120 字 / 4.1 ≈ 29.3 秒。

## 5. 调用预算与并发

- 机制（`request-budget.ts`）：调用前**原子占用**，失败/取消也算；三级闸门——每方案（`plan:N`）、标题修复（`plan:N:title`，2 次）、任务总额（`requestedCount × 每方案上限`）；计数持久化在任务行维度，恢复/重新领取不重置（L72–113）。
- purpose 枚举（L15–17）：`generate / repair / review / fallback / title_repair / filter / style / polish / note`。
- **creative studio 迁移实现把每方案上限默认设成 8**（`limits.ts` L83–85），低于源链路实测；源码注释里的 64 次出 6 条 = **约 10.7 次/条**（规格写「实测约 11 次」）。本功能按规格设 **12 次/条**，正好覆盖第 1 节的最坏组合。
- 并发：creative studio `generationConcurrency=2`（`limits.ts` L78），本功能同（并发 2）；一次最多 50 条（规格 21），creative studio 的 `SCRIPT_GENERATION_MAX_COUNT=6` 是它的产品上限，**不要照搬**。
- 超预算：`request_budget_exhausted` — 本功能按「这条失败、可重试」处理，不要整批中止。
- 预计调用次数：UI 用 `条数 × 11` 估算，开始前显示；实际 `callCount` 写运行记录与每条脚本行。

## 6. 缓存键与断点恢复

### 6.1 文风分析缓存（唯一跨运行缓存）

- creative studio：`(contentHash, model, promptVersion)` 三元组主键，只写完整成功结果（`viral-templates.ts` L350–384；表 `script_studio_viral_tpl_style_cache`，schema L419–426）。`contentHash` 是导入时对 `category+subCategory+name+title+refText+structureRaw+structureSummary` 拼接后 sha256（`catalog-import/viral-templates.ts` L140–148）；`promptVersion` 用 `TEMPLATE_REWRITE_VERSION`（当前 `template-rewrite-v3`）。
- 本仓库已建 `live_mixcut_viral_template_style_cache`，`UNIQUE(templateFingerprint, modelIdentityJson)`。建议：
  - `templateFingerprint` = 导入时算的内容指纹（不要用条目 id，重新导入会变）；
  - `modelIdentityJson = {"providerId","model","promptVersion":"viral-copy-v1"}`——**把提示词版本塞进 modelIdentity**，否则改了 prompt 会读到旧分析；
  - 只缓存成功结果；缓存 JSON 解析失败按未命中处理。
- 命中路径：`state.styleAnalysis===undefined` 且运行有 `providerModel` 才查；命中后清空 `styleDegraded`（`template-rewrite-execution.ts` L91–99）。注意 `null` 是「已分析但失败」的降级结果，**不能**当未命中再查一次。

### 6.2 断点恢复（运行内）

- 每条模板的中间态（`whitelistPointIds`、`filterDegraded`、`stylePresetKey/Name`、`styleAnalysis`、`styleDegraded`、`note`）存进 generate 阶段的 payload：`templateStates[planIndex]` + 模板计划指纹 + 执行身份（任务快照 + 提示词版本）（`template-rewrite-execution.ts` L44–56、L101–118）。
- 恢复校验：模板指纹必须一致；旧检查点只有指纹也可恢复；检查点里的白名单必须是当前合格卖点的子集，否则 `invalid_input`（L72–79）。
- 同一模板的多条变体用 promise 链**串行**（L85–139）；一条失败不毒化后面（L139）。
- 本仓库：可以简化到「副本级重试」（失败的 copy 整条重写，靠文风缓存省一次），也可以照 creative studio 存 `frozenJson.copyStates`；规格只要求「继续只补没写的」，副本级够用，建议先做副本级。

### 6.3 不缓存的东西

- 卖点筛选结果、首稿、润色结果、修改说明：不跨运行缓存，只作为运行内断点。
- 配镜排序、卖点对照：按 03/06 自己的缓存表，另算。

## 7. 失败处理矩阵（本仓库照此实现）

| 步骤 | 失败表现 | creative studio 行为 | 本功能 |
| --- | --- | --- | --- |
| 卖点筛选 | 调用失败/JSON 非法/keep 空 | 保留全部 + `filterDegraded` | 同（软） |
| 文风分析 | 调用失败/解析失败 | `styleAnalysis=null` + `styleDegraded`，用预设 | 同（软） |
| 首稿 | 非法结构/refs 越界/预算耗尽 | 重试 1 次；仍失败这条失败（预算耗尽直接失败） | 2 次后失败（硬） |
| 字数修正 | 调用失败/预算不足 | warning + 保留原稿 | 软，但终稿字数超区间要在审表标黄 |
| 去 AI 味 | 失败/无【】/段数变 | 保留原稿 + `humanizeDegraded` | 同（软） |
| 朗读检查 | 失败/段数变/长度差 >300 | 保留原稿 + `smoothDegraded` | 同（软，建议收紧到 ±20 字） |
| 结尾检查 | 修复失败或仍缺 | warning，仍保存 | **硬**：修一次仍缺 → 这条失败（规格 33） |
| 残留检查 | 修后仍 ≥12 字 | 抛错，这条失败 | 硬，同 |
| 判重 | 修后仍像 | 抛错，这条失败 | 硬，同；本功能还要和整批其他文案比 |
| 修改说明 | 失败/空 | `noteMissing=true` | 软，同 |
| 标题问题 | 长度/重复/型号/无依据事实 | 标题修复 2 次，仍不过这条失败 | **软**：只记录不进下游，不阻断（见 9.3） |
| 任务停止 | AbortError | 中断，已存脚本保留，可恢复 | 同：`write_runs.state='cancelled'`，继续只补未完成 |
| 单条失败 | 记录 message | 其他条继续，计数 partial | 同 |

## 8. 本仓库应改的地方（对照规格第 4 节）

代码归属见 `notes/ARCHITECTURE.md` 第 4 节：`lib/live-mixcut/viral/copywriter.ts`（纯提示词/解析/本地规则）、`lib/live-mixcut/viral/copy-run.ts`（运行编排）、`components/live-mixcut/viral/WriteScriptPanel.tsx`（界面）。

### 8.1 字数口径（规格 4.1 / 18）
- `targetCharsForDuration` 改 `秒 × 4`；`charBoundsForTarget` 保留 ±15% 与下限 20；
- 平台默认时长表放 `lib/live-mixcut/viral/platforms.ts`（02 已占这个文件，**和 02 协商加常量，不要另建**）：淘宝信息流 15、抖音 15、小红书 30、详情页 30，可被运行设置覆盖；
- 估算时长仍按 4.1 字/秒（与 03 一致）。

### 8.2 写时看素材（规格 4.2 / 22～32）
- 在首稿 prompt 里插入「本平台可用素材清单」（来自 02 的 `ViralMaterialItem[]`：按 `group` 汇总画面描述/卖点/动作，附编号与有效片段），只给当前平台能用的、有画面分析的、有编号的；
- 插入全部口播台词（02 的 `voLine`，去重后 12 句左右，带序号）；
- 插入四条规矩（主卖点只挑有镜头的；拍到未写效果只写动作；数字只用原文；至少逐字一句口播）；
- 06 的「卖点↔镜头数」结果可选：有就把「无镜头」卖点从主卖点候选里降权/排除，没有就不阻断（07 不依赖 06，规格 5 允许）。

### 8.3 口播台词保护（规格 4.3 / 29、30）
- 润色提示词加一句：「含口播台词的句子必须原样保留，不得改字、加字、换标点」；
- 本地兜底：润色前记录「每条 VO 句 + 它所在的段号」；润色后逐段检查——某段里 VO 句不再逐字出现时，用润色前的该段文本整体替换（不要只换一句，避免半句拼接读不顺）；若段数已变，整份润色结果丢弃（复用 2.5/2.6 的守卫）；
- 终检：全文必须至少逐字命中一句 VO（做归一化匹配：去空白/标点后 includes）；没有 → 定向重写一次，仍没有 → 这条失败（规格 29 是「每条至少一句」）。

### 8.4 切行（规格 4.4 / 32）
- 终稿后按句末标点（。！？!? 换行）切句；每句 >18 字时在**逗号处**再切，尽量均分，不硬切词；
- 逐行带上来源段的 `paragraph`：`钩子/开场→hook`、`痛点→pain`、`卖点/其他→selling_point`、`逼单/结尾/CTA→cta`，未知 label 保留原字符串（`ViralCopyLine.paragraph` 允许 string）；映射表在 `copywriter.ts` 里集中放一份；
- 行内引用 = 来源段的 `sellingPointIds`；行文本命中某句口播台词时 `isVoiceOver=true`、`voIndex` 记台词序号；
- 最后一行必须是 CTA：检查末行 `paragraph==='cta'` 或命中 CTA 句式（可复用 creative studio `templateEndingMissing` 的邀请词表，L496–497）；不满足 → 定向改结尾一次，仍不满足 → 失败。

### 8.5 整批判重（规格 4.5 / 34、35）
- 保留 `templateVariantsTooSimilar`（前 14 字 / LCS 72%）作为核心判据，但比较范围从「同模板变体」扩到**本批全部已成功的文案**；
- 口播台词豁免：先按句切，去掉「整句等于某句 VO（归一化后）」的句子再比较；整句完全相同（非 VO）也算重复；
- 命中 → 定向重写一次（提示词带上「本批已有文案」摘要，换事件/主卖点/开头/结尾）；仍命中 → 这条失败；
- 同模板多条时继续把 `siblingVariantTexts`（标题+前 500 字）喂给首稿，减少一次重写。

### 8.6 结尾与说法护栏（规格 4.6 / 36）
- 结尾：用 `templateEndingMissing` 式本地检查 + 定向修复；本功能按硬门禁（8.4），不要只 warning；
- 负面词表照搬第 3.1 节；已拍好的口播台词**不受「不念型号」约束**（VO 句里的型号照写），提示词里要写清这个例外；
- 不搬 creative studio 的 `cta-policy.ts` 语义审核（它只服务标准/痛点链路；template_rewrite 在 runner L285–297 明确 `endingStatus='not_required'`）。

### 8.7 预算与运行控制（规格 4.7 / 8）
- 每条 12 次、并发 2、一次最多 50 条；
- 运行记录写 `live_mixcut_viral_write_runs`：`settingsJson`（平台/条数/份数/时长/模型）、`frozenJson`（勾选卖点、模板计划、卖点库 revision、平台素材清单指纹）、`templatePlanJson`（每条 copy 的模板、平台、份数）、`countsJson`（成功/失败/调用）、`errorsJson`、`callCount`；
- 每条脚本行 `status: queued→writing→ready/failed`；`callCount` 按条累加；停止后已写好的保留；继续只补 queued/failed；
- 关闭应用：running 状态的运行在启动时标 `cancelled`，由用户点继续；
- 前置检查：可用素材都有画面分析、口播都有原声识别；缺了提示「先分析素材」并写明差几段；卖点至少勾一条；模板至少一条可用；
- 预计调用次数 `50 × 11` 上限展示，实际按 12 封顶。

### 8.8 缓存（规格 4 / 67）
- 只做文风分析缓存（6.1）；同模板同模型第二次写直接命中；
- 卖点筛选不跨运行缓存（它依赖本次勾选与模板）；若想省钱，可把「同模板+同卖点库指纹+同模型」的筛选结果也缓存，但会引入失效风险，规格没要求，先不做。

### 8.9 数据落点（规格第 10 节，表已建）
`live_mixcut_viral_scripts`：`templateSnapshotJson`（模板全文+白名单+文风+targetChars+降级标记）、`platform`、`copyIndex`（第几条文案）、`ordinal`（第几份）、`title`、`coverTitleJson`、`bodyText`、`linesJson`（`ViralCopyLine[]`）、`notesJson`（`{note, warnings:[{code,message}], degraded}`）、`callCount`、`status`、`errorMessage`。**不要新写一套给下游读的存储**；确认时按 ARCHITECTURE 第 3 节走 `createFormulaImportSession` + `confirmFormulaImportSession`。

## 9. 与 creative studio 的刻意差异（实施时别照抄）

1. **一条文案 ≠ 一条模板**：creative studio 一次运行 1～6 条、每条绑一个模板；本功能按平台×条数写，模板不够时同模板写变体（钩子/开头两句/主卖点/结尾都换）。
2. **平台**：creative studio 写死 `platform:'淘宝逛逛'`、时长走白名单；本功能平台由用户选，时长按平台默认。
3. **标题**：creative studio 有标题长度/去重/型号/事实门禁 + 2 次标题修复，失败这条不保存；本功能标题和封面只存不接包装，**不阻断**（只做长度提示，避免把好文案卡死在标题上）。
4. **结尾**：creative studio 只 warning；本功能硬门禁（规格 33）。
5. **判重**：creative studio 同模板内 72%/14 字 + 兄弟方案 0.82 包含式；本功能整批 72%/14 字 + 整句不重复，VO 豁免。
6. **预算**：creative studio 8/方案；本功能 12/条、50 条/运行、并发 2。
7. **字数**：6 字/秒 → 4 字/秒；写作与估算两套计数分开。
8. **素材与口播**：creative studio 完全不看素材、没有口播台词概念；本功能必须加（8.2/8.3）。

## 10. 给下游 03/08 的接口（按 ARCHITECTURE 第 4 节约定）

```ts
interface ViralCopyLine {            // 07 产出，03/08 消费
  index: number;                     // 行号，从 1 开始
  text: string;                      // 一行，约 18 字
  paragraph: 'hook' | 'pain' | 'selling_point' | 'cta' | string;
  sellingPointIds: string[];         // 来自来源段的 refs
  isVoiceOver: boolean;
  voIndex: number | null;            // 对应台词序号（02 的 VO 列表）
}
```

一条 AI 脚本行 = 一条文案的一个份次（文案相同、编号公式不同是两行）；第二步里每行固定 1 份。

## 11. 参考文件与行号索引（基线 25bbbe25）

| 主题 | 文件 | 关键位置 |
| --- | --- | --- |
| 版本/字数/相似度/常量 | `lib/script-studio/template-rewrite.ts` | L11–14、L17–35、L38–60 |
| 文风检测与预设 | 同上 | L66–146 |
| 负面词表/生成约束/结构 fallback | 同上 | L149–155 |
| 卖点净化 | 同上 | L162–175 |
| 文风分析请求/解析/风格段 | 同上 | L190–242 |
| 卖点筛选 | 同上 | L254–275 |
| 首稿请求 | 同上 | L282–321 |
| 去 AI 味/朗读请求 | 同上 | L328–344 |
| 修改说明请求 | 同上 | L350–356 |
| 响应解析（note/元注释/分段） | 同上 | L370–489 |
| 结尾检查/残留检查 | 同上 | L496–532 |
| 模板计划指纹/冻结解析 | 同上 | L541–574 |
| 链路主实现 | `lib/script-studio/generator.ts` | `runTemplateRewrite` L778–1184（筛选 L799–832、文风 L838–869、首稿 L871–931、字数 L935–953、去 AI 味 L955–983、朗读 L985–1019、终检 L1021–1022、结尾 L1024–1044、残留 L1046–1058、判重 L1060–1073、说明 L1075–1104、组装 L1106–1183） |
| 中间态/输入输出类型 | 同上 | L100–187 |
| 预算注入/标题修复 | 同上 | L716–735、L359–382 |
| 任务级执行会话/缓存/恢复 | `lib/script-studio/template-rewrite-execution.ts` | L27–143（恢复 L44–56、变体 L62–70、缓存 L91–99、持久化 L101–118、白名单守卫 L127–136） |
| 请求预算 | `lib/script-studio/request-budget.ts` | L15–17、L53–124 |
| 预算默认值 | `lib/script-studio/limits.ts` | L78、L83–85 |
| 校验/白名单 fail-closed/整批评重 | `lib/script-studio/validation.ts` | L31–55、L57–159、L167–198 |
| 标题策略 | `lib/script-studio/title-policy.ts` | L7–11、L69–84、L152–242 |
| CTA 策略（本功能不用） | `lib/script-studio/cta-policy.ts` | L18–49、L94–150；runner L285–297 说明 template_rewrite 不需要 |
| 源链路阶段/保存 | `lib/script-studio/runner.ts` | L863–899（合格卖点）、L1039–1076（plan 快照）、L1105–1256（generate/校验/保存） |
| 生成参数契约 | `lib/script-studio/generation-contract.ts` | L11–18、L41–70 |
| LLM 契约 | `lib/script-studio/llm-contract.ts` | L5–21 |
| 配音字数速率 | `lib/script-duration-policy.ts` | L9、L20–31 |
| 类型快照 | `lib/script-studio/types.ts` | L172–220、L222–305 |
| 模板推荐/缓存实现 | `lib/script-studio/viral-templates.ts` | L261–348（推荐）、L350–384（缓存）；HEAD 中行号 +44/+105 |
| 模板导入解析 | `lib/script-studio/catalog-import/viral-templates.ts` | L67–82（表头）、L120–138（判定）、L206–337（整本） |
