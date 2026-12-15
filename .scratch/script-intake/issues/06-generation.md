Status: ready-for-agent
Execution: resolved
Blocked by: 03

# 06 无编号成稿进入逐句配镜，保留旧稿指定镜头

依据 [功能规格](../spec.md)。

先用混合批次做最小生成实验。检查 `lib/live-mixcut/formula/` 下 `script-readiness.ts` 对空 codes 的阻断、`generation.ts` 的 matchingScripts、`analysis-scope.ts` 的素材范围、`line-matching.ts` 与 `components/live-mixcut/formula/FormulaGenerationSettings.tsx`。对齐界面、服务端检查、冻结请求和后台执行。按稿区分已指定镜头与生成时自动配镜。

有有效平台就沿用，没有时在生成设置统一选择，不猜平台，不覆盖旧稿已有平台。仅传正文作为朗读和字幕文本来源。用可复现的配镜模型和合格素材测试实际交接。

## 验收条件

- [x] 同批勾选旧公式稿和两字段新稿，旧稿仍遵守人工编号顺序，新稿实际进入逐句配镜，未选稿不参与。平台限制生效。
- [x] 有合格素材时能产生有效配镜结果。无候选、原指定素材失效、匹配失败沿用已有缺口或重试提示，不伪造编号，不放松旧检查。
- [x] 正文已含标题前缀时原句保留。用独有标记验证标题、钩子、反馈和生成口令没有额外进入朗读与字幕。

## Comments

### 2026-12-15 工单 06 实现与验证

- 逐稿分流：新增 `formulaScriptRequiresLineMatching`，`matchingScripts` 不再读取整批文件名或批次级 AI 标记，只按单稿 `requiresLineMatching`/`origin` 分流。旧公式稿保留原 `codes` 顺序，由 `planFormulaFixedLineMatching` 按冻结素材与平台确定性核验，不调用配镜模型；两字段与 AI 稿移除旧编号后进入 `planFormulaGenerationLineMatching`。生成请求按 `(scriptKey, copyIndex)` 取配镜文档，未选稿不进入请求；后台请求创建时即写入旧稿固定配镜依据并保留自动稿句位，后续 `stage-executor` 只为自动稿调用模型，`selection-store` 不把固定稿当后台匹配未完成。
- 统一平台：`FormulaSettings.platform` 持久化并兼容旧客户端省略字段（保留原值）与显式清空；`FormulaGenerationSettings` 为缺平台新稿提供统一平台选择器，生成按钮在未选时禁用，选择器提示不覆盖已有有效平台的旧稿。`GET /formula/script-readiness` 接收界面即时 `platform` 参数，未保存选择也参与只读判断。`createFormulaGenerationRequest` 在服务端校验每个已选稿的有效平台，缺少时拒绝；无平台的已选稿在冻结脚本副本上写入有效平台，已有有效平台的旧稿原样保留，`settings.platform` 一并冻结。`analysis-scope` 对自动稿按冻结平台筛选候选编号，不把其他平台素材算进候选池；`line-matching`、`pipeline-v2`、`selection-v2`、`shot-gap-suggestions` 与声音/字幕材料链均按有效平台过滤。
- 就绪与缺口：`readFormulaScriptReadiness` 将自动配镜稿视为「生成时配镜」，无固定 `codes` 时不再误报「还没有配镜」；旧公式稿缺固定编号明确报「缺少固定编号公式」，错平台、废片、不可用及原指定主片失效继续阻断并给出原因。自动稿保留待配镜句检查；无素材生成仍可成立并形成 `no_candidate` 草稿缺口，模型失败继续形成 `match_failed` 并可按条重试（固定稿重试接口明确拒绝）。旧稿人工指定素材失效时锁定原素材并留缺口，不换同号或其他候选。
- 文本边界：标题独立保存、展示和冻结，配镜只读 `bodyText`；逐句配镜、AI 判断、定声音与配音/字幕来源的脚本文案均只取正文。用五列样表（标题、文案、钩子、反馈、生成口令）预览后追加的测试稿验证钩子/反馈/口令标记不进入请求、配镜提示或声音计划；正文首行含标题前缀时原句完整保留，不被剥离或重复加入。

测试命令与结果：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-line-matching.test.ts scripts/live-mixcut-script-line-shots.test.ts scripts/live-mixcut-generation-boundary-snapshot-v2.test.ts scripts/live-mixcut-script-generation.test.ts scripts/live-mixcut-settings.test.ts scripts/live-mixcut-script-contract.test.ts scripts/live-mixcut-script-append.test.ts scripts/live-mixcut-script-review.test.ts scripts/live-mixcut-input-revision.test.ts`
  结果：`11/11 通过`。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-generation-material-snapshot.test.ts scripts/live-mixcut-voice-pipeline.test.ts scripts/live-mixcut-shot-gap-draft.test.ts scripts/live-mixcut-import-into-gap.test.ts scripts/live-mixcut-manual-shot-recovery.test.ts`
  结果：`5/5 通过`。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-selection.test.ts scripts/live-mixcut-selection.test.ts scripts/live-mixcut-ranges-rotation.test.ts scripts/live-mixcut-manual-replacement.test.ts scripts/live-mixcut-replacement.test.ts scripts/live-mixcut-automatic-detail-shots.test.ts scripts/live-mixcut-material-readiness.test.ts`
  结果：`7/7 通过`。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-rewrite.test.ts scripts/live-mixcut-script-editing.test.ts scripts/live-mixcut-external-narration.test.ts scripts/live-mixcut-import-session.test.ts`
  结果：`4/4 通过`。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-placement-boundary-acceptance.test.ts`
  结果：`1/1 通过`。
- `npm run typecheck`
  结果：退出码 0，`tsc --noEmit` 无错误。
- 合并 `spec/script-intake`（含工单 05，`61bf3be`）解决 `FormulaGenerationSettings.tsx` 与 `script-contract.ts` 冲突后复跑：
  - `live-mixcut-generation.test.ts live-mixcut-line-matching.test.ts live-mixcut-script-generation.test.ts live-mixcut-script-readiness.test.ts live-mixcut-settings.test.ts`：`5/5 通过`。
  - `live-mixcut-generation-material-snapshot.test.ts live-mixcut-voice-pipeline.test.ts live-mixcut-shot-gap-draft.test.ts live-mixcut-import-into-gap.test.ts live-mixcut-manual-shot-recovery.test.ts`：`5/5 通过`。
  - `live-mixcut-script-contract.test.ts live-mixcut-script-append.test.ts live-mixcut-script-review.test.ts live-mixcut-input-revision.test.ts live-mixcut-script-ai-mixed-copies.test.ts live-mixcut-script-review-edit.test.ts live-mixcut-script-review-edit-api.test.ts live-mixcut-script-line-shots.test.ts live-mixcut-generation-boundary-snapshot-v2.test.ts`：`9/9 通过`。
  - `npm run typecheck`：退出码 0。

关键证据（临时隔离 SQLite、真实 ffmpeg 短视频和人工有效片段；模型均为可复现测试替身）：

- `live-mixcut-script-generation.test.ts`：混合批次同批勾选旧六列稿两篇（其中一篇正文带标题前缀）与新稿、未选一篇新稿。仅两篇新稿各触发一次配镜模型；旧稿输出槽位为 `['D1','D2']`，未选稿无输出；统一平台为小红书时模型只见 `X1`，旧抖音稿仍取抖音素材，新稿错平台候选变为空槽；冻结请求记录 `settings.platform='小红书'`、旧稿平台 `抖音`、缺平台新稿平台 `小红书`，而库内新稿仍无平台。五列预览的钩子/反馈/口令标记不出现在请求、配镜提示或声音计划；后台上机路径验证旧稿固定依据与自动稿模型调用互不干扰、定声音阶段双方材料各守自己的平台，旧稿人工主片错平台留 `no_candidate` 缺口且不调模型，自动稿无素材时保留句位并形成普通缺口。
- `live-mixcut-script-readiness.test.ts`：缺平台时自动稿为 `blocked` 且出现全局平台提示，服务端生成请求被拒；即时 `platformSelected='小红书'` 时自动稿立即转为 `ready`；旧稿缺固定编号报缺固定编号而非未配镜，旧稿错平台素材仍被拦住，旧抖音稿沿用自身平台可用；固定稿失效/废片检查保持。
- `live-mixcut-line-matching.test.ts`：显式逐稿元数据下验证模型候选、动作区间、平台、停用、人工指定失效、模型超时/无效重试、缓存复用与后台首份配镜；无合格候选保留句位与 `no_candidate`，模型失败保留 `match_failed` 并可按条重试且不覆盖新结果。
- `live-mixcut-generation-material-snapshot.test.ts`、`live-mixcut-voice-pipeline.test.ts` 与 `live-mixcut-generation-boundary-snapshot-v2.test.ts`：既有素材快照、冻结边界、执行判断与声音/字幕链路回归通过；平台过滤后的判断池与定声音材料不再混入其他平台素材。

范围说明与风险：

- 本工单未做 07 的全页面端到端验收；`FormulaGenerationSettings` 的平台选择、禁用与即时就绪交互已贯通并通过类型检查，建议在 07 中补浏览器实测。
- 既有相邻回归 `scripts/live-mixcut-script-handoff.test.ts` 仍在第 409 行因 `xhsFilm` 为 `undefined` 失败（工单 01 已记录的基线问题），本单未改动该链路。
