Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 02 · AI 写脚本精简：单稿加局部修补、审脚本表标黄与自适应调速

**What to build:** 重构批量生成 AI 脚本的执行与校验链路，解决频繁报红失败、整批生成不完和耗时过长的问题。将单条脚本从 11 道串行改稿/全文重写精简为「1 次首稿 + 有有效稿时最多 1 次定向局部修补」；取消全文去 AI 味和全文朗读两轮推倒重写；把硬门禁与黄灯提醒清晰分层，非致命瑕疵以黄灯提示正常进入审脚本表；用按供应商维度的自适应并发调速与指数退避重试替代写死的固定并发 2，兼顾公司模型网关（Luna）与外部模型（DeepSeek 等）的稳定性。

## 验收条件

- [x] 模板结构拆解复用现有缓存，为需调用模型的卖点筛选补齐缓存。筛选键覆盖模板、候选卖点及版本、影响候选的素材或平台条件、模型和提示词版本。相同输入并发只发一次准备请求，勾选卖点变化后重新筛选。
- [x] 单条首稿提示覆盖段落结构、目标字数、自然口语、必填口播台词、号召下单和防照抄。缓存全命中且稿件合格时，每条只发一次首稿请求。
- [x] 移除首稿后的两轮全文推倒重写（全文去 AI 味、全文朗读重写）与两次独立全文改字数步骤。
- [x] 首稿空回复或无法解析时自动重取一次，仍无有效稿则只将该条标红。有效稿若有连续照抄、同批高度雷同或漏必填口播台词，合并问题、最多局部修补一次，保护已合格段落与必填台词。修补返回无效或复检仍失败时标红，保留单条手动重试入口。
- [x] 字数略偏目标区间、结尾号召偏弱、缺少修改说明不再判定为失败，而是生成黄灯/灰灯提示随文案正常落库并展示在审脚本表中供剪辑师微调。
- [x] 批量执行器移除固定并发 2 的硬编码，实现自适应并发调速：从保守并发（默认 4）起步，连续成功后逐步提升至配置上限；遇到 429 限流、服务繁忙或超时，立刻将并发减半并执行带抖动的退避重试（单条网络抖动自动重试而不直接判死）。
- [x] 开始前按批次显示预计请求数和耗时，计入冷缓存准备、首稿及可选修补，耗时使用供应商当前并发估算。完成后按模板拆解、卖点筛选、首稿、修补、空稿重取和额外网络尝试分项统计，合计等于实际发出的请求数。使用有限的网络重试上限，停止后取消退避等待。
- [x] 用可控模型验收：50 条全命中、首稿全部合格且无重试时显示基础预计 50 次、实际 50 次；同模板同候选冷启动仅增加实际需要的准备调用；1 条需修补增加 1 次；待测首稿第一次超时、重试成功时多记 1 次网络尝试。
- [x] 中途停止或服务重启时，已完成的脚本保留，进行中的脚本回到排队状态可续写。
- [x] 复用并扩充批量写稿与单条写稿测试（覆盖正常单次出稿、限流降速重试、照抄/雷同定向修补、非致命瑕疵标黄入表、停止恢复），全部测试通过。

[所属规格](../spec.md) · [关联决策](../../../docs/adr/0011-AI写脚本精简为单稿加局部修补与审脚本表标黄.md)

## Comments

### 2026-12-07 实施与实测

- 单稿链：模板拆解缓存 → 卖点筛选缓存 → 首稿；首稿空响应/坏结构只重取一次。照抄、同批雷同、漏口播合并为一次局部修补，只合并命中问题的段落并强制恢复口播原句。
- 非致命项：字数偏离与结尾偏弱写 `yellow`，缺修改说明写 `gray`；已落进 `notesJson`，审脚本表用 `data-testid="draft-warnings"` 展示。
- 卖点筛选缓存键覆盖模板指纹、候选卖点全文/版本、素材内容与平台条件、模型和提示词版本；同批同键使用 single-flight。数据库迁移 v23 新增 `live_mixcut_viral_point_filter_cache` 与写运行 `statsJson`。
- 执行器默认 4 路、上限 12 路；429/繁忙/超时立即减半，单请求最多 2 次带抖动退避。设置、完成统计均显示首稿、空稿重取、修补、模板拆解、卖点筛选、网络重试与缓存命中。

验证：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-copywriter.test.ts scripts/viral-copy-run.test.ts scripts/viral-copy-single-pass.test.ts`：3/3 通过。50 条同模板同候选缓存命中时实发首稿 50 次；1 条漏口播增加 1 次修补；首稿首次 429 重试成功时多记 1 次网络重试。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-handoff.test.ts scripts/viral-review-edit.test.ts scripts/live-mixcut-migration-compatibility.test.ts`：3/3 通过，v13 旧库升级到 v23 且重复升级幂等。
- `npm run typecheck`：通过。
- `npm run lint`：exit 0（27 条既有 warning，0 error）。
- `npm run build`：通过；`node scripts/viral-copywriter.playwright.test.mjs`：生产界面通过，验证预估、实发统计、灰灯提示、生成、停止与继续。
- `npm test`：135/144。剩余 9 项在 `HEAD 4a92f6a` 的独立 worktree 中原样复跑也全部失败（`independent-material-analysis`、`generation-material-snapshot`、`live-mixcut-import`、`material-auto-classify`、`material-bindings`、`material-flow-acceptance`、`original-speech-reference`、`placement-boundary-acceptance`、`script-selection`），本轮新增失败为 0；按纪律未改动这些无关历史失败。
