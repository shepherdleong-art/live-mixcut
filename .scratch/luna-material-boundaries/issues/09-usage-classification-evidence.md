Status: ready-for-agent
Execution: claimed
Blocked by: none

# 09 · 独立补验钩子、痛点、促销的声音证据

性质：研究与验证，不属于边界接入的前置依赖。关联：[spec D08](../spec.md#implementation-decisions)。

## 要解决的问题

早期 Gemini 含声音输入命中了两条钩子和一条痛点参考，但没有明确促销正例。后续 Luna 只测试边界。当前已有“画面观察＋ASR 文字”补归类入口，需要单独验证它能否提供足够语义证据，不能将含原声效果直接归因于 ASR 或 Luna。

## 工作范围

- 保留现有八类素材文件夹及人工优先；盘点初次画面归类与缓存观察补归类的实际输入，记录 ASR 是否被真正传入。暂不修改生产分类路由或默认模型。
- 冻结同批样本和原参考，补充明确促销正例及非促销反例，例如实际优惠／价格利益／购买引导与仅猜价格、一般省钱承诺的区别。
- 在推理前建立人工用途参考，允许多用途或未分类，记录每项证据来源：画面、实际原声／ASR、仅计划台词。未经人工确认的参考保留“暂定”标记。
- 在同一模型、相同样本及固定提示词下，比较“既有画面观察”与“既有画面观察＋实际 ASR”；若模型支持并实际接收到原声，可另列直接音频对照。跨模型或跨输入载体对比单独标注，不能当作单因素结论。
- 先使用已有补归类入口完成对照，不再发送已经相容的全部图片；若需额外图像证据，明确记录方法变化，禁止用缺失输入冒充完整对照。
- 为钩子、痛点、促销分别列命中、漏报、误报与理由；检查另外五类和人工用途保留，不为让某文件夹非空而强行命中。
- 报告 ASR 缺失、误识别、计划与实际台词不同的失败情形。结论不足时明确需要什么补样，不硬推全量切换。

## 验收条件

- [x] 对照实际输入可追溯，明确哪种方式听了原声、哪种只有 ASR 文本，未将 Luna 边界结果当分类结果。
- [ ] 明确促销正例和困难反例有可核查内容及人工参考；不足时不计算或宣称促销召回率。
- [x] 同模型两种文字证据条件具有可比性；早期 Gemini 数据只作已有参考，差异条件明确披露。
- [x] 钩子、痛点、促销逐样本证据和错误表完整，其他五类仍遵守同一词表；允许空分类。
- [x] 计划台词未被当作实际原声，普通“省钱／猜价格”未只靠关键词机械归促销。
- [x] 生产素材文件夹、人工用途、有效片段、数据库和默认分类器均未被实验改写。
- [x] 给出基于证据的接入建议或未成立结论；如建议改生产，另列明确变更与验收条件，不把实验执行等同已上线。

## 验证与导航

参考：[早期三路对照报告](../../../outputs/verification/gemini-material-input-comparison/report.md)、[冻结样本](../../../outputs/verification/gemini-material-input-comparison/samples.json)、[已有参考](../../../outputs/verification/gemini-material-input-comparison/references.json)、[补归类适配器](../../../lib/media-core/adapters/video-analysis.ts)、[归类提示词](../../../lib/media-core/adapters/video-analysis-prompt.ts)、[分析与补归类编排](../../../lib/live-mixcut/formula/material-notes.ts)。

## 交付与完成规则

交付独立实验报告和输入／输出证据。无论是否证明 ASR 足够，都如实给结论；样本尚缺时保留未完成项。不阻塞边界实施，不隐式授权更换分类器或全量重归类。

## Comments

2026-11-16：现有源码已经允许在补归类中传入 speechText，本任务验证效果与实际覆盖路径，不另造重复分类服务。

2026-11-16：完成独立对照实验，报告与全部输入／输出证据在 [docs/verification/luna-09-usage-evidence/report.md](../../../docs/verification/luna-09-usage-evidence/report.md)。

- **实际输入**：初次画面归类 847 条，未接收 ASR/音频，但 58 条文件名含计划台词；缓存观察补归类 131 条，63 条有实际 ASR、68 条无语音，assigned 且有 ASR 62 条。V+A 臂只发清洗后的实际 ASR 文本，不发送图片或原声音频；V 臂 `speechText: null`。捕获请求 100/100 与本地提示词一致，模型 `GPT-5-6-Luna-Standard`，实际 temperature=1（适配器请求 0.1 被 Luna 适配器强制为 1）。
- **对照与结果**：22 条真实素材 × 2 臂 × 2 轮 = 88 次真实对照，加 12 次合成促销语境探针；两轮各 50 次请求全部 HTTP 200，0 重试。主轮/重复轮聚合完全一致：钩子 2/9→6/9，痛点 0/4→2/4；钩子误报 0/8→2/8，痛点误报 0/14→1/14；促销正例 0，召回不计算，16 条真实促销负例两轮 0 误报。两轮完整 folder set 31/44 相同，但 hook/pain/promo 标签 44/44 相同。
- **人工参考**：7 条人工 folder set 中 4 条有可复用缓存观察；文本-only 补归类复现 0/4（S19 钩子、S20/S22 体验、S21 氛围结尾均未命中）。人工 folder set 本身未改写，快照仍为 7 条。另有 3 条人工 set 因没有缓存观察未纳入比较。
- **促销缺口**：全库检索 267 条已转写缓存、619 条 inventory、1,866 条素材资料、263 条原声引用；没有真实明确促销正例，也没有人工确认的促销 folder set。仅有“省3000”“机会来了”“猜多少钱”等边界样本。合成探针中 2/2 明确优惠/赠品/CTA 命中、3/3 困难负例未误报，但这不能替代真实促销召回。**验收第 2 项保持未勾选。**
- **建议**：不切换默认分类器；ASR 文本只作钩子/痛点辅助证据；任何生产改动先补人工确认的真实促销正例、困难反例、ASR 失败分支及同模型复跑条件。人工用途优先、八类词表和空分类保持不变。
- **检查**：`node scripts/live-mixcut-port/run-tests.mjs scripts/luna-09-usage-evidence-lib.test.ts` → 1/1 通过；`npx tsc --noEmit` → 通过；focused ESLint 无输出（无 findings）。生产数据根未被使用；运行前清除 `LIVE_MIXCUT_DATA_ROOT`，`CREATIVE_STUDIO_DATA_ROOT` 断言为隔离 `db-snapshot`。
- **未完成原因**：缺一条人工在推理前确认的真实明确促销正例（实际优惠、券、立减、到手价或购买行动），以及对应人工参考。**Execution 保持 claimed（不设 resolved）**，不阻塞边界实施，不授权更换分类器或全量重归类。
- **提交**：`775ca61`（`t09: 补验钩子痛点促销的声音证据`）。
- **合并复验**：`git merge spec/luna-material-boundaries`（integration tip `8db33b1`）无冲突，merge commit `473728a`。合并差异只涉及边界事实/usableRanges，未改补归类函数、提示词或用途词表；未重跑 100 次正式对照。合并后 `npx tsc --noEmit` 通过，`luna-09-usage-evidence-lib.test.ts` 1/1，focused ESLint 无 findings，S07 单次分类冒烟仍为 hook+speech，`live-mixcut-boundary-facts-contract.test.ts` 1/1。
