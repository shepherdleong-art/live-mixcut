Status: ready-for-agent
Execution: resolved
Blocked by: 04

# 从产品事实和实拍证据生成可追溯的人群与选题

[实施规格](../spec.md) · [流程说明](../全流程说明.md) · [正式剪辑保护](../editor-regression.md)

实现批次内的人群建议、自动分配、运营指定与单条策划数据读写。与 05～07 并行时专注领域、持久化和接口，09 负责接 UI。对外给出输入版本、建议与来源、逐条计划、缺口、运行状态和恢复方式。先检查既有买家问题和写稿计划，把固定问句改成具体生活决策，复用适用代码和旧稿兼容读取。

优先检查 lib/live-mixcut/viral/ 下的 copy-plan.ts、copy-run.ts、comparisons.ts、material-catalog.ts、planner-types.ts 及现有批次 API、迁移和备份入口。根据当前分支核对实际位置，原型只用来理解用户操作。

## 验收

- [x] 按任务、批次和当前版本读取已勾选事实、适用款式和可用实拍，过滤平台、废片、离线和不可用范围。保留卖点原文与画面依据的独立引用。人群建议、场景推测不写回卖点库或基础观察。
- [x] 区分 AI 建议和运营指定。自动模式无需预填，指定集合只用已选人群；空集合、无可用卖点、证据不足或数量不足时给可恢复原因。新增、修改、删除和取消自定义人群均有明确影响范围。
- [x] 每条计划都有稳定身份、平台、模板、声音方式、消费人群及来源、场景、痛点、具体问题、解法、切入角度、主卖点、可选辅助卖点、选中事实、候选镜头和不确定处。无证据的参数与演示不得进入。
- [x] 同一床头置物卖点能区分哄睡收书、柜门空间和次日续读。跨平台、追加及同批选题避免只换称呼，已有手动选择保持。条数和每稿份数按原语义区分。
- [x] 保存、重开、双窗口、取消、失败续做与过期回包测试通过。相同输入复用，重排或更新只动指定范围。旧批次无新字段时可继续，备份还原后能追溯。

在 scripts/ 下优先扩展 viral-copy-plan.test.ts、viral-copy-run.test.ts、viral-comparisons.test.ts，增加人群来源、版本和单条修改夹具。记录命令、使用的隔离数据和未覆盖范围。

## Comments

- 2026-12-18 实施与验证完成（`summary-c/t08`，提交 `acc37f4` 之上；合入时 `integration/selling-point-summary-c` tip 仍为 `ed121ec`，`git merge --no-edit` 结果 `Already up to date.`；t05 尚未合入）。
- 验证记录：`docs/verification/selling-point-summary-c/t08.md`、`docs/verification/selling-point-summary-c/after-t08/`（typecheck/eslint-touched/schema-check/lint-full/focused-tests/related-tests/wider-tests/schema-tests/build/after-merge-*）。
- 领域与存储：保留并补齐 `lib/live-mixcut/viral/topic-plan.ts`（`viral-topic-plan/1`，纯函数校验/提示词）与 `topic-plan-store.ts`（单表 `live_mixcut_viral_topic_plans`、乐观锁、租约/取消/失败续做/同输入指纹缓存复用/迟到回包丢弃、只读冻结快照）；`schema-v1-sql.ts` 与生成器加表且 `--check` 通过；既有 v1 库缺表 GET 不建表不写库、首次写按需 `CREATE TABLE IF NOT EXISTS`；备份还原与 compaction/backup 测试通过。
- API：`app/api/live-mixcut/viral/topic-plan/` 提供 GET 视图、GET/POST/PATCH `suggestions`（生成/进度/取消）、PATCH `settings`、PATCH `audience-mode`、`audiences`（POST）与 `audiences/[audienceId]`（PATCH/DELETE）、`plans`（POST）与 `plans/[planId]`（GET/PATCH/DELETE）、POST `bulk`、GET `write-snapshots/[planId]`（10 用只读冻结快照）；均以 expectedRevision 乐观锁与统一错误码（400/404/409/503）返回，响应 no-store。
- 测试：隔离临时数据根/合成夹具/假文本模型与 stub fetch，未调用真实收费模型或生产库。`viral-topic-plan.test.ts` + `viral-topic-plan-api.test.ts` **2/2 PASS**（13s/3s）；`viral-copy-plan.test.ts`、`viral-copy-run.test.ts`、`viral-comparisons.test.ts`、`viral-copy-check.test.ts`、`viral-copy-single-pass.test.ts` **5/5 PASS**；`viral-write-provider`/`viral-review-confirm`/`viral-review-edit`/`viral-templates`/`viral-material-catalog` **5/5 PASS**；`live-mixcut-schema-compaction.test.ts` + `live-mixcut-schema-backup.test.ts` **2/2 PASS**；合并后 typecheck 退出 0、核心 5 项复测 5/5 PASS。`npm run build` 隔离 `.next` 退出 0（编译出全部 topic-plan 路由）；改动/新增文件 eslint 0 问题；全仓 lint 31 errors/44 warnings（较用户所述原始 32 errors/44 warnings 少 1 个既有工单 04 已修项，本单无新增）。
- 回归修复说明：既有 `viral-copy-run.test.ts:428` 断言旧写稿计划默认买家问题仍含「到底怎么样」；原未提交的 `copy-plan.ts` 默认问句改写导致该断言失败，已恢复 `copy-plan.ts` 原逻辑（未改既有断言），具体生活决策问句由 `viral-topic-plan/1` 校验与 09/10 新路径使用；`git status` 显示 `copy-plan.ts` 无改动。
- 未覆盖/交接：09 三栏策划 UI 与 Playwright、10 写稿生成消费冻结快照尚未实现（本单仅交付领域/API/快照）；真实付费模型/生产库/桌面回归未运行；适用款式与文本证据为保守规则子集（fail-closed）。详见 `t08.md` 第 8 节。
