Status: ready-for-agent
Execution: resolved
Blocked by: 02, 03

# 卖点对照、使用限制与写稿依据

[实施规格](../spec.md) · [交互基线](../prototype.md)

按可见画面要求核对方向、部件、主体及景别，生成分项结果及可回看的候选素材。原文事实和画面观察分别供写稿与配镜使用。定义版本化返回值、计数口径和旧状态转换。

优先检查 `lib/live-mixcut/viral/{comparisons,material-catalog,copy-run,copywriter,copy-plan}.ts、lib/live-mixcut/formula/line-matching.ts`。文件位置用于导航，实施前核对当前分支。

## 验收

- [x] 为 08 提供只读的本批候选和依据。支持追到卖点版本、细节、可见要求、素材绑定和原片位置。对照本身不生成消费人群、不触发写稿、不替代最终配镜。
- [x] 覆盖 M84 放入绘本、M85 取走绘本和只有床头置物静态特写三个用例。证据不足时说明缺口，AI 不能仅凭文案将候选升级成已验证。

- [x] 有镜头、部分匹配、待确认、缺镜、仅资料和未完成的待对照可以区分。资料不进入缺镜分母，同素材归属多条时不重复统计。
- [x] 茶几抽屉不能用地柜抽屉，木腿特写不能当整体搭配。只看到产品静态时，不能声称做过操作或测试。支持查看落选或待核对原因。
- [x] 写稿只消费实际选中的事实及适用型号，部分勾选保留。取消的参数不会由概括、组标题或其他配置回流，旧脚本保持冻结。
- [x] 同任务两个批次分别对照。废片、有效片段、平台、来源状态或卖点版本变化时，不沿用失效匹配。保留人工锁定。

回归重点为 scripts/viral-comparisons.test.ts、scripts/viral-copy-run.test.ts。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

2026-12-18 实施完成（impl-t04，分支 `summary-c/t04`，基于集成分支 `ec77c47`）。提交：`e75cb16` 领取（Execution claimed，仅改本文件）；`fcd2500` 实现+测试+after-t04 日志；随后文档/工单证据提交。**未推送远程、未建 PR、未部署。** 收尾 `git merge integration/selling-point-summary-c --no-edit`：集成 tip 仍为 `ec77c47`，结果 `Already up to date.`；合并后 `npm run typecheck` 0 与受影响 6 套单测 6/6 PASS（`docs/verification/selling-point-summary-c/after-t04/after-merge-typecheck.txt`、`after-merge-tests.txt`）。

### 实现与导出接口

- 新增 `lib/live-mixcut/viral/selling-point-comparison.ts`：
  - 版本常量：`VIRAL_SELLING_POINT_COMPARISON_VERSION='viral-selling-point-comparison/1'`、`VIRAL_COPY_EVIDENCE_VERSION='viral-copy-evidence/1'`；状态标签 `VIRAL_SELLING_POINT_COMPARISON_STATUS_LABELS`（`pending=待对照`、`matched=有镜头`、`partial=部分匹配`、`uncertain=待确认`、`missing=缺镜`、`info_only=仅资料`）与需求级标签 `VIRAL_SELLING_POINT_REQUIREMENT_STATUS_LABELS`。
  - 读取/纯函数：`readViralSellingPointComparisonView(db,projectId,batchId,{libraryId?,platform?,pointsView?,materialView?})`、`readViralCopyEvidence(db,projectId,batchId,{platform?,libraryId?})`、`buildViralSellingPointComparison(input)`、`viralFootageHintsForFacts(view,comparison)`；导出类型 `ViralSellingPointComparisonView`、`ViralSellingPointThemeComparison`、`ViralSellingPointRequirementComparison`、`ViralSellingPointEvidenceAssessmentItem`、`ViralSellingPointThemeCandidate`、`ViralSellingPointCandidateMaterialSummary`、`ViralSellingPointComparisonCounts`、`ViralSellingPointComparisonScope`、`ViralCopyEvidenceView` 等；`comparisons.ts` 重导出同名函数/类型，`GET /api/live-mixcut/viral/comparisons` 自动返回 `comparisonVersion` + `sellingPointComparison`（并支持可选 `platform` 查询参数）。
- `comparisons.ts`：旧 `ViralComparisonsView` 字段与 `voice_line_review` 全保留；有 02 摘要时走确定性模型，旧 `points`/`needsFootage`/`sellingPointMaterials` 由确定性结果合成（待对照/仅资料不伪造有镜头或补拍）；`refreshViralComparisons` 定向模式只读确定性对照（不调用文本模型猜卖点匹配、不写旧 `selling_point_materials` 行），独立口播台词对照仍按原缓存能力执行，无素材/素材未分析完保持 `skipped` + 先分析素材原因；`compareSellingPointsWithMaterials` 在含可见要求的摘要库上显式拒绝（不调模型），旧无摘要库保持兼容路径。
- 证据/素材追溯：`material-selling-point-evidence.ts` 只导出既有 `actionDirectionCheck` 与 `SELLING_POINT_DOUBT_REASON_PATTERN` 复用（03 归一化语义不变）；`material-catalog.ts` 的 `ViralMaterialItem` 增加可选 `bindingId/sourceId/sourceKind/sourceName/sourcePath/sourceHealth/sourceAvailable/usableRangeOrigin/rangeStatus`（旧快照缺省可读，旧对照指纹不变）。
- 写稿边界：`copy-run.ts` 的 `collectSetup` 对目标摘要库只消费确定性 `viralFootageHintsForFacts`（不再读旧 `sellingPointMaterials` 文本匹配）；`copywriter.ts` 所有平台都调用 `copyPointsForPlatform` 重算当前平台 hasFootage；`copy-focus.ts` 空 `materialCodes`+显式 `hasFootage:null` 不冒充缺镜；`copy-plan.ts` 的 `candidateActionsFromMaterials` 对 `footageVerified=true` 只认确定性候选（空=无验证候选），不按卖点标题/编号匹配素材文字标签兜底，旧数据无标记保持兼容 fallback。`readViralCopyEvidence` 只返回已勾选事实（含原文/限定/证据位置）、引用事实全部勾选的完整主题、全选时才有的 `productSummary`、以及仅来自完整主题的候选/候选素材；部分勾选主题的标题、详解、要求、候选及未勾选参数不进入视图/冻结/提示词。
- 未改 `line-matching`、未新增表/列/迁移；未实现 07 完整卖点库 UI、08 人群痛点、09 三栏 UI、10 提示词大改、05 调度。

### 状态、计数与失效口径（确定性，无付费调用/无写库）

- **完整性门槛**：当前批次/可选平台范围内的可用画面素材（非口播、正式来源在线、未停用、非预览、有编号）须全部具备当前卖点库版本/摘要/需求指纹匹配的完整 03 定向证据、有效片段就绪且无进行中编排运行；否则整体 `pending`（待对照），核心主题/要求全 `pending`、候选为空，不提前标缺镜。摘要仅资料时为 `mode=info_only`、主题 `info_only`（不计分母）。
- **完成后的判定**：逐条「要求×素材身份」重核已持久化证据，不信任仅 `supported`：`supported`+合法 1-based 图号+原片时间落入当前有效片段（`usableInUs<=t<usableOutUs`）+无方向/部件/景别/静态操作/疑点 → `candidate`；方向相反（复用 03 校验）、部件不符（地柜/茶几/床头柜抽屉互斥等）、整体搭配 vs 木腿局部特写、静态展示冒充操作/测试（动作概念未出现于证据动作）、遮挡/方向不明/不符疑点、`partial/uncertain`、03 因冲突降级 `unsupported` → `review`（待核对，原因可回看）；明确未看到/不支持且无冲突或证据时间全在范围外 → `rejected`（落选原因）。
- **状态**：要求级任一 review → `uncertain`（待确认优先，即使另有 supported 候选）；否则有候选 → `matched`；全落选 → `missing`。主题级任一要求 uncertain → 主题 `uncertain`；全部 matched → `matched`；部分 matched 无 uncertain → `partial`；全部 missing → `missing`；仅资料 → `info_only`；门槛未过 → `pending`。
- **计数**：`counts.themes.total`（含仅资料）/`visible`（覆盖率分母，仅含可见要求核心主题）/`matched/partial/uncertain/missing/pending`/`infoOnly`；`counts.requirements.total/visible`（需求分母）+ 各状态；`counts.materials.eligible/withCurrentEvidence/pending/requirementCandidateCount`（要求×素材身份）/`distinctCandidateMaterials`（跨要求/主题按 assetId+contentFingerprint 去重，同素材多条只计 1）；`scope` 给出版本、batchId、platform、libraryRevision、materialRevision、totalThemes/visibleThemes/infoOnlyThemes/totalRequirements/visibleRequirements、scopeNote 及确定性 `materialScopeFingerprint`/`comparisonFingerprint`。
- **追溯**：候选/待核对/落选条目含 libraryId/revision、themeId/title、requirementId/text、factIds/requirementFactIds、material（assetId/contentFingerprint/logicalCode/bindingId/sourceId/sourceKind/sourceName/sourcePath/sourceHealth/available/usableInUs/OutUs/usableRangeOrigin/rangeStatus/platforms）、evidenceBindingKey/evidenceVersion/evidenceMethod/summaryFingerprint/requirementsFingerprint、原始 `evidenceStatus`+重核 `status`、subject/part/direction/observedAction/result、1-based `evidenceFrames`+`evidenceTimesUs`（03 映射后的原片时间；候选仅列当前有效片段内可用图号/时间）、reason/supportReasons/opposeReasons/uncertainReasons/reasons。
- **失效与隔离**：只读当前数据实时重算，无对照快照写入；平台/废片/离线/人工有效片段/当前绑定与原片位置/素材内容/卖点库版本任一变化都会改变范围或证据匹配：重算为当前状态或回到 `pending`/失效；旧候选不沿用；批次间各自指纹/候选/计数隔离；人工锁定（`selection_rules` 固定主片/指定）不被读写对照改动，最终配镜仍由既有 `line-matching` 核验。

### 真实测试与构建结果（隔离临时数据根、合成视频、固定假模型；未碰真实库/素材/收费模型）

- `npm run typecheck` → 退出 0（`after-t04/typecheck.txt`；合并后 `after-merge-typecheck.txt` 退出 0）。
- `npx eslint <全部改动 TS/MJS 文件>` → 退出 0，**0 errors / 4 个既有 warning**（`copywriter.ts` 3 个未使用旧导入、`material-catalog.ts` 1 个既有 `_unused`；无新增）（`after-t04/eslint-touched.txt`）。
- `npm run lint`（全仓）→ 退出 1，**75 problems（31 errors，44 warnings）**；基线为 76（32 errors/44 warnings），仅将已改动测试 `scripts/viral-copy-run.test.ts:446` 原有 `Record<string, any>` 改为显式类型（断言未改），少 1 个既有 error，无新增（`after-t04/lint-full.txt`）。
- 新增 `scripts/live-mixcut-selling-point-comparison.test.ts` → **PASS 1/1**（8s；最终复跑 6s）。用例覆盖：①M84 放入候选完整字段追溯；M85 取走对放入要求为待确认/0 候选；人为改持久化 `supported` 的反向 M86 仍拦截；静态置物 M83 不足；静态/轻抚不能冒充按压回弹测试；②六状态、仅资料不入分母、部分匹配/缺镜/待确认优先、计数去重（2 条要求候选 vs 1 个去重素材）、scopeNote；③地柜 vs 茶几抽屉部件不符、木腿特写 vs 整体搭配景别/主体不符、证据图 1 时间 0s 不在 0.6–2.5s 范围→rejected 原因；④待对照不标缺镜、重复读取 deepEqual+DB 行数不变、补证/追加未分析素材回 pending/补齐完成、编排 running→待对照、换卖点库版本旧证据不套用/旧版独立、同任务两批隔离；⑤人工范围变化候选失效/放宽重命中、废片/离线/平台变化重算、新增来源绑定切换 bindingId/sourcePath+指纹变化、人工固定主片规则保留且 line-matching choices 仍生效。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-selling-point-comparison.test.ts scripts/viral-comparisons.test.ts scripts/viral-copy-run.test.ts scripts/viral-copy-plan.test.ts scripts/viral-selling-points.test.ts scripts/viral-copy-single-pass.test.ts` → **PASS 6/6**（8/5/15/1/19/1s；合并后 8/5/15/1/20/1s，`after-t04/core-regression-tests.txt`、`after-merge-tests.txt`）。
- 更广相关回归 `viral-copywriter.test.ts`、`viral-material-catalog.test.ts`、`viral-planner.test.ts`、`viral-schedule.test.ts`、`viral-review-confirm.test.ts`、`viral-review-edit.test.ts`、`viral-voice-preallocation.test.ts`、`viral-voice-quota.test.ts`、`live-mixcut-material-selling-point-vision.test.ts`、`live-mixcut-material-view.test.ts` → **PASS 10/10**（`after-t04/wider-regression-tests.txt`）。
- `npm run build` → 退出 0，68.8 s（worktree 隔离 `.next`；`after-t04/build.txt`）。
- `node scripts/viral-comparisons.playwright.test.mjs`（隔离短路径 `.t04tmp` TEMP + `after-t04/playwright` 证据）→ **PASS**，17.0 s，产出 report.json、5 张截图、server.log（`after-t04/playwright-comparisons.txt`）。
- **既有 Playwright 适配说明**：步骤 6 旧断言（提取后自动对照 state=completed、文本对照+口播各 1 次、旧 sellingPointMaterials.result 写缓存）正是本单要求禁止的“AI 仅凭文案升级已验证”旧契约。已改为更严格的新断言：自动对照 `state='pending'`、消息待对照+定向证据；只新增 1 次 `voice` 调用，全流程 `materials` 文本匹配仍仅旧版本兼容的 2 次；GET 返回 `sellingPointComparison.mode=targeted/status=pending`、主题待对照、候选 0、`sellingPointMaterials.result=null/stale=false`、`voiceLineReview.stale=false`。其余 UI/播放/修正断言未改并全部通过；步骤 7 未分析批次仍 skipped+先分析素材。未删弱断言。
- 说明：首次 Playwright 失败系测试临时目录放在过深 docs 路径触发 Windows 长路径使 sharp 读不到详情页 jpg（非产品缺陷）；改用 worktree 根 `.t04tmp` 后通过（已清理）。调试用的临时日志已全部回退。

### 验收逐项证据

- [x] **只读候选和依据 / 追溯 / 不生成人群不写稿不替代配镜**：`readViralSellingPointComparisonView`、`readViralCopyEvidence` 全程不写库、不调模型（新测第 4 节 DB 行数不变+重复读取 deepEqual；`viral-comparisons.test.ts` 16 定向 refresh 0 次文本模型猜匹配、不写旧对照表）；完整字段断言见新测第 1 节；`line-matching.ts` 未改动。
- [x] **M84/M85/静态三例；AI 不能仅凭文案升级候选**：新测第 1 节 1a–1e（M84 matched 有镜头/候选；M85 及人工改 supported 的 M86 反向→待确认非候选；M83 静态→待确认不足；静态/轻抚不能替代按压回弹测试）；`compareSellingPointsWithMaterials` 定向库拒绝且 `refreshViralComparisons` 只调用口播对照（`viral-comparisons.test.ts` 16、Playwright 步骤 6）。
- [x] **六状态/资料不入分母/同素材去重/范围口径**：新测第 1–2 节断言六个中文标签、仅资料不入 visible、partial/missing/uncertain 优先、requirements 与 themes 计数、`requirementCandidateCount=2` vs `distinctCandidateMaterials=1`、`scopeNote`；第 4 节 pending 不计入 matched/missing。
- [x] **部件/景别/静态限制与落选待核对原因**：新测第 3 节（茶几抽屉 vs 地柜抽屉、木腿特写 vs 整体搭配、范围外图号 rejected）与 1d/1e；`reviewCandidates`/`rejected`/reasons 均返回。
- [x] **写稿只消费已选事实及适用型号、部分勾选保留、取消参数不回流、旧脚本冻结**：`viral-copy-run.test.ts` 8（readViralCopyEvidence 仅 3 已勾选事实/仅完整勾选主题/th-w-3 部分主题无候选；序列化及实际冻结与草稿提示词均不含头层牛皮/2.5 毫米/隐藏暗格/防猫抓/5 万次/产品概括/组标题；旧 legacy 对照行宣称 M42 被忽略；实际写入后取消勾选+停用素材+刷新对照，旧 frozenJson/旧脚本 title/bodyText/notes 不变）；`viral-copy-plan.test.ts` 新块（空验证候选不按标题兜底；旧数据兼容保留）；`copy-run/copywriter/copy-focus/copy-plan/material-catalog` 边界修复见上。
- [x] **两批隔离/各类变化不沿用失效匹配/人工锁定**：新测第 4 节（新卖点库版本旧证据不套用、旧版可独立回读、同任务两批独立 pending/missing 不串用）与第 5 节（人工范围排除证据→候选失效、放宽重命中；废片停用/恢复；来源 offline/healthy；平台淘宝/小红书/抖音重算不沿用旧命中；新增更靠前来源绑定切换 bindingId/原片位置与指纹；人工固定主片规则在读取/刷新/停用素材后保留且 `formulaLineManualChoices` 仍映射原片）。

### 兼容 / 已知风险

- 旧无摘要卖点库仍走 `viral-comparisons/1` 兼容路径与 `voice_line_review`（原 1–15 测试及旧 Playwright UI 断言未弱化通过）；有摘要库的旧 `sellingPointMaterials` 字段仅为兼容合成（待对照/仅资料为 null，不伪造有/无镜头）；旧 UI `SellingPointPanel` 未改（07 范围），07/08 应使用新 `sellingPointComparison`/`readViralCopyEvidence`。
- 确定性词表（方向互斥复用 03；部件词/动作概念/整体局部词为保守子集）可能把同义但词表未覆盖的动作判为待确认（保守不误放行）；真实模型语义质量留 12/在线合规样本验收。
- 「应分析可用画面素材」口径为非口播正式在线未停用素材（当前平台范围）；如 05/07 需额外排除某类，可扩展范围参数/口径（scopeNote 已明示）。
- 无新增持久化快照表（遵守 ADR 0012 精简结构与 comparisons kind CHECK）：纯确定性读取以 `comparisonFingerprint` 供上层去重，不产生付费调用/写库；旧脚本冻结由既有运行快照保证并已测试。
- 全仓既有 31 errors/44 warnings lint 未修（超出本单范围）；`viral-selling-points.playwright.test.mjs` 基线既有「生成脚本」视口失败未在本单处理或复跑。
- 全部验证在隔离 temp 数据根/合成短视频/固定模型响应，未接触真实生产数据、用户素材或收费模型。
