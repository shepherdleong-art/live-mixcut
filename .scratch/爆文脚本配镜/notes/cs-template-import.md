# creative studio 爆文模板导入与推荐：列名、判定与打分

面向任务 **04（爆文模板库：导入、查看、停用、按品类挑）**。规格依据：`.scratch/爆文脚本配镜/spec.md` 第 3 节、用户故事 11～15；运行侧用法（文风缓存、模板快照）见 `cs-rewrite-chain.md`。

## 0. 读取基准

- 源码：`/Users/liangpeijian/for-cc/creative-studio`，固定提交 **`25bbbe25`**，行号按该提交。
- 只读参考库：`data/workbench.db` 的 `script_studio_viral_tpl_*` 四张表；本文只记字段形状与聚合数字，**没有抄任何真实模板文案**。
- 结论先给：用户现有 xlsx（「种草爆文库_模板文案_按类目」）实测 **每版 380 行 → 376 可用、3 不可用、1 待检查**，与规格验收一致；主表「全部模板」贡献 380 条，没有走分类表合并。

## 1. 列名映射（`catalog-import/viral-templates.ts` L67–82）

表头**按语义匹配，不按列号**；同一语义可以有多个别名（大小写/空格归一后精确比较）：

| 语义 key | 表头候选 | 必填 | 落库字段（本仓库 v10） |
| --- | --- | --- | --- |
| `scriptCode` | 脚本编号 | 否 | 建议 v11 加 `scriptCode`（规格 04 明确要识别这列） |
| `category` | 类目 | 否（但表头要认得，否则 `hits` 可能不够） | `category` |
| `subCategory` | 子类目、**子类** | 否 | `subCategory` |
| `name` | 模板名称、**名称** | 否 | `name` |
| `title` | 标题 | 否 | `title` |
| `refText` | 参考文案、**文案** | **是** | `refText` |
| `structureRaw` | 结构拆解 | 否 | 与摘要合并成 `structureText`，原始值可丢 |
| `structureSummary` | 结构摘要 | 否 | `structureSummary` |
| `assetType` | 素材类型 | 否 | 只进原始列（建议 v11 加 `rawColumnsJson` 或丢） |
| `useCount` | 使用次数 | 否 | 同上；**不是播放/成交，不做效果排名** |
| `itemId` | 逛逛ID、逛逛 Id、逛逛id | 否 | 同上 |
| `itemUrl` | 商品链接 | 否 | 同上 |
| `templateId` | 模板ID、模板 Id、模板id | **是** | `sourceTemplateId` |
| `visibility` | 是否私有 | 否 | 同上 |

表头识别（`findHeaderColumns` L84–105）：
- 只看前 **5 行**；一行里匹配到 ≥5 个已知表头，且**同时有 `refText` 与 `templateId`** 才算表头行；
- 比较前做 NFKC + 去所有空白，因此「逛逛 Id」「子类 」都能识别；
- 找不到可用表头的工作表直接跳过；一本工作簿一个可用工作表都没有 → 报 `viral_template_sheet_missing`、`canActivate=false`。

## 2. 工作表选择与行解析（`parseViralTemplateWorkbook` L206–337）

### 2.1 主表优先
- 固定主表名 **`全部模板`**（`VIRAL_TEMPLATE_MAIN_SHEET` L19）。
- 有主表：只解析主表，`sheetCounts={'全部模板': n}`、`mergedCategorySheets=false`（现有表就是这种）。
- 无主表：合并所有可解析的分类表，按 `sourceTemplateId`（缺 ID 时按内容哈希）去重，`mergedCategorySheets=true` 并记 `main_sheet_missing` 提示。**分类表是同一批记录的分类副本，不能导成双倍条目。**

### 2.2 行规则（`parseSheetEntries` L150–200）
- 跳过表头行及之前的行；**无模板 ID 且无参考文案的整行空白视为分隔行跳过**。
- `structure = structureRaw || structureSummary || '钩子>痛点>卖点>逼单'`（fallback 常量 L20）；`structureOrigin = source | fallback`。
- `scriptCode` 归一化 NFKC + 小写后存原始列。
- `contentHash = sha256(category+subCategory+name+title+refText+structureRaw+structureSummary)`（L140–148）——**同模板在重新导入后的稳定身份，也是文风分析缓存的键**（见 `cs-rewrite-chain.md` 6.1）。
- 行号 `sourceRow` 保留，用于报错定位与 `UNIQUE(libraryId, sourceRow)`。

### 2.3 缺 ID / 重复 / 空文案（L252–301）
- 缺模板 ID：生成 `content:<contentHash 前 16 位>` 作为 `sourceTemplateId`，并逐行 + 汇总记 issue，不静默造身份。
- 同 ID 重复：保留首行，记 `duplicate_template_id`。
- 不同 ID 但参考文案归一化后完全相同：**只提示、两条都保留**（`duplicate_text`），没有身份依据不合并。
- 参考文案为空（trim 后）：强制 `unusable` +「参考文案为空，无法用于改写」。

### 2.4 脚本编号校验（L303–312）
- `normalizeProductionCode(code,'J')`：小写后必须匹配 `^j[1-9][0-9]{0,5}$`（`lib/media-core/production-codes.ts` L14–17）。
- 非法 → `invalid_script_code`；重复 → `duplicate_script_code`。
- 有这两类 issue 时 **`canActivate=false`**（导入被拒），其余 issue 只提示。

## 3. 状态判定（`classifyEntry` L120–138）

状态三档：`usable` / `unusable` / `review`（本仓库 v10 枚举叫 `needs_check`）。

判定顺序（先用整段归一化，再用「正文部分」）：
1. 整段参考文案归一化（NFKC、去空白、小写）后**完全命中占位词表** → `unusable`「参考文案为占位内容（无有效文案）」。
   占位词表（L116，完整匹配才算，避免误伤「无障碍设计」这类正常词）：`测试文本、测试、test、无、暂无、占位、todo、待定、na、n/a`。
2. 取正文：若参考文案里有 `正文：` / `正文:` 前缀，取其后内容；否则整段就是正文（`viralTemplateBodyText` L108–113）。
3. 正文去标点空白小写后为空，或命中占位词表 → `unusable`「参考文案正文为占位内容（无有效正文）」。
4. 正文去标点后长度 ≤8 且字符种类 ≤2（如「哎耶耶耶」）→ `unusable`「参考文案正文为语气词占位（无有效信息）」。
5. 正文命中叠音拟声词 `/[呜喔哈嘿哼呐]{2,}/` → `review`「正文疑似歌词/背景音内容，待人工检查」。
6. 其余 → `usable`。

设计取向（注释 L14–16 写明）：**不按长度一刀切删短文案**（有效画面字幕可以很短）；只有明显占位/无信息才拦，疑似歌词进人工检查。

## 4. 导入报告（`ViralTemplateImportReport` L49–60）

| 字段 | 含义 | 现有表实测 |
| --- | --- | --- |
| `totalRows` | 去重后条目数 | 380 |
| `validRows` | usable 数 | 376 |
| `mergedModelCount` | 恒 0（历史字段） | 0 |
| `issues[]` | `{code,message}` 列表 | 4 条（3 条 `entry_unusable` + 1 条 `entry_review`） |
| `canActivate` | `entries>0 && 无 invalid/duplicate script code` | true |
| `sheetCounts` | 每表贡献条目数 | `{全部模板: 380}` |
| `statusCounts` | `{usable,unusable,review}` | `{376, 3, 1}` |
| `mergedCategorySheets` | 是否走了分类表合并 | false |

整本导入：同一份文件 sha256 已存在 → 直接返回该修订、`created=false`（幂等，`viral-templates.ts` L112–117）；内容变了才发新修订、切 `currentRevisionId`、旧修订只读保留（L119–151）。本仓库 v10 的 `live_mixcut_viral_template_libraries` 有 `revision UNIQUE` + `sourceFingerprint`，照这个语义：**同指纹不新增版本，内容变化才 +1**。

## 5. 数据形状（只读实测，无真实内容）

`script_studio_viral_tpl_entries`（最新修订，380 行）：

| 维度 | 取值 |
| --- | --- |
| 参考文案开头 | 379/380 以「标题：」开头；0 条含「正文：」前缀 |
| 参考文案长度 | <50 字 7 条；50–99 字 50；100–199 字 301；200–299 字 21；300+ 字 1 |
| 结构字段 | 结构拆解 **0 条**有值；结构摘要 159 条有值 → `structureOrigin`：source 159、fallback 221 |
| 空字段 | 空标题 1、空子类目 31、空名称 0 |
| 脚本编号 | 全部 `J+数字` 形状（解析时转小写再校验） |
| 原始列 | `scriptCode/assetType/useCount/itemId/itemUrl/visibility` 各 380 条 |
| 类目分布（可用/总数） | 床 131/131、沙发 99/101、柜类 59/59、餐桌椅 34/35、书桌椅 21/21、其他 15/16、床垫 9/9、茶几 8/8 |
| 沙发子类目 | 真皮沙发 20、沙发床 13、电动沙发 12、实木沙发 12、未填 11、布艺沙发 8、单人沙发 8、皮艺 5、躺椅/懒人沙发/功能沙发各 3、布艺 2、实木 1 |

其他表：`script_studio_viral_tpl_libraries` 1 行；`..._revisions` 2 行（均为 380 行、`canActivate=1`、4 条 issue）；`..._style_cache` 9 行（2 个模型、3 个 prompt 版本）。这正是「模板库 380 条、沙发 99 条可用、真皮沙发 20 条」的来源。

## 6. 自动挑模板：creative studio 的打分（`viral-templates.ts` L261–348）

> 注意：`template-catalog.ts` 是**另一套**知识目录推荐（框架/文案钩子/画面钩子），规格不搬；爆文模板推荐在同一文件 `viral-templates.ts` 里的 `recommendViralTemplates`。

- 候选池：当前修订里 `status='usable'` 的条目（`listViralTemplateEntries` L202–230，最多 500）。本仓库还要排除 `disabled=1`。
- 可解释分词 `tokenizeForViralTemplateMatch`（L286–300）：
  - 连续中文 run：长度 ≤6 时整体入 token；长度 >2 时再取所有 2～4 字滑窗；
  - 数字+单位 token：`\d+(\.\d+)?\s?(cm|mm|m|米|厘米|度|升|斤|瓦|w|W|%)`，去空格。
- 卖点侧 token 集 = 勾选卖点的「标题+详解」全部 token 并集。
- 模板侧文本窗口（L302–305）：`name + title + refText 前 200 字 + structureSummary`（与「筛选用参考文案前 600 字」是两个独立口径）。
- 打分（L318–342）：
  1. **类目匹配** `+10`（`productCategory.includes(entryCategory) || entryCategory.includes(productCategory)`；`expandBeyondCategory=true` 时只 `+2`）；
  2. **子类目相关** `+4`（子类目出现在任一卖点文本里，或 `productCategory` 含子类目）；
  3. **关键词命中** `+2 × 命中数`，封顶 `+10`；
  4. 得分 >0 才入榜；按分数降序，**同分按条目 id 升序**（稳定排序）；默认返回 12 条（上限 50）。
- 每条推荐带 `reasons[]`（同类目/子类目相关/命中卖点关键词前 6 个），UI 直接展示，**不编造爆款概率**。

## 7. 本仓库建议的分层挑选（规格 04 要求「同子类目优先，不够再扩到同类目」）

creative studio 只做加权排序，没有显式分层；本仓库按规格补一层：

```
输入：productCategory（如「沙发」）、productSubCategory（如「真皮沙发」，可空）、
      勾选卖点的 标题+详解、需要几条文案 N、模板库当前 revision
候选：revision 内 status='usable' && disabled=0
第 1 层：子类目匹配（归一化后互相包含）
第 2 层：类目匹配
第 3 层：keywordScore > 0
第 4 层：其余 usable（兜底，按 sourceRow 升序，UI 注明「未命中品类/关键词」）
每层内：score = 10*类目 + 4*子类目 + min(10, 2*关键词命中)
       同分按 contentFingerprint/sourceRow 升序（稳定、可复现）
选取：先一层一层取，每层内每条模板只用一次；
      层内取完还不够 N 条 → 允许同模板重复（写变体，变体差异见 cs-rewrite-chain.md 8.5）
输出：[{entryId, score, reasons, tier}]，UI 显示理由与「同子类目/同类目/关键词」来源
```

补充规则：
- 品类/子类目来源优先级：用户手选 > 卖点库 `reportJson.productCategory`（视觉提取的自由文本，可能为空）> 从模板类目反推（只在 UI 提示，不自动猜）。
- 子类目为空（现有表有 31 条空子类目）时按类目层处理，不丢。
- `needs_check` 不自动挑，但列表里可见、可被用户手动启用（改 status/取消停用）。
- 一次运行最多 50 条文案；模板 99 条可用时同模板基本不会重复。

## 8. 本仓库落地清单（任务 04）

1. `lib/live-mixcut/viral/template-import.ts`：xlsx 读取 + 表头识别 + 行解析 + 状态判定 + 报告；`lib/live-mixcut/viral/templates.ts`：版本读写、列表/筛选/搜索、停用、推荐打分、文风缓存（缓存键见 `cs-rewrite-chain.md` 6.1）。
   - **不要另写 xlsx 读取**：复用 `lib/live-mixcut/formula/workbook.ts` 的 ExcelJS 加载/单元格取值/预检结构，以及 `lib/live-mixcut/formula/workbook-budget.ts` 的 ZIP 预算校验（`FORMULA_WORKBOOK_LIMITS`：10 MiB、解压 100 MiB、2000 个 ZIP 条目、10000 行、50 列；creative studio 是 32 MiB，按本仓库更严的来）。
   - `formula/workbook-fields.ts` 的字段表是「脚本导入」专用，**不要往里塞模板列**；在 `template-import.ts` 里另建一份本文件的别名表。
2. API：`app/api/viral-templates/**`（导入预览、确认导入、列表、停用、推荐）。
3. 设置页 `components/settings/ViralTemplateSettings.tsx` + `app/settings/page.tsx` 加一节：导入、报告、按类目筛选、搜索、停用、版本切换。
4. 表：直接用 v10 四张表。**04 预留 v11**，建议只加两列：`scriptCode TEXT NOT NULL DEFAULT ''`、`contentFingerprint TEXT`（或 `rawColumnsJson TEXT`）；其余原始列如果 UI 不展示就不要加。`structureText` 存 `structureRaw||structureSummary||fallback`，`structureSummary` 存摘要，`status` 用 `usable/unusable/needs_check`。
5. 测试 `scripts/viral-templates.test.ts` + 小 xlsx 夹具：列名别名（子类/名称/文案）、无主表合并去重、缺 ID 生成、占位/空/语气词→不可用、拟声词→待检查、脚本编号非法/重复→拒导入、同文件重复导入不新增版本、停用后不进推荐、分层挑选顺序（子类目→类目→关键词）。
6. 生产浏览器：导入→看报告→列表筛选→停用→刷新回读→版本切换。

## 9. 参考文件与行号索引（基线 25bbbe25）

| 主题 | 文件 | 位置 |
| --- | --- | --- |
| 表头常量与别名 | `lib/script-studio/catalog-import/viral-templates.ts` | L67–82 |
| 表头识别 | 同上 | L84–105 |
| 正文提取 | 同上 | L108–113 |
| 占位/歌词词表 | 同上 | L116–118 |
| 状态判定 | 同上 | L120–138 |
| 内容哈希 | 同上 | L140–148 |
| 行解析 | 同上 | L150–200 |
| 整本解析/合并/去重/校验 | 同上 | L206–337 |
| 单元格归一 | `lib/script-studio/catalog-import/normalize.ts` | L7–26 |
| 工作簿读取/合并单元格/有效值 | `lib/script-studio/catalog-import/workbook.ts` | L42–110 |
| xlsx 魔数与大小上限 | `lib/script-studio/catalog-import/index.ts` | L26–33（上限来自 limits.ts `maxCatalogImportBytes`=32 MiB） |
| 导入/版本/幂等 | `lib/script-studio/viral-templates.ts` | L88–152 |
| 列表/搜索/状态调整 | 同上 | L160–259 |
| 推荐打分 | 同上 | L261–348 |
| 文风缓存读写 | 同上 | L350–384 |
| 建表 | `lib/script-studio/schema.ts` | L370–428 |
| 脚本编号规则 | `lib/media-core/production-codes.ts` | L14–17 |
