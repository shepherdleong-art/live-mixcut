Status: ready-for-agent
Execution: resolved
Blocked by: 05, 06

# 07 · 在既有完整业务入口验收新旧流程

关联：[spec Testing Decisions](../spec.md#testing-decisions)。要先完成 [05](05-material-view-and-editor.md)、[06](06-generation-snapshot-and-scheduling.md)。

## 要解决的问题

局部端点计算正确仍可能在回读、并发、旧数据或生成时丢失。需要按用户确认的接缝，验证“分析素材 → 保存与回读有效片段 → 冻结生成范围”的外部行为。

## 工作范围

- 合并前序任务已添加的行为用例，以现有自动边界整链测试为主，使用隔离数据库、真实素材登记、可控模型和 ASR 返回。
- 覆盖 spec 的 T01–T15，重点串起分流、缓存版本、人工覆盖、缺口检查、冻结与全部排时间路径。
- 更新已被本规格替代的旧断言：不再要求全程零视觉复核，不再把口播一律约束到旧原片裁切，不把资料回读旧默认当新方法预期。
- 使用能实际解码的视频夹具检验真实视频流时长、非零开始时间、可变帧率、音轨更长、尾部采样和完整输出帧边界。
- 组合取消／429／超时／迟到结果、并发人工修改、同内容不同绑定、旧新结果混存；证明缓存复用与失败状态真实。
- 执行现有详情浏览器烟测，核对来源、选段播放、排他出点、保存重开及错误保留草稿；按项目要求执行相关类型、静态检查和构建。
- 将每个矩阵项映射到实际测试与证据；不把 mock 返回正确端点解读为模型剪辑能力。

## 验收条件

- [x] T01–T15 均有明确通过证据或明确失败；不存在未执行却被勾选为通过的项。
- [x] 同一个集成 fixture 从分析完成走到视图回读、人工覆盖、冻结和排时间，所有阶段读取一致范围。
- [x] 三条口播无额外一秒，非零粗定位案例以内缩前复核为基准；重复分析／浏览／生成幂等。
- [x] 新旧快照混存和逐端口令组合通过，失败／过短不回退整段。
- [x] 测试隔离真实生产数据库和素材原件，无真实模型费用；媒体夹具可完整解码。
- [x] 取消、并发人工改动、同内容不同绑定及版本失效用例通过。
- [x] 必要 UI 烟测与项目相关检查通过，或明确记录阻碍并保持本票未完成。
- [x] 验证报告列明实际命令、环境、结果与剩余限制，前序测试失败已修复。

## 验证与导航

使用 [现有隔离测试运行器](../../../scripts/live-mixcut-port/run-tests.mjs)。主要先例为 [自动边界整链](../../../scripts/live-mixcut-automatic-boundary.test.ts)、[素材分析](../../../scripts/live-mixcut-material-analysis.test.ts)、[并发](../../../scripts/live-mixcut-material-analysis-concurrency.test.ts)、[口播](../../../scripts/live-mixcut-material-speech.test.ts)、[人工范围](../../../scripts/live-mixcut-manual-range-override.test.ts)、[生成快照](../../../scripts/live-mixcut-generation-material-snapshot.test.ts) 和 [详情 UI](../../../scripts/live-mixcut-material-details.playwright.test.mjs)。

## 交付与完成规则

交付通过的整链回归与验收报告，可放入项目既有 verification 文档体系。此票不替代 08 的真实识别效果验证；不据控制服务测试宣布上线效果。证据完整才 resolved。

## Comments

2026-11-16：用户已明确回复“符合，按整条流程验收”，无需再次询问测试接缝。

2026-11-17：已实现并提交到 `spec/luna-07`，实现提交 `1834417`；集成分支
`spec/luna-material-boundaries` 已快进 `c5855ea..1834417`。

- 新增 `scripts/live-mixcut-luna-workflow-regression.test.ts`，从公开“分析素材”编排入口串到
  持久化回读、人工覆盖、生成冻结和公式排时间，并在同一隔离库覆盖 T01–T15。逐项断言值与证据
  见 [`docs/verification/luna-07-workflow.md`](../../../docs/verification/luna-07-workflow.md)。
- T01 `0–8.0→1.0–7.0`；T02 `2.4–8.0→3.4–7.0`；T03 S05 `2.51–6.31`、S06
  `2.08–5.12`、S07 `1.64–5.40`，S05 render 向内到 `2.52–6.28`；T05 双端偏移 0、
  单端点只锁该端、冲突 `needs_manual`；T07 `0.4s` 结果因不足 13 帧不可用；T08 真实解码
  4 秒视频＋7 秒音轨、5 秒 PTS 偏移 VFR、第 100 帧红色尾标；T09 同内容四绑定缓存复用但范围
  独立；T14 旧视觉／旧口令／新事实／未知版本混存；T15 人工用途＋归类失败不改变 `1–7s`
  边界，并冻结八类词表。
- 修复超时/取消不真正打断忽略 abort 的上游、抽帧后原片变化仍可提交、无音轨 ASR 被误当证据、
  非法逐端合成被当成缺证据，以及未知未来边界版本被冻结成人工缺口。
- 取消、迟到结果、429、超时、原片变化、并发人工范围/口播修改由整链与
  `live-mixcut-luna-material-orchestration.test.ts` 共同覆盖；详情浏览器路径由
  `live-mixcut-material-details.playwright.test.mjs` 覆盖。

验证命令与结果：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-luna-workflow-regression.test.ts`
  → `1/1 通过`，32 秒。
- `$env:CREATIVE_STUDIO_PACKAGING_DIR='I:\实拍混剪工作台-PUIKIN\packaging'; node scripts/live-mixcut-port/run-tests.mjs --all`
  → 分支提交和集成分支 tip 上各复跑一次，均为 `121/123 通过`；业务相关矩阵全绿。剩余两项为
  未改动的 Windows 环境失败：`live-mixcut-data-root-guard.test.ts` 创建 symlink 返回
  `EPERM`，`live-mixcut-media-lifecycle.test.ts` 报告 `audio probe child was not registered`。
- `npm run typecheck` → 通过。
- 对本票 3 个源文件、全部相关测试和新整链文件运行定向 `npx eslint ...` → `0 errors`，
  `live-mixcut-boundary-review.test.ts` 仅保留既有 15 条 unused 警告。
- `npm run lint` → `0 errors, 34 warnings`；警告均为既有记录。
- `npm run build` → 通过；仅既有 2 条 Turbopack NFT 追踪警告。
- `$env:CREATIVE_STUDIO_TEST_BUILD_ROOT=(Resolve-Path '.').Path; $env:LIVE_MIXCUT_DETAILS_EVIDENCE='outputs/verification/luna-07-workflow'; node scripts/live-mixcut-material-details.playwright.test.mjs`
  → 通过。证据在 `outputs/verification/luna-07-workflow/`，重点截图为
  `07-luna-readback.png`，同时保留拖动、非法范围、保存预览、窄屏、失败重试、撤销和冲突截图。

隔离与范围：测试运行器为每项创建临时数据根，整链测试自行断言 temp 路径；未读取或改写生产库、
真实素材原件和历史实验记录。全部 Luna 阶段与 ASR 均为可控 fixture，没有真实模型费用；本票只
证明接入、持久化和失败语义，真实切点准确率仍由 ticket 08 验收。
