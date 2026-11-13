# 09：有效片段、说明与资料修正

Status: ready-for-agent
Execution: resolved
Blocked by: 08 批量分类与撤销

依据：[实施规格](../spec.md) · [父任务 01](../issues/01-material-folders.md)。本任务已获用户确认；前置依赖全部完成后可领取。

**What to build:** 在次级入口修改有效片段、说明、平台和已有资料，保存后预览与资料读数立即一致，并可撤销；主界面仍优先留给画面。

**依赖原因：** 依赖 08 提供的统一保存／撤销契约，以及其前置 04 的真实素材页面；不需等待脚本功能才能验证编辑闭环。

**规格覆盖：** 用户故事 43、46、47、49、51、52、53；实施决定 4、9、10、13。

## 验收条件

- [x] 「片段／说明」承接有效片段与画面说明；编号、平台、类型等修正在次级详情承接，不新增常驻大表单或必填步骤。
- [x] 有效片段必须在真实媒体时长内且起点小于终点；非法值保留输入并说明原因，不写出界面一份、下游另一份范围。
- [x] 保存后原片／有效片段预览及统一资料入口读取同一生效范围和说明；刷新、重启及同素材其他来源的读数一致。
- [x] 人工范围和说明分别覆盖对应字段，不改变用途、身份和来源；动作打点、原声清洗边界与必要事实保留并参与现有检查。
- [x] 平台限制可查看和纠正；已有编号和类型编辑通过明确资料入口处理，不因文件夹变化或画面风格自动改限制与编号。
- [x] 修改类型或原声相关资料不能制造实际转写、悄悄发起模型调用或将未识别标成完成；需要补分析的缺口清楚显示。
- [x] 成功编辑接入 08 的最近一次撤销；保存失败、版本冲突与只读批次处理一致，不能用旧表单覆盖后来完成的分析。
- [x] 实际业务资料版本随有效修改推进，已冻结记录不被就地更新；用真实媒体和数据库验证边界、回读、撤销与字段隔离。

## 实施边界

交付编辑到预览／资料读取的完整路径。后续写文案和实际生成采用这些资料由 10、11 负责验证，不在此票提前改生成规则。

## 验证与证据

主浏览器验收覆盖合法与非法范围、保存和撤销；公开资料接口验证版本及其他字段不被覆盖。实际取段一致性在 11 延伸验证。

每张任务独立通过其验收和适用回归，不能把功能测试或失败处理全部推到最后。完成后在 Comments 记录实际证据，再按项目约定更新执行状态。

## Comments

- 2026-11-13：依据已认可的 v2 规格拆分；等待用户确认本组任务的粒度与依赖。尚未领取或实施。
- 2026-11-13：用户确认“按这版发布（推荐）”；已发布为 ready-for-agent，尚未领取或实施。
- 2026-11-13：已实现次级「片段／说明」弹层：有效片段、画面说明、类别、卖点、动作、平台、镜头类型和来源级编号一次保存；原主界面只在文件夹标题旁保留入口，不增加常驻表单。覆盖预览按统一 `usableInUs/usableOutUs` 起止，复用 07 的「有效片段／原片」播放控制，不替代原片核对。
- 2026-11-13：新增 schema v15 `live_mixcut_formula_material_detail_versions`，平台与类型按「资料集合＋素材身份」追加不可变版本；说明走 material-notes `origin=manual` 新 revision，片段走 asset-ranges，编号只改指定 binding。一次有效修改推进一个集合资料版本，撤销按前后值和字段版本校验后追加恢复版本，跨字段冲突整条拒绝。动作打点与原声清洗区间在保存片段时合并为 `protected` 并参与既有区间校验。
- 2026-11-13：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-details.test.ts scripts/live-mixcut-material-bulk-undo.test.ts scripts/live-mixcut-material-folders.test.ts scripts/live-mixcut-material-view.test.ts scripts/live-mixcut-ranges-rotation.test.ts scripts/live-mixcut-audio-loudness.test.ts` → **6/6 通过**。新测试覆盖 v14→v15 增量升级与重复检查、合法/非法范围、真实媒体时长、动作与原声保护、说明/范围/平台/类型/编号字段隔离、多来源一致、版本推进、完整撤销、跨字段撤销冲突、文件夹不改资料、只读拒绝、未发起模型分析、重启回读；`scripts/live-mixcut-audio-loudness.test.ts` 的迁移版本断言同步为 15。
- 2026-11-13：`npm run typecheck` 通过；改动文件 `npx eslint` 通过（0 error / 0 warning）；`npm run build` 通过（仅既有 `next.config.ts` Turbopack NFT 追踪警告）。
- 2026-11-13：生产构建 + 临时数据根 + 真实 ffmpeg 媒体的 Playwright 通过：打开次级编辑；起点≥终点的界面提示与超出 3 秒真实时长的服务端提示均保留输入且数据库旧值不变；合法保存后 `material-view` 读数为 0.4–2.6 秒、说明/平台/类型/编号一致，预览按该范围起播并在 2.6 秒暂停，「原片」仍可越过终点；刷新回读一致；500 失败保留输入并可原地重试；撤销最近一次资料修改后说明恢复且片段/平台/编号保持；跨窗口旧表单返回冲突、输入保留、另一窗口的新说明未被覆盖。`scripts/live-mixcut-material-folders.playwright.test.mjs` 与 `scripts/live-mixcut-material-bulk-undo.playwright.test.mjs` 同时回归通过。
- 2026-11-13：合并 07 大预览后把 09 的范围与资料入口并入既有播放器/文件夹标题行，避免新增信息块挤压首屏画面；最终生产构建上重新通过详情、04 文件夹、08 批量撤销与 07 大预览四条 Playwright：`node scripts/live-mixcut-material-details.playwright.test.mjs`、`node scripts/live-mixcut-material-folders.playwright.test.mjs`、`node scripts/live-mixcut-material-bulk-undo.playwright.test.mjs`、`node scripts/live-mixcut-large-preview.playwright.test.mjs`。最终 `npm run typecheck`、改动文件 `npx eslint`（0 error / 0 warning）、6 个数据测试 6/6 与 `npm run build` 均通过；构建仅有既有 `next.config.ts` Turbopack NFT 追踪警告。
- 2026-11-13：合入票 12（300 条素材分页与响应式）时仅需合并 `FormulaMaterialBrowser.tsx` 的文件夹定位、分页切换与播放器状态；解决后首项和跳转素材均从统一 `usableInUs/usableOutUs` 设置预览范围，同时保留分页定位和焦点恢复。合并后重新通过 `npm run typecheck`、18 个改动文件 ESLint（0 error / 0 warning）、6 个数据测试 6/6、`npm run build`；生产构建上五条 Playwright 全部通过，新增 `scripts/live-mixcut-large-library.playwright.test.mjs`（300 条分页/搜索/全选/批量撤销/媒体有界/五视口），其余四条为 09 详情、04 文件夹、08 批量撤销、07 大预览。
- 2026-11-13：浏览器证据在 `outputs/verification/09-material-details/`：`01-invalid-range.png`、`02-saved-preview.png`、`03-failure-retry.png`、`04-undo.png`、`05-conflict.png`、`result.json`。附注：`scripts/live-mixcut-manual-import.playwright.test.mjs` 仍用 04 之前的「预览 <文件名>」卡片名查找，运行在进入本次编辑入口前即超时；该标签差异在本次改动前已存在，未纳入本票回归。
