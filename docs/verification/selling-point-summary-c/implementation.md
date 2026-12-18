# 方案 C · 工单 02 实施与验证记录

记录时间：2026-12-18（Asia/Singapore）。
- 领取提交：`4e504a1`（`chore(issue-02): claim summary-c ticket 02 implementation`）
- 改前基线提交：`9a547c5`（`docs(issue-02): record pre-change baseline for summary-c ticket 02`，见 [baseline.md](./baseline.md)，所有基线日志/截图早于任何生产代码改动）
- 实施与测试提交：`7bebd94`（`feat(issue-02): 跨批归纳版本化卖点摘要并保留事实引用`）
- 起点/集成基线：`integration/selling-point-summary-c` = `a52d823`（br/HEAD 基于它；报告前再确认 tip 未前进）

## 改了什么

| 文件 | 用途 |
| --- | --- |
| `lib/live-mixcut/viral/selling-point-summary.ts`（新增，约 390 行） | 04 类导出的版本化数据结构（`ViralSellingPointSummary/Themes/VisibleRequirement`）、模型草稿输入/输出类型、宽容归一化（模型换字段名）、确定性校验（组编号全覆盖且仅一次、未知/重复引用、仅资料/核心分类、可见要求必须有事实引用、数字/材质/认证/功效/绝对化说法/型号必须能在所属事实原文找到、同主题同单位数字冲突必须并列或全不写、长度上限）、UUID 物化、已存摘要严格回读 |
| `lib/live-mixcut/viral/selling-points.ts` | 现有 `live_mixcut_viral_selling_points` 仍是每版本独立勾选的事实（新增暴露 `evidenceRefs` 页码+切片位置，旧记录按 pageIndexes 兜底）；在事实核验/整理后调用可选的 `model.summarize` 做全局归纳并写入该版本 `reportJson.summary`；新增导出读取/写稿接口、显式补摘要 `summarizeSellingPointLibrary`；旧适配器不提供 `summarize` 时保持无摘要兼容 |
| `lib/live-mixcut/viral/extract-model.ts` | 真实卖点模型适配器新增 `summarize`：只发纯文本 `summarize_product_selling_points`，输入仅组编号/简短标题/事实编号/限定（不发图片、不复送事实长文），沿用同一供应商/模型一致性检查（`assertCurrent`）与超时、token 口径；宽容解析字段后交本地逐项校验 |
| `scripts/viral-selling-points.test.ts` | 扩展本地假模型 `makeModel` 支持 `summarize`；新增 19–22 四组端到端单测；修正真实适配器 mock 以处理新增的 summarize 任务（原整理/提取断言未删弱） |
| `scripts/viral-selling-points.playwright.test.mjs`、`scripts/viral-comparisons.playwright.test.mjs` | 仅给回环假模型补 `summarize_product_selling_points` 固定响应（不改变原提取/整理断言与 `calls` 计数口径），使真实适配器新增的归纳调用可在原夹具下通过 |

## 数据与读取/兼容方案

- **不建第二套卖点体系**：可独立勾选的事实仍是每个版本里的 `live_mixcut_viral_selling_points` 行（版本内 UUID、`checked`、`title`、`factText`、`detail`、`evidence`、`limitsJson`；证据位置来自 `report.pointMeta[id].evidenceRefs` 并在 `ViralSellingPointView.evidenceRefs` 暴露）。摘要只引用这些事实 id，不复制/改写事实。
- **只加版本内 JSON，不新增表/列**：摘要保存在 `live_mixcut_viral_selling_point_libraries.reportJson.summary`，`version: "viral-selling-point-summary/1"`，字段：`productSummary`（一句产品概括）、`themes[]`（`id`/`ordinal`/`title`/`detail`/`kind: "core" | "info_only"`/`factIds[]`/`visibleRequirements[]`）、`generatedAt`、`model`；可见要求含版本内 UUID `id`、`text`、`factIds[]`（该主题 factIds 的非空子集）。主题/要求 ID 在物化时生成，绑定所在库版本。ADR 0012 的精简 v1 结构与备份约定完全不动（见下 schema 检查/单测）。
- **读取**：`readSellingPointsView()` 返回 `library.summary` 与 `view.summary`（旧版/无摘要为 `null`）；`report.summary` 只经 `parseStoredSellingPointSummary` 严格校验后返回，未知版本或结构不符按 null 处理，不猜语义、不写库。旧库 `points` 照常可读、可浏览。
- **持久化时序**：提取时 `organizeFacts` 通过校验 → 构建每个整理组「G 编号 + 已核验事实原文」→ 调 `summarize` 并最多带反馈重试 3 次 → `savePoints` 保存事实 → 用保存后的事实 UUID 物化摘要 → 与库版本同一个事务发布；任一步失败/中断/校验不过则草案库丢弃，旧版本继续可用。
- **显式补/换摘要**：`summarizeSellingPointLibrary(db, projectId, { libraryId, expectedRevision, signal?, retry? }, model)` 只读已有事实文字（不重读详情页图片、不重提取卖点），只改目标版本的 `reportJson.summary`，不触碰 `checked/factText/limits/pointMeta`。用 `expectedRevision` + 事务内 `reportJson` 原文快照做乐观并发；失败时数据库完全不变。读取视图永不自动调用它。
- **安全读取接口（供 03/04/08）**：
  - `checkedSellingPointFacts(view)`：只返回 `checked` 事实的副本（保留每条限定、原文、证据位置）。
  - `checkedSellingPointThemes(view)`：只返回其引用事实**全部**已勾选的主题副本；部分勾选主题整组不返回。
  - `sellingPointWriteContext(view)`：`{ facts, themes, productSummary }`。`facts` 只含已勾选事实；`themes` 只含完全选中主题；`productSummary` 仅当本版本全部事实都已勾选时才返回，否则 `null`（避免一句话概括提到未勾选细节）。返回副本，调用方修改不会反写视图/商品事实。
  - `listSellingPointVisibleRequirements(summary)`：扁平返回 `{ id, text, factIds, themeId, themeTitle }` 供 03 定向视觉请求与 04 分项对照。
  - 全仓检查：`live_mixcut_viral_selling_points` 的写入只在 `selling-points.ts`（提取插入、勾选更新）；没有人群/痛点/文案路径写商品事实。

## 关键判定规则（确定性校验，不靠模型自觉）

1. **跨组覆盖**：每个整理组（G 编号）必须且只能出现在一个主题 `groupIds` 里；未知编号报「未知事实编号」、重复报「重复引用」、缺失报「遗漏了事实编号」。可接受的引用可以是 G 编号或该组内事实编号（F#/已存 id），统一映射。
2. **分类**：`kind` 仅 `core`/`info_only`；`info_only` 不能带可见画面要求，`core` 必须至少一条；摘要缺标题/详解/空主题/长度超限均拒绝。
3. **事实约束**：主题标题/详解、每条可见要求、产品概括里的数字（按去零规范化后的完整数字 token，不是子串）、材质/认证/功效/绝对化词、型号/配置编号（字母+数字模式）必须出现在**所属主题（或所属可见要求）已核验事实的标题/事实/原文/限定**中；借用别的型号或编造数字/功效/型号会被拒绝。可见要求的判断依据是它自己 `groupIds`（省略时为主题全部组）。
4. **数字冲突**：一个主题成员事实里同一单位（cm/mm/kg/年/根/…）出现多个不同数字时，主题文本若提到该单位的数字，必须并列出现全部不同值（并可写清适用条件），或完全不写数字；只挑一个会被拒绝。产品概括只做逐项原文匹配，不做单位冲突并列校验。
5. **重试与失败**：校验失败带具体 issue 反馈重试，最多 3 次；仍失败则 `BatchDomainError('invalid_input', '卖点归纳未通过检查：…')`，运行标 failed、草案库不发布、旧版本可读。模型供应商错误沿既有类别重试（瞬时/限流）或终止（鉴权/截断/内容审核等）；中断信号会中止在飞归纳并保留断点。续提（显式 `resume`）复用页面/批次检查点，不重新看图。
6. **无 `summarize` 的旧适配器/替身**：跳过归纳，`summary` 为 `null`，不报错；这是旧测试替身兼容路径。生产适配器 `resolveSellingPointModel` 始终带 `summarize`，新提取都会生成摘要。

## 改后验证（实施提交 `7bebd94`，原始日志在 `after/`）

环境同基线：Windows 10 19045、Node v22.22.3、npm 10.9.8、git 2.53.0、主仓库 `node_modules` 与 `packaging/{node_modules,runtime}` 目录联接补齐；所有单测由 `scripts/live-mixcut-port/run-tests.mjs` 用独立临时数据根（删除 `LIVE_MIXCUT_DATA_ROOT`、只设 `CREATIVE_STUDIO_DATA_ROOT`），Playwright 自建 `os.tmpdir()/viral-*` 数据根 + 127.0.0.1 固定响应假模型；未访问真实生产库/用户素材/收费模型。

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `npm run typecheck` | 退出 0，4.4 s | `after/typecheck.txt` |
| `npx eslint <4 个改动 TS 文件>` | 退出 0，6.5 s，无输出 | `after/eslint-touched.txt`（空文件 = 无问题） |
| `node scripts/fixtures/legacy-schema/build-lean-schema-sql.ts --check` | 退出 0，「精简结构已是最新」 | `after/schema-check.txt` |
| `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-selling-points.test.ts` | **PASS 1/1**，22 s（新增 19–22 与全部原有断言） | `after/viral-selling-points.test.txt` |
| `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-comparisons.test.ts scripts/viral-copy-plan.test.ts scripts/viral-copy-run.test.ts` | **PASS 3/3**（7 s、1 s、16 s） | `after/downstream-unit-tests.txt` |
| `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-schema-compaction.test.ts scripts/live-mixcut-schema-backup.test.ts` | **PASS 2/2**（7 s、1 s） | `after/schema-tests.txt` |
| `npm run build` | 退出 0，85.7 s，standalone 静态资源同步完成 | `after/build.txt` |
| `npm run build:desktop` | 退出 0，1.7 s | `after/build-desktop.txt` |
| `node scripts/viral-comparisons.playwright.test.mjs` | **PASS**，19.5 s（真实生产构建 + 假模型，覆盖新的 summarize 调用） | `after/viral-comparisons.playwright.txt` |
| `node scripts/viral-selling-points.playwright.test.mjs` | **退出 1**，18.6 s；在基线同一既有失败点（行号因夹具 +9 行从 342 变 351）：`生成脚本` 按钮 `toBeInViewport({ratio:1})` 实际 `viewport ratio 0.5625`；此前初始提取、重新提取包含新增 summarize 均走通 | `after/viral-selling-points.playwright.txt`、`after/viral-selling-points-playwright-failure.{txt,png}` |
| `npm run lint` | 退出 1，37.8 s；仍是 **76 problems（32 errors，44 warnings）**，与基线一致（不是新增） | `after/lint-full.txt` |

### 新增测试用例（`scripts/viral-selling-points.test.ts` 19–22）

- **19 跨批全局归纳（XC2A 语义夹具）**：30 条低风险/带数字事实（>25）按 15+15 两批整理，随后只调一次 `summarize` 且输入含 30 组（标题/事实编号/限定），不重复读图；断言 `summary.version`、产品概括、5 个主题、主题/要求 UUID、核心/仅资料分类、可见要求与 `listSellingPointVisibleRequirements`；30 条事实引用恰好全覆盖且无重复/失联；「加高软包 + 肩颈承托 + 靠背高度资料」进入同一主题；两处「波浪床头」只列一个主题且保留两条引用；两款排骨架同主题但各自事实文本/限定（147 mm 11 根 vs 100 mm 15 根）分开保存；搭配的 XC1B-A 床头柜单独为 `info_only` 不混入床架配置；事实 `evidenceRefs` 页码/切片保留；模型调用次数 9 精确计入（1 看图 + 5 带数字/型号核验 + 2 整理 + 1 归纳）；无硬编码主题数（按输入事实数生成夹具，仅断言本夹具结果）。
- **20 部分勾选 / 写稿上下文 / 旧库升级 / 版本绑定**：默认全选后取消一条事实，摘要不变、未勾选事实不进 `checkedSellingPointFacts`，含该事实的主题整组不进 `checkedSellingPointThemes/sellingPointWriteContext`，部分勾选时 `productSummary` 为 null，序列化上下文不含未勾选同组标题/原文；返回副本不能改写视图。将报告删成旧库（无 summary）后读取：`summary === null`、事实/勾选/证据位置仍可读、无模型调用、reportJson 字节不变。显式补摘要失败不改旧报告/勾选；成功后只发 1 次文本归纳、不重新提取/不重新整理、不重置部分勾选（仍 3/4 选中）、`pointMeta` 证据位置保留。再提取第二版：主题 UUID 与旧版不同，旧版本摘要/部分勾选经 `libraryId` 回看保持不变。
- **21 失败/中断/恢复/数字冲突**：初版成功后分别用坏摘要跑：漏项（只含 G1）、越界（未知 G99）、未核验数字（质保 20 年）、未核验功效（抑菌）、未核验型号（XC9Z）——每类归纳带反馈重试 3 次后失败，消息给出具体 issue，运行 failed、不发布版本、旧版本摘要/事实完整，重读不自动重提；模型抛出 `ProviderDiagnosticError('output_truncated')` 只发 1 次即失败、旧版完整；摘要请求在飞时 `cancelSellingPointExtraction` → 取消、不发布、断点保留；随后显式 `resume` 续提：不重看图（extract 计数 0）、只重做整理+归纳，成功后版本 +1、旧版按 `libraryId` 仍读旧摘要。数字冲突项目：只写 104 cm（事实另有 108 cm）被拒且首版不发布；并列写 104 cm 与 108 cm 后成功，两条来源的限定分别保留。
- **22 真实适配器归纳请求**：`resolveSellingPointModel` 经 mock fetch 完整走 extract→organize→summarize；断言 summarize 请求 `imageParts === 0`、`task` 正确、`groups` 只含 `id/title/factIds/limits`、不夹带事实长文、`productContext` 带 XC2A；返回别名 JSON（summary/name/description/type/factIds/requirements/facts）被宽容归一化并通过校验；G1 映射到已保存事实行（两条原始事实整理成一行时映射为 1 个事实 id）；模型调用共 3 次。

## 工单 02 验收逐项对应

- [x] **首次生产改动前基线**：`baseline.md` + `baseline/`（基线提交 `9a547c5` 早于代码 `7bebd94`）；含分支/提交、环境/权限、隔离数据根与固定响应、真实命令结果、既有失败复现（lint 32 errors；Playwright `生成脚本` 视口断言 0.5625）以及 R01–R15 逐项改前状态（未运行的明确标「未验证」，未用历史文档冒充复测）；R01–R15 留给 12 用同一输入复测。
- [x] **产品概括、核心卖点、事实、可见画面要求分开读取；事实保留版本/证据；后续不反写**：独立字段见上；`ViralSellingPointView.evidenceRefs/pageIndexes/limits/checked` 保留；`view.summary`、`summary.themes[].visibleRequirements`、`listSellingPointVisibleRequirements`、`checkedSellingPointFacts/Themes`、`sellingPointWriteContext`；全仓只有 `selling-points.ts` 写事实行；测试 19/20/22。
- [x] **>25 条事实、跨批同一理由合并、无重复/失联引用**：测试 19（30 条两批、1 次全局归纳、G 编号映射已保存事实 UUID、引用全覆盖无重/无失联；两处波浪/两处软包理由合并）；测试 22 仅文本输入；校验规则覆盖漏项/重复/未知引用。
- [x] **XC2A 语义样例、不同排骨架/搭配床头柜/数字冲突/限定不串用、数量不写死**：测试 19 的加高软包+肩颈承托同主题、波浪床头只一主题、两款排骨架事实文本与限定分别保留、XC1B-A 床头柜为独立 `info_only` 且不并入床架主题；测试 21 数字冲突只挑一个被拒、并列写清后通过；夹具/校验/摘要不含固定产品名或数量常量，由输入事实动态生成。
- [x] **漏项/越界/截断/中断可恢复、旧版可用、旧库无摘要可浏览、不自动付费重提**：测试 20（旧库无摘要只读浏览且读取 0 调用、无写库；补摘要失败不改库）；测试 21（校验失败 3 次带反馈、截断 1 次失败、取消、显式 resume 不重看图恢复、旧版全程可用）；测试 19/22 与实现时序保证发布前校验、失败丢弃草案。
- [x] **部分勾选不隐式全选、未勾选同组事实不被带回、摘要不产生未核验数字/功效/型号**：测试 20 升级后仍 3/4 勾选、写稿上下文剔除部分主题且不返回全库概括；测试 21 未核验数字（精确数字 token）、功效词、型号均被拒绝；数字冲突规则；校验实现见 `selling-point-summary.ts`。

## 已知风险 / 未验证项

1. **真实模型语义质量未在线验收**：本工单全部使用固定假响应（未调用收费模型）。合并「同义不同措辞」、判断哪些资料应归为 `info_only`、可见要求是否既可拍又不越界，依赖生产提示词与真实模型；确定性校验能保证覆盖、引用完整、原文有据、冲突并列，但不能判断语义相似度。真实模型运行质量留给用户/12 在合规样本上验收；提示词已明确「同义合并、仅资料不列画面要求、只用已有文字」。
2. **小批量也增加一次文本归纳调用**：只要适配器提供 `summarize`，每次成功提取（含 ≤25 条单批）在整理后多一次无图归纳调用。规格允许「只有一组时可在原整理请求内完成」，本实现选择独立请求以统一校验/重试；未做合并进 organize 的省调用优化，属成本取舍。
3. **同单位数字冲突规则偏保守**：同一主题内同一单位出现多个不同数字（即使分属长度/高度等不同测量）时，摘要提到该单位数字就必须列全所有值或全不写。这防止跨配置/冲突串用，但可能让模型多试几次；提示词与反馈已说明。
4. **界面未在本工单接入**：未改 `SellingPointPanel`；摘要字段已从 API/view 返回，但 UI 展示/筛选/定位属 06/07。现有 UI 对新增字段无感，仍显示原事实列表；因此 `viral-selling-points.playwright` 仍停在 342/351 行的既有 `生成脚本` 视口断言失败（与摘要无关）。
5. **既有失败未修**：全仓 `npm run lint` 仍 32 errors/44 warnings；`viral-selling-points.playwright.test.mjs` 的 `生成脚本` 视口断言失败是基线已记录的既有问题；本工单未扩大范围修复。
6. **未跑全量测试/原生桌面**：只跑类型检查、改动文件 eslint、全仓 lint 计数对比、`viral-selling-points` 单测、下游三套单测、schema 两套单测、生产构建、桌面 TS 构建与两套相关 Playwright；生产构建/桌面启动/导出/旧库完整桌面回归由 12 按清单复测。R01–R15 的改后状态本次未逐项实操，不虚报通过。
7. **数据位置约定**：摘要存在 `reportJson` JSON 列中（既有列，SQLite JSON 校验合法），不新增表；如后续需要按主题/要求做 SQL 级查询（当前 03/04 计划读 view 内存对象），再评估是否迁移，当前避免触碰 ADR 0012 的精简结构。

## 复现入口

- 改前基线：`docs/verification/selling-point-summary-c/baseline.md`、`baseline/`
- 改后证据：`docs/verification/selling-point-summary-c/after/`（命令/日志/Playwright 失败截图）
- 代码：`lib/live-mixcut/viral/selling-point-summary.ts`、`lib/live-mixcut/viral/selling-points.ts`、`lib/live-mixcut/viral/extract-model.ts`
- 测试：`scripts/viral-selling-points.test.ts`（19–22）、`scripts/viral-selling-points.playwright.test.mjs`、`scripts/viral-comparisons.playwright.test.mjs`
