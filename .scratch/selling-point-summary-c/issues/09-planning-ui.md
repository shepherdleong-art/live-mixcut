Status: ready-for-agent
Execution: resolved
Blocked by: 07, 08

# 接入人群来源与三栏选题策划

[实施规格](../spec.md) · [流程说明](../全流程说明.md) · [正式剪辑保护](../editor-regression.md)

把「准备素材」的下一步接到选题建议，保留直接进入「脚本与口播」和已有脚本路径。按最新版原型组织选题设置、选题安排、选题策划。此单实现策划保存、读取和校验，10 负责从计划真正写稿。保留已有高级能力和自动分配的便捷路径。

优先检查 FormulaImportPanel.tsx、FormulaVideoImportPanel.tsx、ViralScriptPanel.tsx、WriteScriptPanel.tsx、SellingPointPanel.tsx 及 08 的接口。根据当前分支核对实际位置，原型只用来理解用户操作。

## 验收

- [x] 没有建议时说明依据和操作。点击「生成选题建议」才启动并显示进度。已有建议可恢复。人群依据展示商品原文对应卖点、实拍、推测链路和来源，能从候选回到具体画面再返回。
- [x] 左侧保留平台、条数、份数、模板、声音方式和已选卖点，支持自动／指定人群和自定义痛点。中间按条列出选题、主卖点和素材情况，底部「AI 写脚本」。右侧只显示策划和候选实拍，不展示脚本全文或预生成正文。
- [x] 同一卖点换人群后，场景、问题和切入角度随之改变；保留适用镜头、其他选题与已有文案。自定义输入能编辑、删除，校验空白、重名和不适用的组合；按纯文本处理。
- [x] 选题不足有明确计数、原因和补救。调整卖点或回看素材后，保留焦点、滚动、人工修改、模板、声音与平台。切换页签或刷新不计费，旧版手动稿、脚本表和历史稿均可达。
- [x] 两种桌面尺寸验证无横向溢出、遮挡和焦点跳转。不得把原型的固定产品、模板示例、人群、5 条上限、自动跳结果或模拟写稿带入生产。

在 scripts/ 下优先扩展 viral-copywriter.playwright.test.mjs、viral-selling-points.playwright.test.mjs，增加从空批次到策划的交互回归。记录命令、使用的隔离数据和未覆盖范围。

## Comments

- 2026-12-18 实施与验证完成（`summary-c/t09`，起点 `9f78f22`、领取 `8a5bc69` 之上；未推送/未建 PR/未部署）。
- 验证记录：`docs/verification/selling-point-summary-c/t09.md`、`docs/verification/selling-point-summary-c/after-t09/`（e2e、viral-copywriter、viral-selling-points、preparation-ui、selling-point-library 证据与 typecheck/eslint/lint/unit/build 日志）。
- 旧 `viral-copywriter` 失败根因：自动进入审稿后 `SellingPointPanel` active=false 卸载 `WriteScriptPanel`，`write-request-stats` 原只在该旧面板，审稿页不在 DOM。已把同一真实统计恢复到 `ViralDraftReview` 审稿头部（`readViralDraftReview().run.stats`，仅 active 渲染避免重复），旧写稿路径/请求预算/统计/难退/取消/继续/失败卡片断言全部保留；视口断言仅增加滚动入视口适配。
- 测试结果：`npm run typecheck` 退出 0；`npm run build` 退出 0；`npm run build:desktop` 退出 0；`node scripts/live-mixcut-port/run-tests.mjs scripts/viral-topic-plan.test.ts scripts/live-mixcut-topic-planning-model.test.ts` **2/2 PASS**；Playwright `live-mixcut-topic-planning-ui` PASS、`viral-copywriter` PASS、`viral-selling-points` PASS、`live-mixcut-preparation-ui` PASS、`live-mixcut-selling-point-library` PASS（首跑固定 200ms 焦点等待偶发失败，已将同一期望改为 5s 轮询后复跑通过）。全部为隔离数据根/合成视频/回环假模型，未调真实模型或碰生产数据。
- Lint：改动/新增文件 `npx eslint` 退出 0、0 errors/0 problems（含修复 `TopicPlanningPanel.tsx` 的 4 个 itemQuery missing-dependency warning）；全仓 `npm run lint` 为既有基线 **31 errors / 43 warnings**，本单无新增。
- 给 10 的交接：`components/live-mixcut/viral/topic-write-bridge.ts` 提供 `onWriteScripts` prop / `registerTopicWriteHandler` / `window` 事件桥，点击底部「AI 写脚本」只交接 `TopicWriteRequest`（projectId/batchId/revision/scope/planIds/plans 摘要，无正文、不显示假进度、不 POST 写稿）；未绑定时禁用并显示「写稿入口尚未绑定（工单 10 接入真实写稿）…」。10 应按 `planIds` 读取 `/api/live-mixcut/viral/topic-plan/write-snapshots/[planId]` 只读冻结快照再走真实写稿与自动转审。详见 `t09.md` 第 4 节。
- 未覆盖/风险：真实收费模型/生产库未测；10 真实写稿/自动转审与 11/12 后续流程未在本单实现（旧「生成脚本」/导入/手动稿兼容面板保留）；详见 `t09.md` 第 6 节。
