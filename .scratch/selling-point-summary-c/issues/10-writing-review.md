Status: ready-for-agent
Execution: resolved
Blocked by: 09

# 按选题写稿，自动进入审脚本表并保护人工修改

[实施规格](../spec.md) · [流程说明](../全流程说明.md) · [正式剪辑保护](../editor-regression.md)

把 09 保存的计划接入现有正式写稿、审稿和确认路径。按 ADR 0011 复用首稿与局部修补。保留文风和节奏，提升每条稿件对真实使用场景与购买顾虑的解释。保留旧稿兼容入口及现有写稿试验，避免同一用户输入同时跑两套计划。

优先检查 lib/live-mixcut/viral/ 下的 copywriter.ts、copy-plan.ts、copy-run.ts、copy-check.ts、confirm.ts、review-edit.ts，WriteScriptPanel.tsx、FormulaScriptReviewPanel.tsx、FormulaImportPanel.tsx。根据当前分支核对实际位置，原型只用来理解用户操作。

## 验收

- [x] 点击「AI 写脚本」才提交计划及已选事实快照。请求实际包含指定场景、痛点、购买理由、镜头依据、声音方式和模板。人群推测不会冒充真实顾客经历，平铺规格、仅替换称呼或虚构效果有具体提示。
- [x] 同一模板和床头置物分别生成三种针对性文案，能回答不同问题，不能只改开头称呼。允许原模板非痛点开场。沿用口播台词、原声、字数、重合度和既有黄标／硬性检查，不增加串行全文重写。
- [x] 写稿显示逐条状态和整体进度，完成后当前批次自动打开审脚本表；部分成功可先审成功稿，只重试失败项。全失败、取消与切批不丢稿、不跳错页面、不会重复计费。
- [x] 左侧按序号和首句勾选，右侧读改连续全文和标题，展开可追溯本稿选题依据。单条重写可撤销；返回改策划不覆盖手改稿，整批覆盖前明确范围，失败保留旧稿。不得在审脚本表塞入时间轴和逐句换镜。
- [x] 保留追加、历史脚本、外部稿与手动脚本路径。勾选、份数、修订和换行在返回或重启后按既有保存语义恢复。空正文、冲突、保存失败不误送生成。

在 scripts/ 下优先扩展 viral-copy-single-pass.test.ts、viral-copywriter.test.ts、viral-review-confirm.test.ts、live-mixcut-script-review-edit.playwright.test.mjs 和写稿中断场景。记录命令、使用的隔离数据和未覆盖范围。

## Comments

- 2026-12-18 实施与验证完成（`summary-c/t10`，起点 `c6d7e90`、领取 `f91abaa` 之上；未推送/未建 PR/未部署）。验证记录：`docs/verification/selling-point-summary-c/t10.md`、证据 `docs/verification/selling-point-summary-c/after-t10/`（typecheck/eslint/lint-full/schema-check/unit-tests/build 日志与 5 套 Playwright 报告/截图/日志）。原 implementer 未提交成果全部保留；`.t10tmp` 已清理且未提交。
- 接口与真实复用链路：09「AI 写脚本」→ `TopicPlanningPanel` 经 `onWriteScripts`（或受控桥）调 `FormulaImportPanel.handleTopicWriteScripts` → 必先 GET 既有总览；已有稿时先弹「确认本次写稿范围」→ 显式 POST `/api/live-mixcut/viral/topic-plan/write-runs`（`planIds/expectedRevision/providerId/mode/confirmOverwrite/confirmManualOverwrite`，不含正文）→ `startViralTopicWriteRun` 校验策划修订/就绪并冻结每计划快照与输入指纹 → `executeTopicRun` 复用既有 `writeViralCopy`（1 首稿 + ≤1 局部修补、并发限速、`COPY_MAX_CALLS`）→ 继续落同一正式表 `live_mixcut_viral_write_runs`/`live_mixcut_viral_scripts`（`frozenJson.source='topic-plan'`、`notesJson` 含 `topicPlanId/topicPlanRevision/topicInputFingerprint/attempts/manualEdited/rewritePrevious`）。进度 GET 走 `/api/live-mixcut/viral/topic-plan/write-runs`；编辑/重写/撤销/重试/取消/继续走既有 `/api/live-mixcut/viral/write-runs` PATCH（`edit_draft` 透传 title，新增 `rewrite_draft/undo_rewrite/retry_failed`，topic 运行上 `cancel/continue/retry` 内部转发 topic 引擎）。`readViralDraftReview` 返回 `source='topic-plan'` 等；`readViralReviewView`/`scheduleViralReview`/`confirmViralScripts`/`prepareViralDraftGeneration` 直接读同表，无需 11 另建链路。
- 给 11 交接：审稿「去生成设置」沿用 `ViralDraftSelection { runId, scriptIds, ready }`，仅 `canEdit && !editor && 已选>0 && 无空正文/标题` 才 ready；`prepareViralDraftGeneration` 再硬校验空正文/标题（409）。`append` 默认保留旧稿、相同指纹跳过不计费、快照变化追加新稿；`replace` 需显式确认且手改稿需 `confirmManualOverwrite`，仅新稿成功后隐藏旧稿，失败/取消不删旧稿。`rewrite_draft` 只支持 topic 冻结快照；旧非 topic 运行保持既有编辑/单条重试，`retry_failed` 仅 topic 且路由有守卫。
- 收尾修补：复核发现 `ViralDraftReview` 新头部「重试失败项」对旧写稿部分失败也显示，点击后会把旧失败稿回队并误入 topic 引擎（旧路径回归）；已改为仅 `isTopic` 显示、旧写稿继续失败稿上「重试这一条」，路由 `retry_failed` 增加 `isViralTopicWriteRun` 守卫；`viral-copywriter` e2e 增强旧路径断言（仍有 `draft-retry-one`、无 `draft-retry-failed`）。同时在 topic 写稿 e2e 补充取消确认不删手改稿/不发 POST/不调模型断言。
- 真实命令与退出码（均在最终树、隔离数据根/合成夹具/本机回环假文本模型，未连真实收费模型/生产库）：`npm run typecheck` 退出 0；`npx eslint <改动/新增 16 文件>` 退出 0、0 problems；`npm run lint` 退出 1，既有基线 **31 errors / 40 warnings**（无新增，改动文件无报错）；`node scripts/fixtures/legacy-schema/build-lean-schema-sql.ts --check` 退出 0；`node scripts/live-mixcut-port/run-tests.mjs scripts/viral-topic-writing.test.ts scripts/viral-copywriter.test.ts scripts/viral-copy-run.test.ts scripts/viral-copy-single-pass.test.ts scripts/viral-copy-check.test.ts scripts/viral-review-edit.test.ts scripts/viral-review-confirm.test.ts scripts/viral-topic-plan.test.ts scripts/viral-topic-plan-api.test.ts` 退出 0、**9/9 PASS**；`npm run build` 退出 0（Next 16.2.7 compiled successfully，`Standalone static assets synced.`）。之后运行 5 套 Playwright 全 PASS：`live-mixcut-topic-writing-review`（最终构建；report：2 次写稿 POST append/replace、`draftCallCount=10`、`repairCallCount=0`、page/fixture errors 均空）、`live-mixcut-topic-planning-ui`（09 适配）、`viral-copywriter`、`viral-review-edit`、`viral-review-confirm`，证据在 `after-t10/` 对应目录/日志。
- 验收逐项证据：①点击前后：e2e 点击前 0 写稿 POST/0 draft 调用、POST 体 only 计划/修订/模型、无正文；单测场景 1 + e2e 断言真实首稿请求带不同场景/痛点/买家问题/角度/解法/利益/人群假设边界/声音方式/份数/主卖点/原文限定/适用款/证据图号/候选与模板（模板/候选断言在单测场景 1），未选/未勾选事实不进入。②三稿差异化/检查：单测场景 1–3、7（三稿不同、只换称呼判 duplicate_copy 并给第几句位置、一次修补后失败、无串行全文重写；`unproven_promise`/`measurement_claim`/`unverified_demo`/`flat_spec`/`audience_label_only` 与位置、非痛点开头合法）。③进度/自动转审/失败取消幂等：单测场景 4–5（部分成功只重试失败、全失败重试、取消保留成功/继续不重跑、同输入 reused 不新建不计费、改单条 append 只新增该条）+ e2e 第 1/5/6 步（进度、自动打开审稿、重试失败项、刷新恢复不重发）；切批/离页不强跳由 `batchIdRef/stepRef/scriptTabRef` 守卫覆盖，未单独 e2e 复现竞态。④审稿只审文字/依据/手改：e2e 第 2/3/4 步（无 video/img/逐句配镜、只读选题依据展开、标题+全文+换行手改、空正文/标题阻止、编辑中禁用去生成、重写一次并刷新后撤销恢复手改与其他稿不变）；单测场景 6（乐观锁 409、失败旧稿保留、新连接落库持久化、撤销恢复）。⑤覆盖/旧路径/交接：单测场景 5（append 保留手改/旧稿、replace 未确认/未确认人工均拒且旧稿不动），e2e 第 5/6/7 步（范围确认、取消不删不发、覆盖人工需勾选、部分失败保留旧稿、去生成设置 `settings-selection-summary`）；`viral-copywriter`/`viral-review-edit`/`viral-review-confirm`/09 e2e 全 PASS（旧导入/手动/追加/旧写稿路径保留）。
- 已知风险/未覆盖：真实模型输出质量与 `topic-copy-check` 规则误报/漏报未评估（全部回环假模型/构造文案）、未连真实收费模型/生产库；工单 11 的正式生成设置各参数/配镜/制作/时间轴/审片，以及工单 12 的桌面/完整剪辑/正式导出回归不在本单验证范围（只验证选稿交接与 `prepareViralDraftGeneration` 空稿/标题守卫）；`append` 跨运行重编号（与旧路径一致，同一运行内重写/撤销保持 id 顺序）；审稿表头/进度轮询每个 900ms 额外 GET overview（含快照，未做增量投影，读失败不阻断主链路）；切批竞态未单独 e2e；全仓 lint 仍为既有 31 errors/40 warnings 退出 1，构建保留既有 `next.config.ts` Turbopack NFT warning（退出 0）。
- 合并：收尾核对 `integration/selling-point-summary-c` 最新 tip 仍为 `c6d7e90`，本分支起点已包含；提交后执行 `git merge --no-edit integration/selling-point-summary-c`（无新 tip 时 Already up to date / 无冲突无新增合并提交），并在最终回报记录复跑的最小测试。详见 `t10.md`。
