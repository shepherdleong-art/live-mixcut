# 方案 C · 最终 code-review 修复记录（Spec 轴 3 条 + Standards 轴 5 条）

- 日期：2026-12-19（Asia/Singapore）；分支：`summary-c/review-fixes`；起点/集成分支：`integration/selling-point-summary-c` = `c12aa3d5a85edb6d972d3e52971f851b1ae474bf`（已验证为祖先）。
- 工作树：`I:\实拍混剪工作台-PUIKIN\.worktrees\summary-c-review-fixes`；未推送、未建 PR、未合并到集成分支、未部署。
- 环境：Windows 10 19045 x64；Node v22.22.3；npm 10.9.8；更早 t12 基线环境不变。
- 隔离：全部单测由 `scripts/live-mixcut-port/run-tests.mjs` 每文件独立临时数据根 + 合成素材 + 回环固定假模型；Playwright 用 `fs.mkdtempSync` 临时根、合成 FFmpeg 素材/音频、回环假模型（`127.0.0.1`）。未访问 `I:\LiveMixcutData`、真实用户素材、真实收费模型；测试临时目录 `TEMP/TMP` 指向工作树内 `.reviewtmp/t`（结束后清理）。
- 证据：Playwright 证据写到 `.reviewtmp/evidence/...`（不提交、已清理）；旧 `docs/verification/selling-point-summary-c/after-t06..t12` 的票据证据未被提交改写（测试会写 `after-t12/restore-drill/legacy-v17-restore-drill.json`，每次运行后 `git restore`）。

## 结论

8 条审查发现全部修复；代码/测试/文档提交在 `summary-c/review-fixes`。无未解决阻断；工单 12 的 `Execution: resolved` 保持。未覆盖/保留 judgment 见各条末尾与本文件末尾。

---

## 1) Spec L48：缺镜/待确认选题被挡在写稿外 → 有已核验文字事实即可走 text-only

**问题**：`topic-plan-store.ts` 把只有待核对候选判 `uncertain`、只有缺镜判 `unavailable`；`topic-planning-model.ts` 二者 `ready:false`（却提示“可做纯文字说明”）；`topic-write.ts` 只放行 `available|text_only` → `textOnlyNote` 不可达。

**实现**（不改变真实画面证据状态，避免把缺镜/待核对伪装成 `available`）：
- 新增 `lib/live-mixcut/viral/topic-plan-text-basis.ts`（纯、无服务端依赖）：`viralTopicPlanHasTextBasis(plan)` 判断主卖点（或选中事实）是否带已核验的 `factText/evidenceQuote/detail`；客户端与服务端共用同一规则（避免把 `topic-plan.ts`（→`tiling.ts`→sharp）打进浏览器包）。
- `lib/live-mixcut/viral/topic-plan.ts` 重新导出该函数并删除旧内联副本。
- `components/live-mixcut/viral/topic-planning-model.ts`：`topicPlanReadiness` 对 `uncertain`/`pending`/`unavailable` 且 `viralTopicPlanHasTextBasis` 为真的计划返回 `state:'text_only'、ready:true、label:'可写（仅文字依据，无实拍演示）'`（`TEXT_ONLY_WRITE_LABEL`），`reasons` 保留原 `uncertainties`（无则给该状态的默认原因）并追加 `TEXT_ONLY_WRITE_NOTE`（“仅文字依据、无实拍演示…检查仍会拦截未证实演示与承诺”）。没有可用文字事实时仍 `ready:false`、保持原 state/label，并追加原因“缺少可用的文字事实依据，不足以立题写稿”。`stale` 仍然优先阻塞；`available`/`text_only` 行为不变。
- `lib/live-mixcut/viral/topic-write.ts`：`startViralTopicWriteRun` 的前置状态白名单改为 `viralTopicPlanHasTextBasis(plan)`；无文字依据时 409 并给出可操作原因（调整卖点/补拍/核实候选）。保留 stale、买家问题、模板、selectedFacts 的既有校验；快照 / evidenceRefs 带 `verificationStatus`（候选为空 → `unknown`，不伪造候选动作）。
- `lib/live-mixcut/viral/copywriter.ts`：`topicDraftRules` 明确“本题按「仅文字依据、无实拍演示」写稿：没有已验证的实拍演示（…），不得写成「实拍演示/镜头里看到/画面里…」；…”。`checkViralTopicCopy` 的未验证演示/未证承诺阻断与平铺规格/人群称呼黄标保留。
- UI（拆出的 `TopicPlanDetail.tsx` / `TopicPlanListColumn.tsx`）：仅文字可写时右栏显示 `planning-detail-text-only-note`（“仅文字依据可写（无实拍演示）”+ 原因），不再显示“未就绪阻塞”；计划行徽标显示新标签与原因；写稿提示在含仅文字条目时显示 `（其中仅文字依据 N 条，无实拍演示）`，选中范围选项显示 `（仅文字依据，无实拍演示）`；缺文字事实时仍禁用并显示 `planning-write-disabled-reason`。
- 未验证候选（`review` 状态）不会被 `candidatesFromBasis` 放入计划候选/写稿请求；`unavailable` 仍无候选；`pending/uncertain` 的真实状态与原因保留在视图/响应里。

**测试与结果**：
- `scripts/live-mixcut-topic-planning-model.test.ts`（新增 1b）：`uncertain/pending/unavailable` + 可用文字事实 → `ready:true,state:'text_only',label=TEXT_ONLY_WRITE_LABEL`，有原因与原 uncertainties；无 selectedFacts → 仍 `ready:false` 且原因说明缺文字依据；stale+文字事实 → 仍阻塞；ready/selected 写稿范围与 `buildTopicWriteRequest`（`readiness:'text_only'`、`evidenceStatus:'unavailable'` 原样）断言。PASS。
- `scripts/viral-topic-writing.test.ts`（新增第 8 节）：对 `unavailable/uncertain/pending` 三种 seed plan（候选为空）真实调用 `startViralTopicWriteRun`（固定假模型）→ `completed`、`counts.ready=1`；真实 `viral_draft` 请求包含“仅文字依据、无实拍演示”、`candidateActions=[]`、`topicPlan.candidates=[]`、`boundary.canClaimDemo=false`；同一稿写“镜头拍到…实拍演示…”被 `checkViralTopicCopy` 判 `unverified_demo` blocking。`selectedFacts=[]` 的 unavailable plan → 409 conflict 且消息含“文字事实依据”。PASS。
- `scripts/viral-topic-plan.test.ts`、`scripts/viral-topic-plan-api.test.ts` 原有生成/写稿/缺镜计划测试 PASS（主卖点 f2 缺镜计划仍为 `evidenceStatus:'unavailable'`、`candidates:[]`、`boundary.canClaimDemo:false`、`needsShoot:true`、`textOnlyNote` 非空）。
- Playwright `live-mixcut-topic-planning-ui` 最终构建 PASS（22.7s）：p4（缺镜，无候选，有 f5 文字事实）现在 `已就绪 4 条`、标签 `可写（仅文字依据，无实拍演示）`、原因含缺镜/按压/没有、右栏 `planning-detail-text-only-note` 可见且 `planning-detail-blocked-reason` 不存在、无候选节点；selected 范围可写且 hint 标明“仅文字依据 1 条”；点击「AI 写脚本」交接 4 个 planId（含 p4），p4 的 `readiness:'text_only'`、`evidenceStatus:'unavailable'`、无正文；取消勾选 f1 后所有计划 stale → `已就绪 0 条`；重新勾选恢复 `已就绪 4 条`。旧断言已按本规格更新（不是弱化）。
- 保留边界：未跑真实收费模型；`uncertain/pending` 的 UI 呈现只由模型单测覆盖（Playwright 覆盖 `unavailable` 缺镜），二者共用同一 `topicPlanReadiness` 分支。

---

## 2) Spec L122：「已展开主题」范围把仅资料算进范围却报不含

**实现**：
- `components/live-mixcut/viral/selling-point-library-model.ts`：`resolveSellingPointBatchScope` 的 `expanded` 只统计 `themeKind==='core'` 的已展开主题；`LIBRARY_BATCH_SCOPES` 与返回的 label 改为「已展开核心主题」；description 改为 `已展开的核心主题共 N 项事实（排除仅资料 X 项[，已展开的仅资料主题 Y 个不计入]）`；`includesInfoOnly:false` 与真实范围一致。`filtered` 仍按可见主题（全部筛选/搜索命中），含仅资料时如实 `includesInfoOnly:true`；`core` 仍只核心事实；`info_only` 独立范围不变。
- `components/live-mixcut/viral/SellingPointLibrary.tsx`：主题展开按钮 `aria-label` 按 `themeKind` 区分「核心卖点主题」/「仅资料主题」；仅资料分组说明后追加“展开也不计入「已展开核心主题」批量范围”（保留旧的可读说明子串）。
- 保留三态勾选/半选、全选/清空核心、仅资料独立勾选；仅资料展开不会悄悄改变核心/已展开批量范围。

**测试与结果**：
- `scripts/live-mixcut-selling-point-library.test.ts`：仅展开仅资料主题 → `expanded.factIds=[]`、`includesInfoOnly:false`、description 含“排除仅资料 1 项”与“已展开的仅资料主题 1 个不计入”、label 为「已展开核心主题」；同时展开核心+仅资料 → `expanded.factIds=['f1','f2']`（不含 f4）；`info_only` 仍 `['f4']`；`core` 仍 `['f1','f2','f3']`；`filtered` 含仅资料时 `includesInfoOnly:true`。PASS（0s）。
- Playwright `live-mixcut-selling-point-library` 最终构建 PASS（19.1s）：新增段在 th-info 也展开时选「已展开核心主题」→ 作用于 3 项事实、不含 f6，`selling-point-scope-current` 含“排除仅资料 1 项”“已展开的仅资料主题 1 个不计入”，`selling-point-scope-check` 显示 3 项；`selling-point-info-only` 含新说明；`themeToggle('th-info')` 的 aria-label 为仅资料主题；原有仅资料独立全选/清空与核心全选断言全部保留通过。

---

## 3) Spec L67/L88：保存成功仍显示“当前设置尚未保存”

**根因**：`FormulaGenerationSettings.tsx` 的 `dirty = Boolean(viralDraft) || !next.saved || next.stale`；有 viralDraft 时恒真；普通保存后 `apply(next)` 也会重算成保持 UI 脏状态，不反映真实已保存。

**实现**：`components/live-mixcut/formula/FormulaGenerationSettings.tsx`
- 新增模块级 `settingsSignatureOf`：规范化快照包含 `draft`（viralDraft 的 runId / 排序后的 scriptIds / ready）、`selections`（选中 key + 份数，固定 1 份的按 1）、`platform`、`music`、`production`。含 `viralDraft` 时以确认稿脚本 id 及 1 份为选择（未确认前不是已保存的普通选择）。
- 组件内：`savedSignature` 仅在 `view.saved && !view.stale` 时由 `view.saved.settings`（selections、platform、bgm、经 `productionFromView` 规范化的 production）生成，否则为空；`localSignature` 由当前 `selected/copies/platform/music/effectiveProduction/viralDraft` 生成；`dirty` 改为派生比较，删除 `dirty` state 和所有 `setDirty` 调用。
- 编辑选择/份数/平台/声音包装/音乐/试音（external narration 走 `effectiveProduction`）/只选可生成/审稿确认稿都会自然进入脏比较；保存成功 `apply(saved)` 后本地状态被服务端已保存值重载 → 干净；保存失败（异常/409）不 `apply` → 仍脏且保留输入与错误；输入版本变化但本地脏时保留本地草稿；审稿表返回时若服务端已保存新勾选则同步并恢复干净；切页重挂载/刷新回读以 `view.saved` 为准。
- 生成按钮 `needsSave` 仍基于 `dirty || !view.saved || ...`；生成前保存选择与设置的原有语义不变。
- 签名 sync 到 `dirtyRef` 供异步 effect 使用；试验开关（trial）仍不随设置保存，不计入签名（与既有行为一致）。

**测试与结果**：
- Playwright `live-mixcut-gap-roundtrip`（新增断言，最终构建 PASS 13.0s）：初次进入未保存 → “当前设置尚未保存”；经审稿表保存新选择返回 → “设置已保存”；改输出画幅 9x16 → 脏；去素材对话框修改并返回 → 画幅 9x16 与“当前设置尚未保存”均保留；点「保存生成设置」→ 立即“设置已保存”；刷新页面回读 → 已选 2 条、画幅 9x16、“设置已保存”；切到「准备素材」再回「生成设置」→ 仍已保存；改为 3x4 → 脏；改回 9x16 → 恢复“设置已保存”。
- Playwright `live-mixcut-scheme-c-delivery` 最终构建 PASS（39.6s）：AI 写稿→设置→保存生成设置→生成→四区编辑→通过→正式导出 v1→返修→v2 导出；`live-mixcut-topic-writing-review` 最终构建 PASS（132.9s）。
- 单测 `live-mixcut-generation` / `live-mixcut-generation-progress` / `live-mixcut-script-generation` / 相关 copy 套件 PASS。

---

## 4) Standards ADR-0003：文案/证据规则未集中（单位/材料/数字/演示/承诺）

**实现**：
- 新增 `lib/live-mixcut/viral/copy-rules.ts`（纯函数、无 IO，194 行）作为唯一规则模块：
  - `CLAIM_RULES`（从 copy-check 迁入；`CLAIM_WORD_SOURCE` = MATERIAL/CERT/EFFICACY/ABSOLUTE + CLAIM_RULES 源）；`MODEL_TOKEN_SOURCE`。
  - `UNIT_WORDS` 并集（在原 copy-plan 基础上补齐 topic-plan 缺的 `亿/千/百/米/km/ml/l` 等；并保留 summary 的 `根/层/年/档/秒`、旧 topic-copy-check 的 `瓦`、`英寸` 等）；`unitKeyOf`/`canonicalUnitOf`（同一规范键：厘米/cm→cm、毫米/mm→mm、公里/千米/km→km、米/m→m、千克/公斤/kg→kg、克/g→g、毫升/ml→ml、升/l→l、小时/h→h、分钟/min→min、%/%/percent、℃/°c、瓦/w→w、英寸/inch/in→in）；`quantityPairsOf`、`quantityKeywordsOf`（保留旧 copy-check 的“200万次→200万”关键字口径并补新单位）、`numericUnitClaimsOf`（摘要用，同 canonicalUnitOf）。
  - `MEASUREMENT_RE`、`DEMO_CLAIM_RE`（topic-plan 与 topic-copy-check 的并集：实拍/实拍演示/现场演示/现场实测/镜头里外/画面里外/视频里中/演示了?/亲测/实测/测试过/已验证/验证过/实验证明/拍到/拍到了/清楚地看到/演示给你看/给你演示/展示给你看/能看出(动作|过程)）、`DEMO_ACTION_RE`、`GUARANTEE_RE`、`EFFECT_PROMISE_RE`，以及 `demoClaimHitsOf`、`demoShowcaseHitsOf`、`guaranteeHitsOf`、`specUnitMatchesOf`、`claimWordHitsOf`、`modelTokenMatchesOf`、`normalizeViralRuleText`、`escapeViralRuleRegExp`。
- `lib/live-mixcut/viral/copy-check.ts`：删除本地 `CLAIM_RULES` 与 `keywordsOf` 正则；改为 `import { CLAIM_RULES, quantityKeywordsOf } from './copy-rules.ts'` 并继续 `export { CLAIM_RULES }`（旧调用方兼容）；限定关键词改用 `quantityKeywordsOf`。
- `lib/live-mixcut/viral/copy-plan.ts`：删除本地 `UNIT_WORDS/unitKeyOf/quantityPairsOf/MEASUREMENT_RE` 与 `CLAIM_RULES` 间接依赖；改用 copy-rules。
- `lib/live-mixcut/viral/topic-plan.ts`：删除本地 `UNIT_WORDS/unitKeyOf/quantityPairsOf/MEASUREMENT_RE/DEMO_CLAIM_RE/DEMO_ACTION_RE`；演示命中用 `demoClaimHitsOf`（与按题检查同源），单位/实测/说法用集中规则。
- `lib/live-mixcut/viral/topic-copy-check.ts`：删除本地 `GUARANTEE_RE/EFFECT_PROMISE_RE/DEMO_RE/SPEC_UNIT_RE`；改用 `guaranteeHitsOf`（再按已核验事实原文豁免）+ `demoShowcaseHitsOf` + `specUnitMatchesOf`。因此“拍到”等演示口吻在规划与按题检查两边一致被拦；平铺规格检查也覆盖新单位。
- `lib/live-mixcut/viral/selling-point-summary.ts`：删除本地 `CLAIM_WORD_SOURCE/MODEL_TOKEN_SOURCE/NUMERIC_UNIT_SOURCE/canonicalUnit/numericUnitClaims`；改用 copy-rules 的 `numericUnitClaimsOf`/`CLAIM_WORD_SOURCE`/`MODEL_TOKEN_SOURCE`。
- 其他 writer/checker（copywriter、copy-plan、copy-run、topic-write）保持通过 copy-plan/topic-copy-check 复用同一来源；无重复规则副本。

**测试与结果**：
- 新增 `scripts/viral-copy-rules-consistency.test.ts`（PASS 1s）：25 个单位别名/规范键；7 个错误单位/数字对照（亿、千、百、米、km、ml、l）同时被 `checkViralTopicTextEvidence` 判 `unsupported_unit` 且被 `checkViralCopyPlan` 判 `evidence_mismatch`（旧 topic-plan 漏判）；正确单位（含新增单位）两边都通过；现场实测两种检查一致；演示口吻 `拍到/演示给你看/亲测/实拍演示` 两边都拦且命中表相同；效果承诺命中与 `一定要` 豁免；`specUnitMatchesOf` 识别 5 个单位并触发 `flat_spec` repairable；`quantityKeywordsOf` 兼容 200万→200万并识别 3公里/5亿/2ml；摘要 canonical 与前后检查一致（米/m、小时/h…），同单位不同值（3 米 vs 5 m）摘要只写一个被拒。
- 回归：`viral-copy-check`、`viral-copy-plan`、`viral-copywriter`、`viral-copy-run`、`viral-copy-single-pass`、`viral-selling-points`、`live-mixcut-preparation-flow`、`live-mixcut-material-selling-point-vision`、`viral-comparisons`、`live-mixcut-selling-point-comparison` 等 24 项全 PASS。
- Judgment：集中后部分检查更严（如 copy-plan 现在也识别 米/km/ml/l 单位，topic-copy-check 也拦“拍到/亲测”这类演示口吻，摘要说法集合并入 `CLAIM_RULES`）；这是“保证前后一致”的直接结果，旧稿/旧路径断言全部保持通过。

---

## 5) Standards：Schema 演进 judgement（store 内临时建表）

**实现**：
- `lib/live-mixcut/schema.ts`：新增导出 `LIVE_MIXCUT_V1_COMPAT_TABLES` 与 `ensureLiveMixcutV1Compat(db)`——只对缺失的 v1 兼容表执行既有 `CREATE TABLE IF NOT EXISTS` DDL（当前唯一项：`live_mixcut_viral_topic_plans`，复用 `LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL`）；不改已有表/行/版本记录、不生成备份、不新增 schema 版本；返回本次补建表名，重复调用返回 `[]`。
- `ensureBatchSchemaReady` 的 `history.kind === 'current'` 分支：在一个 `immediate` 事务内先 `ensureLiveMixcutV1Compat(db)`，再执行原有原声归属触发器升级检查；失败仍返回 `compatibility_only`/`migration_failed`。`fresh`/`legacy` 路径仍由完整 v1 SQL（已含该表）建表；`LIVE_MIXCUT_MIGRATIONS = [{version:1}]`、`LEGACY_MIGRATION_MAX_VERSION=24`、ADR-0012 收敛/备份/锁/审计逻辑未改。
- `lib/live-mixcut/viral/topic-plan-store.ts`：删除 `LIVE_MIXCUT_VIRAL_TOPIC_PLANS_TABLE_SQL` import 与 `ensureTopicPlanTable`（不再有任何 DDL）；新增 `assertTopicPlanTable(db)` 守卫，在 5 个写事务处缺表时抛 `BatchDomainError('conflict', '选题计划存储尚未初始化：请重新打开批次并完成数据库结构校验后再试')`；读路径缺表仍返回空视图/`null`，不建表。头部注释更新为“表由集中 schema 层负责”。所有批量 API 都先经 `assertBatchApiReady → ensureBatchSchemaReady` 再访问 store。

**测试与结果**：
- `scripts/live-mixcut-schema-compaction.test.ts`（新增 v1-compat 块，PASS 5s）：fresh v1 建项目 → DROP 选题计划表 → `ensureBatchSchemaReady` 返回 `current` → 表已补建、旧项目行保留、`readLiveMixcutAppliedVersions=[1]`、无 `.bak`、`sqlite_master(type,name,sql)` 与全新安装逐字一致、再次调用幂等（`schema_version` 不变）。
- `scripts/viral-topic-plan.test.ts`（PASS 13s）：DROP 表后 store 纯读返回 revision 0 且表仍不存在；`ensureLiveMixcutV1Compat` 返回 `['live_mixcut_viral_topic_plans']`、二次调用 `[]`；补建后的表 SQL 与 fresh 一致；`live_mixcut_schema_migrations` 行（含 appliedAt）逐字未变；之后写/生成正常。
- `scripts/viral-topic-plan-api.test.ts`（PASS 3s）：更新契约断言——DROP 表后首个 GET 经统一门禁由集中兼容层补建表（表存在）但计划行数仍为 0（不写任何计划/修订）；随后 PATCH 设置正常；原只读 503/权限/乐观锁断言全部保留通过。
- `live-mixcut-schema-backup.test.ts`、`live-mixcut-t12-legacy-restore-drill.test.ts` PASS（24/24）。
- Judgment：未把 `ensureLiveMixcutV1Compat` 放进 `lib/db.ts getDb()`——该入口在开关关闭时不得触碰 `live_mixcut_*` 表，且旧 v1–v24 库必须经 `ensureBatchSchemaReady` 的备份/锁/审计门禁后才收敛；集中放在统一 schema 门禁 `ensureBatchSchemaReady` 的 `current` 分支即满足“DB 打开/初始化或统一入口调用、首写前与 fresh 一致”。未增加迁移版本、未删任何旧数据。

---

## 6) Standards：Primitive Obsession（空候选/未知语义）

**实现**：
- `lib/live-mixcut/viral/selling-point-comparison.ts`：新增 `export type ViralFactFootageVerificationStatus = 'unknown' | 'verified_empty' | 'verified_candidates'`；`ViralFactFootageHint` 增加可选 `verificationStatus`（旧快照无此字段仍可读，保持 `hasFootage/materialCodes/footageVerified` 兼容）。重写 `viralFootageHintsForFacts`：按事实累计命中候选素材码、明确缺镜、待确认/待对照/匹配无码等歧义；输出：
  - 有已验证候选 → `hasFootage:true, materialCodes:[...], footageVerified:true, verificationStatus:'verified_candidates'`；
  - 确定性对照完成且只有缺镜（无歧义）→ `hasFootage:false, materialCodes:[], footageVerified:true, verificationStatus:'verified_empty'`；
  - 未完成对照 / 待确认 / 待对照 / 仅资料 / 未命中主题 / 只有要求命中但无候选 → `hasFootage:null, materialCodes:[], footageVerified:true, verificationStatus:'unknown'`（不冒充缺镜也不冒充候选）。
- `lib/live-mixcut/viral/copy-focus.ts`：`copyPointsForPlatform` 优先读 `verificationStatus`：`unknown`→`hasFootage:null`；`verified_empty`→`false`；`verified_candidates`→仅保留当前平台可用素材码（有则 true，全不可用则 false + `verified_empty`）；旧快照无标记时保留原 fail-closed 推断并补出标记。
- `lib/live-mixcut/viral/copywriter.ts`：`ViralCopySellingPoint.verificationStatus?`；冻结 точки in `copy-run.ts` 传递；冻结快照 points 带该字段。
- `lib/live-mixcut/viral/copy-plan.ts`：`ViralCopyPlanEvidenceRef.verificationStatus?` 从 point 带出；`candidateActionsFromMaterials` 只要存在显式 `verificationStatus` 就视为确定性模式，候选码为空时不再按卖点标题/素材标签文字兜底；旧快照无标记时保留旧兼容回退。
- `lib/live-mixcut/viral/topic-write.ts`：`pointsOfSnapshot` / `evidenceRefsOfSnapshot` / 回读 points 写入 `verificationStatus`（有候选→verified_candidates，否则 unknown），不引入假候选。

**测试与结果**：
- 新增 `scripts/viral-footage-verification-status.test.ts`（PASS 1s）：`copyPointsForPlatform` 覆盖 verified_candidates（跨平台收窄）/全不可用→verified_empty/unknown/verified_empty/旧快照四类；`viralFootageHintsForFacts` 在 matched→verified_candidates、missing→verified_empty、uncertain/pending→unknown、旧 legacy mode→空 map、matched 无候选→unknown；`candidateActionsFromMaterials` 对 `verificationStatus:'unknown'` 返回 []（不按标题兜底），旧快照仍兼容返回 1 个动作。
- 回归：`viral-comparisons`、`live-mixcut-selling-point-comparison`、`viral-copy-run`、`viral-copywriter`、`viral-copy-plan`、`viral-topic-writing` 等 PASS。

---

## 7) Standards：共享字段校验重复（topic-plan shared.ts）

**实现**：重写 `app/api/live-mixcut/viral/topic-plan/shared.ts`：
- 用字段描述表驱动校验与白名单：`PLAN_TEXT_FIELDS`（platform/scene/painPoint/buyerQuestion/primaryPointId/howProductSolves/benefit/angle 及其标签）、`PLAN_LIST_FIELDS`（auxiliaryPointIds/selectedFactIds/candidateMaterialCodes/uncertainties）、`PLAN_OPTION_FIELDS`（audienceId/audience/templateEntryId/voiceMode/locked 及 kind）、`AUDIENCE_TEXT_FIELDS`（scene/painPoint/buyerQuestion/angle）+ primaryPointId；`PLAN_FIELD_KEYS`、`AUDIENCE_FIELD_KEYS`、`AUDIENCE_PATCH_KEYS`、`AUDIENCE_CREATE_BODY_KEYS` 均由描述派生，避免白名单漂移。
- 通用函数 `copyPlanFields(record,'create'|'patch')`、`copyAudienceTextFields`、`optionalAudienceInput`、`topicOptionalString/Array/StringArray/Boolean/Number` 等；`topicPlanCreateFromBody`/`topicPlanPatchFromBody`/`topicAudienceCreateFromBody`/`topicAudiencePatchFromBody` 全部走它们。错误码（`invalid_input`/HTTP 400）、标签文案（`新增选题的…`、`修改选题的…`、`新增选题的内联人群…`、`人群…`）、可空/可选规则、导出函数签名与返回形状保持与旧实现一致（逐字段测试覆盖）。

**测试与结果**：
- 新增 `scripts/viral-topic-plan-shared-validation.test.ts`（PASS 0s）：完整 plan create 接受全字段并保留值；patch 只校验出现的字段；create/patch 未知字段各自报 `新增选题包含不支持的字段：…` / `修改选题包含不支持的字段：…`；文本/数组/布尔/内联人群嵌套字段的类型错误文案；audience create/patch 全字段、可空、未知字段、类型错误文案。PASS。
- `scripts/viral-topic-plan-api.test.ts` 全部 API 校验/错误码用例 PASS（3s）。
- 备注：字段校验顺序按“文本→数组→选项”统一（旧 create 顺序略有不同），错误码和单字段文案不变；这是共享校验的预期收敛。

---

## 8) Standards：Divergent Change（TopicPlanningPanel 过大）

**实现**（行为不变、只拆展示层，容器仍是唯一状态 owner）：
- 新增 `components/live-mixcut/viral/TopicPlanDetail.tsx`（183 行）：原 `renderPlanDetail` 的右栏“本条选题详情”整块（人群依据、选中事实与原文、候选实拍、未形成候选依据、边界/不确定项、来源版本）转为纯展示组件，回调 `onEdit` / `onLocateCandidate`。
- 新增 `components/live-mixcut/viral/TopicPlanListColumn.tsx`（281 行）：中栏「选题安排」整块（新增按钮、计数、空态、计划列表与行内上移/下移/删除确认、缺口与补救、建议生成控件/进度/结果、AI 写脚本范围/按钮/提示/错误）转为展示组件；所有写操作经 props 回调交回容器；`modelLabel`、`listRef`、`onListScroll` 由容器传入，保留空态模型名与中栏滚动持久化/返回滚动恢复。
- `components/live-mixcut/viral/topic-planning-model.ts`：`topicPlanReadinessClass` 移入纯模型（两组件共用）；`buildPlanPayload` 留在容器；`gapSeverityLabel`/`runStateLabel` 留在列表组件。
- `TopicPlanningPanel.tsx`：1441 → 1087 行（去重 ~354 行）；状态、设置/人群 CRUD、建议运行/轮询/取消、写稿交接、素材定位返回、焦点键/滚动持久化仍集中在容器（无复制状态、无行为改写）。
- 保真验证：脚本对比原 `HEAD` 内联块的 testid/data-focus-key/aria-label 集合——中栏 34/34 全部在新组件、详情 22/22 全部在新组件（详情多 1 个新增 `planning-detail-text-only-note`）；`data-focus-key`、按钮 `aria-label`、DOM 层级/文案保持不变；`onListScroll` 已接回原 `persistSilent({scrolls:{middle}})`。
- 测试：`live-mixcut-topic-planning-ui`（22.7s PASS，含键盘列表导航、右栏候选定位→素材库返回滚动/焦点恢复、校验 1440/1280 无溢出）、`live-mixcut-topic-writing-review`（132.9s PASS）、`live-mixcut-selling-point-library`（19.1s PASS）、`live-mixcut-gap-roundtrip`（13.0s PASS）、`live-mixcut-scheme-c-delivery`（39.6s PASS）。
- 保留 judgment：容器仍持有 ~20 个 state 与 CRUD/轮询/交接处理器（1087 行），本轮按风险最小原则先完成“展示/动作回调解耦”（详情、列表/进度/写稿 footer），未再拆 `useTopicSuggestionPoll` 等自定义 hook；焦点恢复/轮询状态复杂，后续如继续拆分应以现有 3 个 Playwright 套件为安全网单独评审。

---

## 最终验证命令与结果（全部最终代码/最终构建）

| 检查 | 命令 | 退出码 | 耗时 | 结果 |
|---|---|---|---|---|
| 类型检查 | `npm run typecheck` | 0 | 4.1s | 无错误 |
| 生产构建 | `npm run build` | 0 | 68.1s | 成功（Standalone static assets synced） |
| 桌面 TS 构建 | `npm run build:desktop` | 0 | — | 成功 |
| schema SQL 检查 | `node scripts/fixtures/legacy-schema/build-lean-schema-sql.ts --check` | 0 | — | “精简结构已是最新” |
| 改动/新增文件 eslint | `npx eslint <34 个改动/新增文件>` | 0 | — | 0 errors；仅 1 条既有 warning（`SellingPointLibrary.tsx:72` no-img-element，非本轮引入） |
| 全仓 eslint 对照 | `npm run lint` | 1（基线一致） | — | 70 problems = **31 errors / 39 warnings**，与既有基线一致；改动的产品文件只命中上述既有 `<img>` warning，无新增 |

### 聚焦单测（最终运行，24/24 PASS，exit 0）

`node scripts/live-mixcut-port/run-tests.mjs scripts/viral-copy-rules-consistency.test.ts scripts/viral-footage-verification-status.test.ts scripts/viral-topic-plan-shared-validation.test.ts scripts/live-mixcut-topic-planning-model.test.ts scripts/live-mixcut-selling-point-library.test.ts scripts/viral-topic-plan.test.ts scripts/viral-topic-plan-api.test.ts scripts/viral-topic-writing.test.ts scripts/viral-comparisons.test.ts scripts/live-mixcut-selling-point-comparison.test.ts scripts/viral-copy-check.test.ts scripts/viral-copy-plan.test.ts scripts/viral-copywriter.test.ts scripts/viral-copy-run.test.ts scripts/viral-copy-single-pass.test.ts scripts/viral-selling-points.test.ts scripts/live-mixcut-preparation-flow.test.ts scripts/live-mixcut-material-selling-point-vision.test.ts scripts/live-mixcut-generation-progress.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-script-generation.test.ts scripts/live-mixcut-schema-compaction.test.ts scripts/live-mixcut-schema-backup.test.ts scripts/live-mixcut-t12-legacy-restore-drill.test.ts`

| 测试 | 耗时 | 结果 |
|---|---|---|
| viral-copy-rules-consistency.test.ts | 1s | PASS |
| viral-footage-verification-status.test.ts | 1s | PASS |
| viral-topic-plan-shared-validation.test.ts | 0s | PASS |
| live-mixcut-topic-planning-model.test.ts | 0s | PASS |
| live-mixcut-selling-point-library.test.ts | 0s | PASS |
| viral-topic-plan.test.ts | 13s | PASS |
| viral-topic-plan-api.test.ts | 3s | PASS |
| viral-topic-writing.test.ts | 2s | PASS |
| viral-comparisons.test.ts | 6s | PASS |
| live-mixcut-selling-point-comparison.test.ts | 6s | PASS |
| viral-copy-check.test.ts | — | PASS |
| viral-copy-plan.test.ts | 1s | PASS |
| viral-copywriter.test.ts | — | PASS |
| viral-copy-run.test.ts | 18s | PASS |
| viral-copy-single-pass.test.ts | 1s | PASS |
| viral-selling-points.test.ts | 25s | PASS |
| live-mixcut-preparation-flow.test.ts | 41s | PASS |
| live-mixcut-material-selling-point-vision.test.ts | 10s | PASS |
| live-mixcut-generation-progress.test.ts | 0s | PASS |
| live-mixcut-generation.test.ts | 4s | PASS |
| live-mixcut-script-generation.test.ts | 8s | PASS |
| live-mixcut-schema-compaction.test.ts | 5s | PASS |
| live-mixcut-schema-backup.test.ts | 1s | PASS |
| live-mixcut-t12-legacy-restore-drill.test.ts | 1s | PASS |

### Playwright（最终构建，隔离数据根 + 合成素材 + 回环假模型；证据写 `.reviewtmp/evidence` 未提交）

| 套件 | 退出码 | 耗时 | 结果 |
|---|---|---|---|
| `node scripts/live-mixcut-topic-planning-ui.playwright.test.mjs` | 0 | 22.7s | PASS（含新 text-only 缺镜选题可写/标签/原因/交接断言） |
| `node scripts/live-mixcut-selling-point-library.playwright.test.mjs` | 0 | 19.1s | PASS（含“已展开核心主题”排除仅资料断言） |
| `node scripts/live-mixcut-gap-roundtrip.playwright.test.mjs` | 0 | 13.0s | PASS（含保存前/后/刷新/切页/改脏/改回断言） |
| `node scripts/live-mixcut-topic-writing-review.playwright.test.mjs` | 0 | 132.9s | PASS（AI 写稿点击/冻结/自动审稿/失败重试/恢复/交接） |
| `node scripts/live-mixcut-scheme-c-delivery.playwright.test.mjs` | 0 | 39.6s | PASS（写稿→生成→四区编辑→通过→正式导出 v1→返修→v2） |

环境变量：`LIVE_MIXCUT_TEST_BUILD_ROOT=<worktree>`、`TEMP/TMP=<worktree>/.reviewtmp/t`；证据重定向 `TOPIC_PLANNING_UI_EVIDENCE` / `SELLING_POINT_LIBRARY_EVIDENCE` / `TOPIC_WRITING_E2E_EVIDENCE` / `SCHEME_C_DELIVERY_EVIDENCE` 到 `.reviewtmp/evidence/...`。

## 未覆盖 / 保留 judgment

- 未运行全量 `npm test --all` 与 `npm run test:built`（时间与范围：本轮只重跑受影响文件 + 相关回归；既有全量基线见 t12）；未跑真实收费模型、真实素材、真实 `I:\LiveMixcutData`。
- `uncertain/pending` 的 text-only UI 路径只有纯模型单测覆盖（Playwright 用缺镜 `unavailable` 场景）；它们共用同一个 `topicPlanReadiness` 分支，后端写稿三种状态均有 `viral-topic-writing` 断言。
- Schema 兼容层挂在 `ensureBatchSchemaReady` 统一门禁（不是 `lib/db.ts getDb()`）；任何绕过 readiness 门禁直接写 topic store 的非 API 调用会在缺表时 fail-closed 报“尚未初始化”，不会偷偷建表。
- `TopicPlanningPanel` 仍是容器（1087 行，约 20 个 state）；本轮拆出详情与列表/建议/写稿展示层并验证行为一致，轮询/CRUD hook 化留作后续（见第 8 条）。
- 证据临时目录 `.reviewtmp`（含 Playwright 截图/日志）已清理，不提交；旧 `after-t06..t12` 证据文件保持 `HEAD` 原样。
