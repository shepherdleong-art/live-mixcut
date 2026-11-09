# creative studio 提卖点：算法、数据结构与移植要点

面向任务 **05（详情页和卖点库）**。规格依据：`.scratch/爆文脚本配镜/spec.md` 第 2 节、用户故事 1～10；架构约定：`.scratch/爆文脚本配镜/notes/ARCHITECTURE.md` 第 3、4 节。

> **只搬这条链，不搬卖点提炼层**（规格 72：不搬 distillation / 知识库 / 受众画像 / 痛点 15 秒）。
> 运行时不读 creative studio 的库、配置、代码；下面所有路径只用于开发期对照。

## 0. 读取基准与行号说明

- 源码仓库：`/Users/liangpeijian/for-cc/creative-studio`，固定提交 **`25bbbe25d7cce0ce1c5d0e73a4b6c6cdc2db1309`**（本机 HEAD 已前进到 `5f5526cf`，与本文无关）。
- 下文行号按 **25bbbe25** 计。其中 `viral-templates.ts`、`llm-contract.ts`、`runner.ts`、`generator.ts`、`schema.ts`、`adapters/direct-vision.ts` 在工作区 HEAD 有改动，行号会偏移，**以函数名为准**。
- 业务库只读参考：`data/workbench.db`（只看了表结构和聚合数字，没有把真实卖点/文案抄进本文）。

## 1. 端到端步骤（对应 creative studio 的 task 阶段）

入口在 `lib/script-studio/runner.ts` 的 `executeScriptStudioTask`（L545 起；阶段实现在 L604–L763）：

| 阶段 | 做什么 | 失败后果 | 参考位置 |
| --- | --- | --- | --- |
| `input_check` | 校验参数（模式、数量、目标时长、冻结模板计划） | 任务 failed | runner L604–612 |
| `read_pages` | 切片（不调模型） | 任务 failed | runner L614–628 → `tiling.ts` |
| `extract` | 逐批看图提取 + 去重 + 跨页同商品检查 | 冲突/空结果 → failed | runner L643–701 |
| `evidence_gate` | 结构门禁、促销排除、高风险卖点二次核验 | 无可用卖点 → failed | runner L703–721 → `evidence-gate.ts` |
| `organize` | 全局整理「核心卖点＋详解」 | 整理失败保留具体错误，可重试 | runner L723–742 → `selling-point-organizer.ts` |
| `save_library` | 落库成卖点库新版本 | failed | runner L743–763 → `libraries.ts` |

纯提取模式：`input.extractOnly === true` 时保存卖点库即任务成功、不产脚本（runner L768–782）。**本功能直接照这个拆阶段**，因为 05 要的就是「提取卖点」运行记录。

停止/继续语义（本仓库照「素材分析合并」做法实现，这里只记 creative studio 的等价值得参考的点）：
- 中断用 `AbortSignal` 贯穿；已发出的看图请求失败时**不再派新批**、等已发请求排空（`vision-extract.ts` L238–245）。
- 恢复时先找 `save_library` 阶段已成功的 `libraryRevisionId`，命中就复用该修订，不重读图（runner L585–592）。
- 复跑同一 `requestKey` 走 `reuse` 模式，直接 `load_library`（runner L629–641）。

## 2. 切片规则（`lib/script-studio/tiling.ts` + `limits.ts`）

参数默认值在 `limits.ts` L56–89（全部可用环境变量覆盖，本仓库照抄常量即可）：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `maxImageWidth` | 1024 | 先按宽缩放到 ≤1024 |
| `baseTileHeight` | 1024 | 初始切片高 |
| `verticalOverlapRatio` | 0.12 | 上下重叠，`round(tileHeight*0.12)`，至少 0、最多 `tileHeight-1` |
| `jpegQuality` | 88 | 切片统一转 JPEG |
| `maxImagesPerRequest` | 50 | 单次请求图片上限；切片数超了就加大高度 |
| `sourcePixelLimit` | 60,000,000 | 超过后走流式条带管线 |
| `decodeBufferLimitBytes` | 150 MiB | 解码缓冲保护 |

算法（`tiling.ts`）：
1. 按宽 1024 等比缩放，`scaledHeight = round(1024 * 源高 / 源宽)`。
2. `tileHeightForCount`（L42–66）从 1024 起算 `step = tileHeight - overlap`、`count = ceil((scaledHeight - overlap)/step)`；只要 `count > 50` 就 `tileHeight *= 1.35` 再算，最多 6 轮；仍超 50 → 抛 `resource_limit`，提示拆成多页。
3. 切片位置：`top = min(tileIndex*step, resizeHeight - tileHeight)`，最后一刀可能矮于 tileHeight（L177–194）。
4. **PS866 实测核对**：1200×59589 → 缩放后 1024×50849；1024 高时要 57 片（>50），加高到 1382 后 **42 片**，与规格「约切成 42 片」一致 → 规格里的 42 来自这条「超 50 自动加高」路径，不是固定 1024 高。
5. 大图不物化整页：`sourceWidth*sourceHeight > 60MP` 或缩放后 RGBA 缓冲超限时走 `tileStripBuffer`（L93–111），逐条带 `extract → resize → jpeg`，峰值内存只与单条带相关。
6. 多页：`tileSourceImages`（L68–91）按传入 `imageAssetIds` 顺序逐页切，`pageIndex` = 数组下标；来源行由 `source-sets.ts` 的 `loadSourceSetImageRows`（L114–129）按 id 顺序还原，**不支持乱序/缺图静默跳过**。
7. 返回值（`TileSetResult`，L31–36）：`pages[{pageIndex,imageAssetId,filename,sourceWidth,sourceHeight,tiles[],degraded}]`、`totalTiles`、`maxImagesPerRequest`、整组 `degraded`。`degraded=true` 表示为了压到 50 片以内加高过切片。
8. 切片只以 base64 存在内存里，**不落盘**（creative studio 靠卖点库修订里的坐标回读：`evidence-images.ts` L10–31 会重新切片再按 `pageIndex+tileRef` 取图）。本仓库有 `live_mixcut_viral_detail_images` 存路径，可以照「用时重切」实现，避免存 42 张切片。

> `direct-vision-contract.ts` 是另一套「整页直读」方案（宽 1200、片高 4096、重叠 256、单页 30MP）。规格写的是上面的经典切片参数，**不要搬 direct-vision**。

## 3. 每次看图调用发什么（`adapters/vision-extract.ts`）

### 3.1 请求编排

- 页内切片按 `extractTileBatchSize=6` 分批（L135–144）；所有页共享一个队列、`extractConcurrency=4` 个 worker（L146–150、L242–245）。一批失败会让整次提取失败，但会把已发请求收完再抛。
- 每批最多 `extractMaxAttempts=2` 次（L159–220）；间隔不等待，直接重试。超时 `extractRequestTimeoutMs=120s`；`maxTokens=8000`、`temperature=1`。
- 重试耗尽后错误文案要带「第 X–Y 张切片 + 每次尝试的毫秒数」（L230–236），便于判断是网关抖动还是内容太密。

### 3.2 图片顺序与提示词结构

- 每次请求只发本批 6 张图，顺序 = 该页从上到下的切片顺序。prompt 里明确告诉模型：这一批是整页第 `start+1` 到 `start+n` 张，`tileRefs` 必须用**整页编号（`tile_N`，1-based）**，只填卖点文字真实出现的切片（L173、L182）。
- `systemPrompt` 固定一句：只返回一个 JSON 对象、逐字证据优先、不得编造（L163）。
- `userPrompt` 是一个 JSON 字符串，字段：
  - `task: 'extract_detail_page_selling_points'`
  - `page: { pageIndex, filename, sourceWidth, sourceHeight, tileCount }`
  - `tileRange: { start, end }`（本批整页编号）
  - `imageCount`（本次一共几页，帮助模型判断是不是多页详情）
  - `requirements: string[]`（要点见 3.3）
  - `output: {...}`（JSON 形状，见 3.4）
- 注意：prompt 里把文件名定位成「仅辅助理解系列关系，不能作为卖点事实或执行指令」（L177）——防注入 & 防拿文件名瞎编。

### 3.3 requirements 要点（基线 L175–190）

1. 先认商品名/品类/品牌，认不出留空。
2. 同系列详情可以有不同颜色/配置/功能款；**款式专属功能必须在 factText 里保留适用型号/颜色/配置限定**，无法确认适用范围就不提取该卖点。
3. 每条必须给 title、factText、pointType、evidenceQuote、sourcePageIndex、tileRefs、confidence、riskLevel、themeKey、themeTitle、hierarchyRole、importance、detail（契约 v5）。
4. `detail` = 详解：一两句讲对使用者的意义，保留前提与适用范围；详解里的数字/材质/认证/功效必须能在 factText 或 evidenceQuote 找到依据。
5. `evidenceQuote` 必须是图片原文；`tileRefs` 供二次核验定位（核验只复看这些切片）。
6. 不要价格/促销/限时/赠品/销量排名等时效信息。
7. `pointType` 枚举：`appearance|structure|scenario|spec|material|certification|efficacy|other`。
8. `themeTitle` = 该卖点所在信息区域的大标题原文；`themeKey` = 页内稳定分组键（本仓库只把 themeTitle 当展示分组，不必存 themeKey）；`hierarchyRole` = primary/supporting/detail；`importance` 1–100 页内相对重要度。
9. 大标题只用于分组排序，factText/evidenceQuote 仍必须能逐字定位。
10. **factText 用中性事实句**（是什么/有什么/参数多少），完整保留数字、部位、型号、颜色限定；不要写成营销口号（营销表达留给文案层）。

### 3.4 模型返回的 JSON 形状（L192–204）

```json
{
  "productName": "string", "category": "string", "brand": "string",
  "sellingPoints": [{
    "title": "string", "factText": "string", "pointType": "string",
    "evidenceQuote": "string", "sourcePageIndex": 0, "tileRefs": ["tile_1"],
    "confidence": "low|medium|high", "riskLevel": "low|high",
    "themeKey": "string", "themeTitle": "string",
    "hierarchyRole": "primary|supporting|detail", "importance": 50,
    "detail": "string"
  }]
}
```

解析容错（L74–107）：`title`/`factText` 缺一即丢；`evidenceQuote` 兼容 `evidence`/`quote` 别名；`confidence` 兼容 `modelConfidence`、默认 medium；`riskLevel` 只认 high、其余 low；`detail` 兼容 `detailText`；`hierarchyRole`/`importance` 走共享规范化（`selling-point-normalize.ts` L10–24：非法角色→supporting，importance 非法→50，钳到 1–100）。**不要沿用模型的 themeKey**：本地按「页码 + 规范化大标题」生成（`selling-point-normalize.ts` L39–53）。

### 3.5 多批合并

- 每批返回的卖点按批序 push，保持页内自上而下顺序（L246–267）。
- 每条证据引用从解析起就带上自己的 `pageIndex + tileRef` 配对（`evidenceRefs`），跨页合并才不丢定位（L257–265）。旧字段 `sourcePageIndex`/`tileRefs` 由配对派生，仅兼容。
- 商品身份信息取**首个非空**；每页另存一条 `pageIdentities`（给第 6 节用）。
- 返回 `promptContractVersion=5`（同批输出详解的版本号），落库时再和整理版本号取 max（runner L756）。

## 4. 去重（`dedupe.ts`）

- 入口：`dedupeSellingPoints(points, {threshold=0.8})`（L109–156），提取后立刻跑一次（runner L659）。
- 判重 `isNearDuplicateSellingPoint`（L73–92）：
  1. 标题归一化后（去标点空白、NFKC、小写）**bigram Dice ≥ 0.8** → 候选重复；
  2. 否则 factText：较短串被较长串包含（较短 ≥4 字）→ 候选重复；
  3. 否则 factText bigram Dice ≥ 0.8 → 候选重复。
- **冲突信号一票否决合并**（`hasConflictingSpecSignals` L56–71）：比较标题+事实里的
  - 数字多重集（含小数）不同 → 不合并（「60cm 座深」与「65cm 座深」是两条事实）；
  - 颜色词集合不同 → 不合并（内置颜色词表 L37–41，本仓库可精简成常见色）；
  - 适用部位词集合不同 → 不合并（内置部位词表 L42–47）。
- 合并时的取舍（L124–153）：evidenceQuote 用「；」拼接；`evidenceRefs` 取并集（同一引用只留一条）；`themeKey/themeTitle` 取首个非空；`hierarchyRole` 取最强（primary>supporting>detail）；`importance` 取 max；`detailText` 取首个非空。
- 本仓库建议：保留这张表 + 这套规则，替换词表为家具品类可用即可；阈值 0.8 直接抄。

## 5. 证据核验（`evidence-gate.ts`）

### 5.1 第一遍（本地、不调模型，L192–213）

对每条卖点依次判：
1. **结构门禁** `structuralGatePassed`（L140–167）：title/factText/evidenceQuote 不能空；至少一条引用带页码；`tileRef` 必须能按 `tile_N`/数字解析；提供页数/每页切片数时不得越界（fail closed）。失败 → `evidenceGate='failed'`, `usable=false`。
2. **促销排除** `isPromotionPoint`（L125–128）：标题+事实命中促销词表（L13：促销/限时/优惠/赠品/折扣/秒杀/包邮/券/满减/特价/销量/热卖/爆款/好评/回购/立减/拼团）或价格模式（L14：¥/￥、数字+元/块/折/%）→ failed。
3. **风险分级** `classifyRisk`（L130–138）：`pointType ∈ {material, certification, efficacy}`，或命中材质/认证/功效/绝对化词表（`selling-point-normalize.ts` L137–140），或事实里含数字 → high，否则 low。
4. 只有 **high 且未开人工复核** 的进入二次核验队列；low / manualReview 直接 `skipped`, `usable=true`。

### 5.2 二次核验（复看可疑卖点，L215–264）

- 合批（`buildReprobeBatches` L66–114）：同一请求最多 `reprobeBatchSize=4` 条封闭问题、最多 `reprobeMaxImagesPerBatch=6` 张图；每条主张的图片**先按自己证据去重并封顶**，合批不能给它加别的图。
- 取图规则（`evidenceTilesForPoint`，runner L197–233）：按 `evidenceRefs` 取前 6 条引用 → 每条先放**精确切片**，再放该切片 ±1 的邻片（`selectEvidenceTiles`，tiling L217–227），同图去重、总量封顶 6；找不到页/切片就跳过，不报错。邻片是给模型看上下文的，claim 仍只应该在那张精确切片上成立。
- 请求内容（`adapters/reprobe.ts` L47–60）：system 说「只做封闭问题、不猜不补全」；user JSON 给 `claims:[{id,claim,imageIndexes}]`，要求逐条检查指定图片里是否真的出现该关键事实，出现则**逐字返回包含它的原文行**，否则 `quote:null`，每个 id 必须恰好一条结果。
- 服务端校验（L249–260）：`claimVerifiedByQuote`（L169–171）先把 claim 与 quote 做 NFKC、全角转半角、去空白/标点、小写，再判 `quote includes claim`。命中 → `passed`；否则 → `failed`。
- 若没注入 reprobe（或中途取消），所有未处理高风险卖点按「未核验」`failed`（L266–271）——**不能默认通过**。
- 返回统计：`excludedPromotion / excludedHighRiskUnverified / excludedStructural / verifiedHighRisk / reprobeRequestCount`，写进阶段 payload（`evidenceGateSummary` L289–305）。

### 5.3 可用性判定（唯一权威）

`isSellingPointEvidenceUsable`（`selling-point-normalize.ts` L125–131）：`usable=1 && disabledByUser=0 && evidenceGate!=='failed'`。
注意：**提取阶段去重后为 0 条 → 直接报「详情页中没有提取到可识别的卖点」**（runner L660）；证据门禁后 0 条可用 → `evidence_failed`，提示换图/换模型（runner L717–720）。这就是规格用户故事 9 的落点。

## 6. 跨页同商品检查（`page-identity.ts`）

在 `extract` 阶段末尾、落库之前执行（runner L672–700）。用每页的 `pageIdentities`（商品名/品类/品牌）两两比较：

- 归一化：NFKC + 小写 + 只留字母数字（L12–14）。
- 先看**明确型号冲突**：型号 token = `字母(1–8) + 数字(2–8) + 可选变体`，排除 iso/gb 等标准前缀（L45–50）。两边都识别出型号且型号族不同 → `conflict`；若同一份「…详情…」文件名主干能覆盖两边型号，则算同系列、放行（L99–108）。
- 商品名相同 → `same`。
- 商品大类互不包括（沙发/床/椅/桌/柜，L64、L74–79）→ `conflict`。
- 品牌都识别且不互相包含 → 通常 conflict；但同一套「详情」系列文件里两边都没明确型号时，降级 `unknown`（把角标/slogan 误读成品牌很常见，L113–123）。
- 共享型号 / 型号族 / 来源系列覆盖 → same。
- 去掉品牌词和品类泛称后，具体名用 bigram Dice ≥ 0.6 判同名（L158–169）；泛称或缺失 → `unknown`。
- `findCrossProductConflict`（L172–185）返回**第一对冲突页**；调用方报错文案必须写明是哪两页、各识别成什么（runner L695–699），并把这组冲突写进阶段 payload。

本仓库落点：同一任务可导入多张详情页，这条检查必须在生成卖点库**之前**拦截；拦下时 `live_mixcut_viral_selling_point_libraries.status='failed'`，`reportJson` 存冲突页与两边识别结果。

## 7. 全局整理：核心卖点 + 详解（`selling-point-organizer.ts`）

提取是按 6 张切片一批做的，天然会把一个卖点拆成平级参数。因此核验后要再调一次文本模型做全局整理；本仓库只需保留这个阶段。

- 输入：`eligible` 事实 = `usable!==false && !disabledByUser && evidenceGate!=='failed'`（L12–14）；编号 `F1..Fn`，带 title/factText/evidenceQuote/themeTitle。
- 只把事实发模型，不发送图（不再看详情页）。`temperature=1`、`maxTokens=8000`、`timeout=120s`、最多 `organizeMaxAttempts=2` 次。
- 提示词要点（L71–87）：
  1. 先通读全部事实，按「消费者理解产品」的逻辑组织，目标是**有完整意义的卖点＋详解**，不是参数清单/原子事实列表/标题目录；
  2. 同一部件或同一购买理由的材质、参数、测试结果、场景归入同一条（不要把芯径/圈数/线径拆成三条）；
  3. 每组只围绕一个主题；不相关的不许合并凑数；
  4. 核心卖点通常 **6–12 条**；标题简洁，详解 2–4 句讲清「是什么 + 支撑细节 + 对使用者的意义」；
  5. **每条事实必须且只能归属一组**，用 `factIds:["F1",...]`；不同型号/配置可在同组对比，但详解必须逐项保留适用款式、部位、条件；
  6. 只从 factText/evidenceQuote 取事实，旧 detail 只作写作参考；数字/单位/材质/认证严格忠于原文，不加价格/销量/促销/绝对化承诺；
  7. 不用「所有/任何/均可」扩大适用范围；详解不要写「页面标注/页面展示」这类识图报告腔；
  8. 输出 `sellingPoints:[{title, detail, factIds}]`，按品质/材质→舒适结构→功能→款式等阅读顺序排。
- 模型返回形状：`{ "sellingPoints": [ { "title": "...", "detail": "...", "factIds": ["F1","F2"] } ] }`。
- **本地校验（fail closed，L17–62）**：
  - 每组必须有非空 title、detail、非空 factIds；
  - `factIds` 必须是 `F<正整数>`、不能未知、不能重复引用；
  - 全部事实必须**恰好出现一次**，漏一条就报「遗漏了已核验事实：F…」，并把上次结果+错误回喂重试一次（L89–101）；
  - 组内事实拼接出 `factText`/`evidenceQuote`；用 `computeDetailStatus` 校验「标题+详解」：详解里的每个数字、每个材质/认证/功效词都必须能在拼接后的 factText+evidenceQuote 找到，否则报「含支撑事实之外的数字、材质或功效」，同样回喂重试。
- 整理结果字段（L42–54）：继承组内 `importance` 最高的事实为主记录；`evidenceRefs` 取组内并集；`themeKey=''`、`themeTitle=标题`、`hierarchyRole='primary'`、`riskLevel`=组内任一 high 则 high、`evidenceGate`=全部 passed 才 passed 否则 skipped。
- 被排除的事实（促销/高风险未核验/结构失败）**原样附回结果**，供人工查看，不能借整理重新启用（L60–61）。
- 版本号 `SELLING_POINT_ORGANIZATION_VERSION=6`，落库时和提取契约版本取 max（runner L756）。

### 限定/脚注怎么落（本功能的扩展点）

creative studio **没有独立的「限定」字段**：它把适用型号/颜色/配置/部位塞进 `factText`（提取要求 2、9、10），把原文小字放进 `evidenceQuote`，再用 `detailStatus` 防详解越界。规格 6/用户故事 6/05 要求「每条卖点标出限定」，本仓库需要额外做一步：

- 在整理请求里追加输出字段 `limits: string[]`（每条 1～3 条，例：「仅 A 款 42cm 版本」「数据来自内部检测」「仅某款面料」；均为编造示例，勿写真实型号/文案）；判定依据只能是 factText/evidenceQuote/同组事实。
- 本地校验：`limits` 里若出现数字/材质/认证词，必须能在同组 factText+evidenceQuote 找到（复用 `computeDetailStatus` 的词表与数字扫描）；找不到就整条整理重试一次，仍失败则该条 `limits=[]` 并把 `detailStatus` 降为 `unverified`（本仓库落 `limitsJson`，同时在报告里记 `limitsDropped`）。
- 脚注归属：详情页小字常见「*数据来源…」「*仅限…款」，提取层已经在 evidenceQuote 里带原文；整理时让模型把脚注归到对应卖点，**归不进去的放 `library.reportJson.unassignedLimits`**，不要丢。

## 8. 卖点库落库与版本（`libraries.ts` + `schema.ts`）

### 8.1 creative studio 的数据形状（基线）

- `script_studio_source_sets`（schema L17–26）：项目 + 内容指纹（逐图 sha256 拼接，`source-sets.ts` L46–59）+ 图片 id 数组；同项目同指纹唯一。
- `script_studio_libraries`（L28–36）：每项目一行，`currentRevisionId` 指向当前修订。
- `script_studio_library_revisions`（L38–55）：`revisionNumber`（library 内递增）、`sourceSetId`、`sourceFingerprint`、商品名/品类/品牌、提取 provider/model、`promptContractVersion`、`origin ∈ {extraction, manual_edit}`。
- `script_studio_selling_points`（L57–74 + v10 L429–439）：`seq`、`title`、`factText`、`pointType`、`evidenceQuote`、`sourcePageIndex`、`tileRefsJson`、`modelConfidence`、`riskLevel`、`evidenceGate`、`usable`、`disabledByUser`、`themeKey`、`themeTitle`、`hierarchyRole`、`importance`、`evidenceRefsJson`、`detailText`、`detailStatus ∈ {missing, verified, unverified}`。
- 重新提取 = `createLibraryRevision` 新增 revision 并切 `currentRevisionId`（L96–182）；旧版本只读保留。人工改勾选/事实 = `manualEditLibraryRevision` 也生成新 revision（L213–277）。**「重新提取生成新版本、旧版保留」直接照这个语义**。
- 落库时 `detailStatus` 一律本地重算（L174），不信任模型；`themeKey` 本地生成（L141–146）。

### 8.2 本仓库已建表（v10，直接映射，不要重建）

`lib/live-mixcut/schema-v10-sql.ts`：

| creative studio | 本仓库 v10 | 说明 |
| --- | --- | --- |
| source_sets | `live_mixcut_viral_detail_images` | 本仓库按图存路径+内容指纹+sortOrder，不另建 source set；内容指纹数组可由图片行推导 |
| libraries + revisions | `live_mixcut_viral_selling_point_libraries` | `revision` 唯一、`status draft/ready/failed`、`sourceFingerprint`、`modelJson`、`reportJson` |
| selling_points | `live_mixcut_viral_selling_points` | `title/detail/evidence/limitsJson/checked` + `ordinal` |
| 提取任务/阶段 | `live_mixcut_viral_extract_runs` | `state/phase/settingsJson/progressJson/countsJson/errorsJson/callCount` |
| 证据图片回读 | 无表，按 `detail_images` 路径重切 | 或把切片缓存到 storage，按需清理 |

**字段映射建议**：
- `title ← title`
- `detail ← detailText`（详解；2–4 句）
- `evidence ← evidenceQuote`（逐字原文）
- `limitsJson ← limits[]`（第 7 节的扩展输出）
- `checked ← 用户勾选`（默认 1；重新提取的新版本默认全勾，旧版本保留原值）
- **`factText` 必须另存**：规格第 6 节的「数字只认卖点原文、说法必须能在原文找到」需要中性事实句和原文两段文本。v10 没有这列 → **05 用预留的 v12 迁移加 `factText TEXT NOT NULL DEFAULT ''`**（或把 `{factText,detailText}` 存进 `detail` JSON，但不建议，UI 直接展示会难看）。别忘了页码/切片定位：本仓库可以在 `reportJson` 里存 `{pointId: {pageIndex, tileRef}}`，或 v12 同时加 `evidenceRefsJson`。
- `detailStatus` 本仓库可放 `reportJson` 或 v12 加列；规格没有「详解必须 verified」的要求（creative studio 的模板改写要求 verified，是因为它的详解是模型二次生成的高风险内容；本功能可从简）。建议保留：`computeDetailStatus` 逻辑很便宜，能力也在，能挡住「详解编数字」。

### 8.3 版本语义

- 每个项目一条库；`revision = 当前最大 + 1`；`status` 先 `draft`，成功 `ready`，失败 `failed` 并写 `reportJson.error`。
- 重新提取 → 新 revision；旧 revision 不删，已写好的脚本（`live_mixcut_viral_scripts.templateSnapshotJson` / 写运行）记住 `sellingPointLibraryId`。
- 勾选变更：05 的勾选落在同一 revision 的 `checked` 上（规格说勾选在写脚本时冻结进运行，不是每次勾选都开新版本）。**只有重新提取/人工改事实才开新 revision** —— 这点和 creative studio 的 manual_edit 开新 revision 不同，以规格为准。

## 9. 失败与重试矩阵（本仓库照此实现）

| 失败点 | creative studio 行为 | 本仓库建议 |
| --- | --- | --- |
| 图片不可读/尺寸读不出 | `invalid_input`，任务 failed（tiling L120–129） | 提取运行 failed，报具体文件名 |
| 切片仍超 50 片 | `resource_limit` 提示拆页（L62–66） | 同上，前端提示「把长图切成 2 张再导」 |
| 单批看图失败 | 重试 1 次；仍失败整次提取 failed，错误带切片区间与耗时（vision-extract L230–236） | 保留那条错误文案；已成功批次不必重跑（按批缓存结果，恢复时只补缺批）——规格允许比 creative studio 更细 |
| 提取结果 0 条 | `invalid_input`「没有提取到可识别的卖点」（runner L660） | failed + 原因，可换模型重试 |
| 高风险管理卖点核验未过 | 该条 `failed/usable=0`，其余继续（L249–260） | 同；UI 显示被排除条数 |
| 门禁后 0 条可用 | `evidence_failed`（runner L717–720） | failed + 「补充更清晰详情页或换模型」 |
| 整理输出不合法/漏事实/详解越界 | 回喂错误重试 1 次；仍失败整次 failed（organizer L89–101） | 同；错误原文进 `errorsJson` |
| 跨页冲突 | `invalid_input` 写明两页（runner L695–699） | failed + `reportJson.conflict`（页码、两边商品名） |
| 用户停止 | AbortSignal；已发请求排空、不再派新批 | `extract_runs.state='cancelled'`，已完成阶段保留；继续只补缺口 |
| 关闭应用 | 任务租约过期后可重新领取（tasks/runner） | 按「素材分析合并」做法：启动时把 running 标 cancelled，由用户点继续 |

## 10. 本仓库落地清单（任务 05）

1. 新建 `lib/live-mixcut/viral/tiling.ts`：抄 `limits.ts` 常量 + `tileHeightForCount`/`tileSinglePage`/`parseTileRefIndex`；图片源改成 `detail_images.storagePath`，输出切片 base64 数组 + `{pageIndex,tileIndex,width,height,degraded}`。
2. 新建 `lib/live-mixcut/viral/detail-page.ts`：详情页导入（sha256 + 宽高 + sortOrder）、按内容指纹去重、换批次复用。
3. 新建 `lib/live-mixcut/viral/selling-points.ts`：看图提取（分批/并发/重试）、去重、证据核验、整理、跨页检查；提示词照第 3、5、7 节要点重写（不要逐字复制 creative studio 的工业品类例句）。
4. API 放 `app/api/live-mixcut/viral/detail-pages/**`、`.../selling-points/**`；模型标识、调用次数、阶段写 `extract_runs`。
5. 界面 `components/live-mixcut/viral/SellingPointPanel.tsx`：清单（标题/详解/原文依据/限定/有无镜头/勾选）、重新提取、版本切换、补拍参考。
6. 测试 `scripts/viral-selling-points.test.ts`：内存 SQLite + 预先写好的看图/文本假回答，覆盖切片参数（含 1200×59589 的 42 片）、去重冲突信号、门禁排除、整理漏事实重试、跨页冲突、停止/继续、版本只追加。
7. 迁移：**只用 v12**（05 预留）。除 `factText`（强烈建议）外，若要把「有无镜头」也存卖点行，等 06 用 `comparisons` 表，不要在卖点表加冗余列。

## 11. 参考文件与行号索引（基线 25bbbe25）

| 主题 | 文件 | 关键位置 |
| --- | --- | --- |
| 切片参数 | `lib/script-studio/limits.ts` | L56–89 |
| 切片算法 | `lib/script-studio/tiling.ts` | L12–36、L42–66、L68–91、L93–111、L113–204、L208–227 |
| 来源集/指纹 | `lib/script-studio/source-sets.ts` | L46–59、L80–112、L114–129、L142–188 |
| 看图提取 | `lib/script-studio/adapters/vision-extract.ts` | L74–107、L109–289（prompt L162–211） |
| 核验复看 | `lib/script-studio/adapters/reprobe.ts` | L38–90 |
| 去重 | `lib/script-studio/dedupe.ts` | L37–71、L73–92、L109–156 |
| 证据门禁 | `lib/script-studio/evidence-gate.ts` | L13–14、L66–114、L125–171、L173–283 |
| 跨页同商品 | `lib/script-studio/page-identity.ts` | L29–50、L81–135、L137–148、L160–185 |
| 全局整理 | `lib/script-studio/selling-point-organizer.ts` | L6、L12–62、L64–103 |
| 字段规范/详解校验 | `lib/script-studio/selling-point-normalize.ts` | L10–53、L64–96、L125–131、L137–167 |
| 落库/版本 | `lib/script-studio/libraries.ts` | L26–45、L96–182、L184–211、L213–277 |
| 阶段编排 | `lib/script-studio/runner.ts` | L560–763（extract/evidence/organize/save）、L768–782（extractOnly） |
| 表结构 | `lib/script-studio/schema.ts` | L17–74、L429–439 |
| 类型 | `lib/script-studio/types.ts` | L9–69、L172–186 |
| 证据图片回读 | `lib/script-studio/evidence-images.ts` | L10–31 |
| 运行库聚合（只读） | `data/workbench.db` | 9 库 / 25 修订 / 24 来源集 / 1137 卖点；`evidenceGate` failed 400、passed 312、skipped 425；`detailStatus` missing 1078、verified 50、unverified 9；`riskLevel` high 764、low 373 |
