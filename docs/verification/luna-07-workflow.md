# Luna 素材边界：T01–T15 整链验收

日期：2026-11-17
任务：[ticket 07](../../.scratch/luna-material-boundaries/issues/07-workflow-regression.md)
基线：`c5855ea81d272d444a08e6a222e141135e5279de`
集成复验 tip：`1834417`（`spec/luna-material-boundaries`，快进合并）
环境：Windows，Node 22.22.3，隔离临时数据根

## 结论

T01–T15 均有实际执行并通过的外部行为证据。主证据是
`scripts/live-mixcut-luna-workflow-regression.test.ts`：它从公开的“分析素材”编排入口开始，
经过 SQLite 持久化与资料回读、人工覆盖、生成资料冻结，最后进入公式排时间；同内容不同绑定
和旧/新版本混存也在同一隔离库中验证。

本报告证明的是确定性接入、持久化和失败边界，不是真实 Luna/ASR 的识别准确率。整链使用可控
阶段返回和预置词级 ASR，不会产生真实模型费用；真实素材效果仍属于 ticket 08。

## 本次修复

- Luna 阶段现在真正与阶段超时/取消信号竞速。上游即使忽略 `AbortSignal`，迟到结果也不能继续
  进入下一阶段、写阶段缓存或提交最终事实。
- 每次阶段提交前及最终决策前重新核对原片 `size`/`mtime`。抽帧后原片变化会使本次分析失败，
  不留下可复用阶段事实或绑定决策。
- 只有 `transcribed` 的 ASR 缓存才生成 ASR reference；`no_audio_stream` 等状态不再被误判为
  “有 ASR 但证据失效”。
- 非口播逐端证据合成后若范围倒置、越界或顺序非法，返回 `needs_manual`，精确/渲染范围均为
  `null`，不静默扩大为整片。
- 冻结未知未来边界版本时保留 `unknown`，不把它重新解释成人工缺口。

## T01–T15 映射

| 项 | 规范行为 | 实际证据 | 结果 |
| --- | --- | --- | --- |
| T01 | 非口播、无口令，复核范围 `0–8.0s` 内缩为 `1.0–7.0s`；保存、回读、冻结和排时间不再二次内缩 | `live-mixcut-luna-workflow-regression.test.ts` 的 T01/T12 段：最终范围、资料回读、冻结 `renderRangeUs`、排时间 `hardRange`/`sourceIn`/`sourceOut` 全为 `1.0–7.0s`；重复分析零阶段调用且集合版本不前进；后改人工范围不影响旧快照，新快照使用人工 `2.0–6.0s` | 通过 |
| T02 | 复核 `2.4–8.0s` 以复核值为基准内缩为 `3.4–7.0s` | 同文件 T02 段：`reviewedRangeUs=2.4–8.0s`、`finalRangeUs=3.4–7.0s`、详情回读和冻结均保持 `3.4–7.0s`，不是从源点 0 起算 | 通过 |
| T03 | S05/S06/S07 分别为 `2.51–6.31s`、`2.08–5.12s`、`1.64–5.40s`，不追加旧一秒裁切 | 同文件 T03/T04 段使用真实可解码带音轨媒体和预置词级记录：S05 render `2.52–6.28s`，S06 `2.08–5.12s`，S07 `1.64–5.40s`；三条均为 `speech_asr` 且 Luna 阶段调用为零。`live-mixcut-generation-boundary-snapshot-v2.test.ts` 验证口播冻结仍为 `speech_asr`；`live-mixcut-scheduling-hard-range.test.ts` 验证统一配音不追加第二次画面裁切 | 通过 |
| T04 | 实际 ASR 优先；普通正文“OK/开始”不误判为拍摄口令；非口播闲聊不进 ASR 取段 | 同文件 S06 把实际词和计划台词分开后仍按实际词级取段；普通词媒体含“OK/准备开始”但路由为 `non_speech_visual_inset`、两端命令为 `null`、`finalRangeUs=1.0–8.0s` 且视觉三阶段真实执行。`live-mixcut-effective-boundary-decision.test.ts` 另覆盖计划台词口令不外溢到非口播 | 通过 |
| T05 | 双端完整口令每端偏移 0；单端口令只锁该端；冲突不扩成整片 | 同文件 T05 段：双端 `0.8–8.4s`、两端偏移 `[0,0]`、阶段调用全 0；仅开拍 `0.8–8.0s`、只调用 tail；仅停拍 `1.0–8.4s`、只调用 head；冲突为 `needs_manual`、范围及两端最终值均为 `null`，无兜底 | 通过 |
| T06 | 无音轨、ASR 未配置、词时非法、口播未知状态可区分；视觉结果可与声音不确定并存；不回退整片 | 同文件 T06 段：无音轨 `no_audio_stream`、未配置 `unconfigured/checked=false` 且带警告、非法词时 `invalid_timestamps` 仍保留视觉 `1.0–8.0s`、未知口播为 `needs_evidence` 且 Luna 零调用。`live-mixcut-effective-boundary-decision.test.ts` 补充 ASR 失败与视觉成功并存 | 通过 |
| T07 | 不确定/过短不整段兜底；少于 13 个完整输出帧不可用；非法数值不扩张 | 同文件 T07 段：`2.9s` 片复核后只剩 `0.4s`，状态 `needs_manual`、`renderRangeUs=null`、可编辑可用范围为 `0/0`；端点 `uncertain` 时 `needs_evidence` 且无最终/渲染范围。`live-mixcut-luna-boundary-contract.test.ts`、`live-mixcut-boundary-facts-contract.test.ts` 覆盖数值纠正、缺证据和非法事实 | 通过 |
| T08 | 真实视频流时长、非零起点、VFR、音轨更长、真实末帧和完整帧边界 | 同文件 T08 段并联真实 ffmpeg 媒体：4 秒视频 + 7 秒音轨的分析时长仍约 4 秒；5 秒 PTS 偏移 VFR 保留 `startUs=5s`、`variableFrameRate=true` 和真实 PTS；100 帧媒体中仅第 100 帧为红色，解码抽帧断言中心像素确为红色，最终 render 不越过视频流。`live-mixcut-luna-boundary-media.test.ts` 与采样测试在底层重复校验 | 通过 |
| T09 | 重复分析只补失败/失效阶段；同内容不同绑定不串写；模型身份变化使缓存失效 | 同文件 T09 段：四个绑定共享同一内容指纹，首次视觉分析调用 `1/1/1/1`，同内容重复绑定只重复本地 prepare，模型阶段全复用；人工、口播和视觉绑定最终范围分别保持 `2–6s`、`2.2–4.2s`、`1–7s`，四份冻结互不覆盖。`live-mixcut-luna-material-orchestration.test.ts` 覆盖 provider/model 改变、仅出点失败后只补该端点，以及缓存计数 | 通过 |
| T10 | 429、超时、取消、迟到结果、原片修改、并发人工范围和口播修改都不产生陈旧提交 | `live-mixcut-luna-material-orchestration.test.ts`：429 重试、共享并发池、取消后迟到结果不写决策/缓存、其他成功项保留、分析中人工范围和人工口播修改获胜。整链回归的 T10 段用 400ms 超时对抗忽略 abort 的 2s 上游：及时失败、head 调用 1、tail 为 0；抽帧后改原片则阶段缓存和绑定决策计数都为 0。`live-mixcut-material-analysis-concurrency.test.ts` 全量通过 | 通过 |
| T11 | 人工范围优先；打开/刷新页面和改用途不触发模型或写边界；保存合法人工范围仍提示声音风险 | `live-mixcut-material-readback.test.ts` 验证刷新前后集合 revision 不变、读库零写入、人工范围重开后保持 `1.2–6.4s` 且自动边界并存；`live-mixcut-material-details.test.ts` 覆盖人工优先、字段隔离、乐观并发和只读拒绝；整链 T01/T09 证明人工范围进入新冻结而不改旧快照；Playwright 保存/刷新/冲突路径通过 | 通过 |
| T12 | 旧/新快照互不改变；公式、补镜、替代、结尾、动作余量、口播均受冻结范围约束 | 整链 T01/T12 段证明冻结后修改人工范围只影响新快照；`live-mixcut-scheduling-hard-range.test.ts` 覆盖公式镜头、动作 +0.5s、替代、结尾尾段、原声口播、超宽 speech 和统一配音，所有 `sourceIn/Out` 均被夹在 `hardRange` 内；`live-mixcut-generation-material-snapshot.test.ts` 验证旧请求继续用旧冻结值 | 通过 |
| T13 | 详情拖动、逐帧、选段播放、保存/重开、来源显示、排他出点和失败保留草稿 | `node scripts/live-mixcut-material-details.playwright.test.mjs` 在生产 standalone 和真实浏览器中通过；9 张证据图及 `result.json` 位于 `outputs/verification/luna-07-workflow/`，其中 `07-luna-readback.png` 显示 Luna 复核内缩来源 `1.00–1.92s`、媒体和八类用途。`result.json` 的 `range:null` 是跨窗口冲突场景当前保存状态，不是页面失败 | 通过 |
| T14 | 旧视觉、旧口令、新 Luna 事实、未知未来版本同库混存；旧值不重解释；人工范围可解新缺口 | 整链 T14 段同一批次混存四种版本：分别读出 `legacy_visual`、`legacy_filming_commands`、`luna_boundary_facts`、`unknown`；新事实分析只调用自己的 `1/1/1/1`，旧视觉和旧口令在分析与生成 gap 中不被冒充完成，未知版本保持 `unknown`；人工 `1–9s` 只解除新资料缺口，旧快照缺口不变，新快照变为 `manual` | 通过 |
| T15 | 分类失败不破坏边界；人工用途保留；八类定义不漂移 | 整链 T15 段先完成 `1–7s` 边界，再人工保存 `selling_process`/`atmosphere_ending`；另一条素材触发 `classify` 失败后，Luna 边界仍为 `complete`、`finalRangeUs=1–7s`，两个生成冻结均为 `1–7s`；人工用途 `origin=manual`、revision 保留且不被覆盖。测试同时逐项冻结八类 ID/标签/说明。`live-mixcut-luna-material-orchestration.test.ts` 另证边界失败也不清空既有分类 | 通过 |

## 旧断言整理

- `live-mixcut-automatic-boundary.test.ts` 保留为“历史直接调用者兼容”，明确注明当前公开分析入口
  总会提供 Luna 路由；新整链文件是当前业务契约证据。
- `live-mixcut-material-details.playwright.test.mjs` 中 3 秒片的 `1–2s` 旧分析行仍作为历史回读
  夹具保留，下一段用持久化 Luna 事实验证 `1.00–1.92s`，不再把旧默认值当新规则预期。
- 多个声画、渲染、打包、选择、替换、迁移、viral 和口播 fixture 原先依赖“未分析即整片可用”或
  旧首尾一秒。`seedFormulaMaterialAnalysis()` 现在显式写入人工确认范围，不推进集合 revision；
  下游测试因此表示明确的操作员决定，而不是弱化 fail-closed 边界。

## 执行记录

### 整链回归

```powershell
node scripts/live-mixcut-port/run-tests.mjs `
  scripts/live-mixcut-luna-workflow-regression.test.ts
```

结果：`1/1 通过`，32 秒。

### 完整 TypeScript 矩阵

```powershell
$env:CREATIVE_STUDIO_PACKAGING_DIR='I:\实拍混剪工作台-PUIKIN\packaging'
node scripts/live-mixcut-port/run-tests.mjs --all
```

结果：`121/123 通过`。业务相关测试全部通过，包括票 01–06 的边界契约、决策、采样、媒体、
服务、编排、资料详情、快照、排时间、渲染、打包、viral 和本次整链。

同一命令在快进后的集成分支 tip `1834417` 上再次执行，结果仍为 `121/123 通过`，失败项与失败
签名完全相同。集成复验还包括：`npm run typecheck` 通过、`npm run lint` 为 `0 errors,
34 warnings`、`npm run build` 通过，以及详情页 Playwright 烟测通过。

两个失败均不由本票文件修改：

- `live-mixcut-data-root-guard.test.ts`：Windows 临时目录创建 symlink 返回 `EPERM`，失败在
  `fs.symlinkSync`，没有进入业务断言。
- `live-mixcut-media-lifecycle.test.ts`：环境探针在等待期内未登记 `audio probe child`；该测试
  未改动，业务媒体测试和本次真实 ffmpeg 用例均通过。

### 类型、静态检查与构建

```powershell
npm run typecheck
```

结果：通过。

```powershell
npx eslint <本次改动的 3 个源文件与全部相关测试>
```

结果：`0 errors`；`live-mixcut-boundary-review.test.ts` 的 15 条 unused 警告为既有警告。

```powershell
npm run lint
```

结果：`0 errors, 34 warnings`。警告均已在改动前存在，涉及 scratch/prototype、既有未使用变量、
`<img>` 提示和 boundary-review 旧辅助函数。

```powershell
npm run build
```

结果：通过。仅有仓库既有的 2 条 Turbopack NFT 追踪警告。

### 详情页烟测

```powershell
$env:CREATIVE_STUDIO_TEST_BUILD_ROOT=(Resolve-Path '.').Path
$env:LIVE_MIXCUT_DETAILS_EVIDENCE='outputs/verification/luna-07-workflow'
node scripts/live-mixcut-material-details.playwright.test.mjs
```

结果：通过。覆盖拖动/逐帧预览/选段播放/窄屏/取消、非法范围保留、保存后预览与资料一致、
刷新回读、失败重试、撤销、跨窗口冲突和 Luna 版本化事实回读。

证据：

- `outputs/verification/luna-07-workflow/result.json`
- `outputs/verification/luna-07-workflow/07-luna-readback.png`
- `outputs/verification/luna-07-workflow/00-drag-preview.png` 至 `06-ai-override-warning.png`

## 隔离与限制

- `run-tests.mjs` 为每个测试创建临时 `CREATIVE_STUDIO_DATA_ROOT` 并移除继承的
  `LIVE_MIXCUT_DATA_ROOT`；整链测试另行断言临时目录位于系统 temp 后才清理。
- 所有媒体由 ffmpeg 临时生成，并经过真实探测、抽帧、完整解码或 `sharp` 像素检查；没有改写
  生产库、真实素材原件或历史实验记录。
- 未调用真实 Luna 或真实 ASR，未产生模型费用；可控阶段事实只能证明接口和规则接入。
- 真实模型识别质量、S01–S07 人工参考评分、长开头/收机/极端短片准确率属于 ticket 08，不在本票
  的通过声明内。
- 上述两个 Windows 环境测试仍是全量命令的残余非绿项；它们没有覆盖本票 T01–T15，也没有被
  勾选为通过。
