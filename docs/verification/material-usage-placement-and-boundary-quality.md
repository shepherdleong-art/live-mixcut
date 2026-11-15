# 素材用途位置偏好与有效片段运动边界：完整流程与真实样本验收

验收日期：2026-11-15，Windows 10 Pro 10.0.19045，Node v22.22.3。

分支 `spec/material-usage-placement-and-boundary-quality`，从基线 `f7c1efd` 创建；票 01（`a7af7e1`）、02（`aaba8f9`）、03（`a6f7836`）及验收中发现的证据修正（`15a4bf9`）已合入。

## 结论（先读）

- **票 01（用途位置偏好）完成并 resolved**：首镜、最后一行、排时间结尾镜头使用同一套软位置偏好；双用途不增权重、不同片重复；外来公式和旧快照不变。
- **票 02（首尾证据覆盖）完成并 resolved**：实际抽帧时间、端点覆盖、复核密度、边界换算和未完成状态均按契约落库；真实媒体回归通过。
- **票 03（运动边界）按用户验收关闭**：可控契约、版本升级、M8/M52/M1/M56 的真实表现符合预期，M16 识别到反向回移但边界需人工收紧；**M12 仍返回整段有效 0–9.603s**，人工目视约为 **1.0–9.2s**。用户 2026-11-15 确认：工作台第三步可以人工检查和调整，实际素材一般远短于 10 秒，M12 自动整段按**已知限制**接受，不作为模型识别质量通过；票 03 置 resolved。
- **票 04（组合验收）完成可控部分**：同一条「素材分析 → 统一素材资料 → 配镜 → 排时间」链路已用真实 SQLite、真实 FFmpeg 和可控服务跑通；实际编号公式、公式/替代/补镜/结尾镜头取段、M12 人工 1.0–9.2s、M16 人工 1.0–6.0s、冻结兼容和零隐式调用均有断言。M12 自动整段和 M16 自动边界偏松仍是已知限制。
- 运动连续性证据方案（光流、本地运动检测或视频模型等）另立跟进卡评审，不在本轮扩大技术范围。真实调用量与失败记录见下文。

## 一、可控服务与回归

运行（真实临时数据根、真实 SQLite、真实 FFmpeg／FFprobe、可控视觉替身；不调用真实收费模型）：

```sh
node scripts/live-mixcut-port/run-tests.mjs \
  scripts/live-mixcut-boundary-review.test.ts \
  scripts/live-mixcut-effective-boundary.test.ts \
  scripts/video-analysis-frames.test.ts \
  scripts/live-mixcut-material-analysis.test.ts \
  scripts/live-mixcut-material-flow-acceptance.test.ts \
  scripts/live-mixcut-material-folders.test.ts \
  scripts/live-mixcut-material-atmosphere-opening.test.ts \
  scripts/live-mixcut-migration-compatibility.test.ts \
  scripts/live-mixcut-generation-material-snapshot.test.ts \
  scripts/live-mixcut-ranges-rotation.test.ts \
  scripts/viral-planner.test.ts \
  scripts/live-mixcut-scheduling.test.ts \
  scripts/live-mixcut-selection.test.ts \
  scripts/live-mixcut-generation.test.ts \
  scripts/live-mixcut-voice-pipeline.test.ts \
  scripts/live-mixcut-frame-contract.test.ts
npx tsc --noEmit
```

结果：**16/16 通过**；类型检查通过。

覆盖的关键外部行为：

- 配镜：双用途、仅开头、仅结尾、无用途、仅全景事实、平台不符、查重冲突、开场全批不重复、同片首尾不重复、口播优先、fallback；双用途只形成一条候选且不增加使用/重合度权重。
- 排时间：结尾用途优先于 spare／全景展示／全景体验；没有结尾用途时保持原顺序和重复兜底；结尾镜头仍落在有效片段内且不静帧。
- 快照与旧产物：冻结用途被排时间读取；旧无用途字段快照按无用途兼容；外来公式顺序和旧快照 JSON 不变。
- 证据：全片观察保存实际图片时间和首末可解码端点；复核按短视频 0.1 秒／长视频全片间隔取样；端点缺失、时间戳不一致、抽帧异常都记 incomplete；整段结论必须实际覆盖首尾；partial 不越过下一张已观察帧、不扩到未观察尾部。
- 运动口径：提示词要求逐帧比较起手晃动、门框遮挡和收尾反向回拉；静态证据不足返回 uncertain；正式往返运镜允许保留；动作打点与有效片段分开。
- 方法版本：`boundary-frames/4`、`boundary-review/3`；旧方法结果只在用户显式「分析素材」时补，不在浏览、刷新、改用途时调用模型。

## 二、真实模型评估

用户于 2026-11-15 明确授权本轮真实视觉模型调用。评估只读正式数据根 `I:/LiveMixcutData` 中的库副本和原片；没有写入正式库或原片。

- 模型：`GPT-5-6-Luna-Standard`（供应商 `gpt`，公司运行方式，经本机 LiteLLM `127.0.0.1:4001`，视觉图片经受控 COS 传输）。
- 样本：TDY236 补跑批次 `be70418e-36a6-431e-a5b2-d262cba66b42` 的 M12、M16、M8、M52、M1、M56。
- 方法：`boundary-frames/4`、`boundary-review/3`。
- 结果文件：`docs/verification/material-usage-placement-and-boundary-quality/real-model-results.json`（含每条的初判原始结论、复核原始结论、最终边界、实际抽帧时间、端点覆盖和调用量；已去除真实文件名和本机绝对路径）。
- 人工目视对照页：`outputs/verification/2026-11-15-material-usage-placement-and-boundary-quality/m12-contact-sheet.html`（本机，不进 Git）。
- 真实抽帧 JPEG 和对照页按仓库约定只放本机 `outputs/verification/2026-11-15-material-usage-placement-and-boundary-quality/`，不进入 Git；提交的文档与 JSON 只保留编号、时长、方法、边界、实际抽帧时间和人工结论。

### 实际调用量

| 轮次 | 目的 | 视觉调用 | 结果 |
| --- | --- | --- | --- |
| 第 1 轮 | 初版六样本 | 6 分析 + 6 复核 = 12 | 暴露容器时长/端点探测缺陷：所有样本 `coversLast=false`，整段结论按未完成处理，未形成有效验收 |
| 第 2 轮 | 修复端点后重跑六样本 | 12 | M12/M1/M56 仍整段，M8 丢失开头门禁收紧；发现提示词和复核密度问题 |
| 第 3 轮 | 提示词修正后探针 | 2 分析 + 2 复核 = 4（M12/M8） | M8 恢复收紧；M12 仍整段 |
| 第 4 轮 | 0.1 秒加密复核探针 | 2（M12） | M12 仍整段 |
| 第 5 轮 | 最终六样本 | 12 | 最终证据（见下表） |
| **合计** | | **42 次视觉调用** | 未调用 ASR、TTS、文本改写或归类服务 |

第 1 轮的缺陷和失败记录保留在本节；`real-model-results.json` 保存最终第 5 轮结果，第 2 轮结果另存为 `outputs/verification/2026-11-15-material-usage-placement-and-boundary-quality/real-model-results-run2-six.json`（本机）作为中间轮次证据。

### 最终六样本结果

视频流时长与容器时长不同（音轨比画面长），分析边界按**视频流最后可解码画面**计算：

| 样本 | 视频流 / 容器（秒） | 初判 | 复核后最终边界 | 人工目视／对照结论 | 结果 |
| --- | --- | --- | --- | --- | --- |
| M12 | 9.603 / 10.094 | `model_entire` 0–9.603 | `reviewed_entire` 0–9.603 | **人工确认：1.0s 起稳定，9.2s 起反向回拉；应为约 1.0–9.2** | **未通过** |
| M16 | 6.903 / 7.403 | `partial` 0–6.625 | `reviewed_partial` 0–6.625 | 人工目视 **1.0–6.0s 可用，最后一秒回拉**；模型 0–6.625s 头部多留 1s、尾部多留约 0.6s，组合验收用人工区间 | 识别到反向回移，边界按人工收紧 |
| M8 | 8.937 / 9.428 | `partial` 3.0–8.937 | `reviewed_partial` 3.0–8.937 | 2026-11-14 用户已确认开头门框遮挡、3.0s 起正式可用 | 通过 |
| M52 | 8.820 / 9.330 | `partial` 0–8.125 | `reviewed_partial` 0–7.981 | 2026-11-14 用户已确认手部离画处收紧（约 8.0–8.5s） | 通过（更早收紧） |
| M1 | 6.803 / 7.287 | `model_entire` 0–6.803 | `reviewed_entire` 0–6.803 | 2026-11-14 用户已确认整段正式稳定 | 通过 |
| M56 | 5.885 / 6.373 | `model_entire` 0–5.885 | `reviewed_entire` 0–5.885 | 2026-11-14 用户已确认整段正式稳定 | 通过 |

### M12 失败证据

- 人工目视：对照页开头 0.0–1.9s、结尾 7.6–9.5s 每 0.1 秒一帧；用户确认 **开头 1.0s 起稳定、结尾 9.2s 起反向回拉**。
- 模型初判：`kind=entire`，0–9.603s；理由为「首帧已形成完整客厅与休闲椅构图，画面可直接用于产品展示」「末帧仍在连贯展示休闲椅」。
- 模型复核：49 张（首尾各 24 张 0.1 秒间隔 + 真实末帧 9.586s），仍返回 `kind=entire`；理由为「图1起画面稳定……未见起手晃动」「图25至图49持续进行连贯的横向展示运镜，未见反向回拉」。
- 端点覆盖已正确：`coversFirst=true`、`coversLast=true`，最后可解码画面 9.586s；不是证据缺失导致的误判，而是**静态画面语义没有识别出轻微晃动和收尾回拉**。
- 按规格：不得放宽断言、不得接受整段有效；本次没有通过 03/04 的 M12 必过项。

### 验收中修复的真实媒体缺陷

真实原片的音轨比视频流长（上表），原实现用容器时长作为「最后可解码画面」，并用 `-sseof`（按容器末尾定位）抽末帧，导致所有整段样本的末端点探测失败、M1/M56 无法整段有效。已修复：

- 新增 `probeVideoStreamDurationSec`，视觉分析按视频流时长计算，不受更长音轨影响。
- 末帧探测改为按视频流末尾绝对定位，不再使用 `-sseof`。
- 短视频（≤12 秒）首尾复核窗口缩短到 2.4 秒并加密到 0.1 秒一张（每边 24 张 + 真实端点，合计 ≤50 张）；长视频保持 5 秒窗口和全片间隔。
- 提示词增加逐帧比较：开头主体位置/水平线/墙角线的轻微变化、门框等前景遮挡、结尾相反方向回拉都要求收紧；静态证据不足返回 `uncertain`。
- 以上修正提交为 `15a4bf9`，并有 `video-analysis-frames.test.ts`、`live-mixcut-boundary-review.test.ts`、`live-mixcut-effective-boundary.test.ts` 的真实 FFmpeg 回归。

### 代码审查追加修正（不改变已记录样本的结论）

- 视频流起点非 0（MPEG-TS 等）：新增 `probeVideoStreamTiming`，分析记录 `videoStartUs`，抽帧和复核都把 showinfo 的绝对时间换算回 0 起再比较；负 PTS 也能正确解析。
- 末帧探测改为按视频流起点+时长定位，并留 1 秒余量，照顾低帧率/延时素材；端点探测失败会把原因写入覆盖问题，不再静默返回 null；应用关闭时不再吞掉中止。
- 复核终点只与**同一首尾窗口**里的下一张图取中点，跨窗口的空档不再被并入有效片段。
- 全片网格最多 48 张，给两张真实端点留位，避免第 51 张触发裁剪后留下假“间隔过疏”。
- 复核失败（`review.status='failed'`）会被重新视为待复核，不会因为方法版本已是当前值而永远不再重试。
- 长视频首尾复核至少 12 张/边（不粗于 0.42 秒），短视频加密阈值放宽到 15 秒；不会比旧版 12 张更疏。
- 排时间结尾池按素材身份去重，避免同一文件同时出现在多个池子时被重复加权。
- 素材详情的人工区间/原声校验改用原片实际（容器）时长，音轨比画面长时不会误报“超出原片时长”。
- 位置用途越级选择会在审脚本表标出“为了位置适配，超出前 K 个”，不再记成普通 top 选择。
- 真实抽帧/对照页移到本机 `outputs/verification/2026-11-15-material-usage-placement-and-boundary-quality/`，仓库只保留编号、时长、时间与结论。

## 三、组合流程验收

票 04 没有新增产品功能、界面或平行分析管线；新增 `scripts/live-mixcut-placement-boundary-acceptance.test.ts`，只沿现有「素材分析 → 统一素材资料 → 配镜 → 排时间」链路验收。

```sh
node scripts/live-mixcut-port/run-tests.mjs \
  scripts/live-mixcut-placement-boundary-acceptance.test.ts \
  scripts/live-mixcut-boundary-review.test.ts \
  scripts/live-mixcut-effective-boundary.test.ts \
  scripts/video-analysis-frames.test.ts \
  scripts/live-mixcut-material-analysis.test.ts \
  scripts/live-mixcut-material-flow-acceptance.test.ts \
  scripts/live-mixcut-material-folders.test.ts \
  scripts/live-mixcut-material-atmosphere-opening.test.ts \
  scripts/live-mixcut-migration-compatibility.test.ts \
  scripts/live-mixcut-generation-material-snapshot.test.ts \
  scripts/live-mixcut-ranges-rotation.test.ts \
  scripts/viral-planner.test.ts \
  scripts/live-mixcut-scheduling.test.ts \
  scripts/live-mixcut-selection.test.ts \
  scripts/live-mixcut-generation.test.ts \
  scripts/live-mixcut-voice-pipeline.test.ts \
  scripts/live-mixcut-frame-contract.test.ts
./node_modules/.bin/tsc --noEmit
```

结果：**17/17 通过**（新增组合验收 + 原有 16 项）；类型检查通过。

### 实际编号公式

六条真实样本边界作为输入（M12 用可控 partial + 人工 1.0–9.2s；M16 模型 0–6.625s 作对照、组合用人工 1.0–6.0s；M8/M52/M1/M56 直接使用 `real-model-results.json` 的最终边界），用途通过同一份分析资料写入统一素材资料，再由纯计算配镜产生编号公式：

| 成片 | 平台 | 实际编号公式 | 说明 |
| --- | --- | --- | --- |
| A-1 | 抖音 | `M8 M12 M16` | 首镜优先开头用途 M8；最后一行在平台可用的结尾候选中选 M16；M52/M56 只标小红书，被平台硬条件挡下 |
| B-1 | 抖音 | `M12 M1` | 首镜改用双用途 M12；同一成片最后一行不重复用 M12，由无用途 M1 兜底 |
| C-1 | 抖音 | `M1 M16` | M8 已当过开场时不重复；无用途 M1 仍可参与；最后一行选结尾用途 M16 |
| D-1 | 小红书 | `M56 M52` | 最后一行没有结尾用途候选时，仅全景 M52 仍是结尾适配事实 |

专项组合断言：

- **双用途在结尾**：`M1 M12`，M12 以同一条候选参与最后一行，不拆成两条、不增加权重。
- **查重上限 0**：X=`M8 M16`，Y=`M12 M1`；M16 已被 X 用掉时，Y 的结尾偏好服从查重，不硬配。
- **同片不重复**：最后一行同时排 M12 时仍选 M1，双用途不会让首尾重复同一镜头。
- **人工清空用途**：清空前同一行选 M56（结尾用途优先于更高分的无用途 M1）；清空后新配镜选 M1。
- **开场全批不重复**：四部成片开场分别为 M8、M12、M1、M56，无重复。
- **外来编号公式**：导入脚本表 `M56 M52 M16` 在设置、冻结请求和实际排时间中顺序保持 `M56 → M52 → M16`。

### 实际排时间取段

组合成片 S1（公式 `M8 M12 M16 M1 S99`，S99 缺号）与外来公式成片 S2（公式 `M56 M52 M16`）的实际取段。下表是本次实际运行结果；M52/M56 谁当补镜、谁当替代受可控素材身份排序影响，两种分配都只取各自有效片段：

| 成片 | 镜头 | 原片取段 | 有效边界/约束 |
| --- | --- | --- | --- |
| S1 | 公式 M8 | 3.00–8.92s | 真实边界 3.0–8.937s；开头门框遮挡已排除 |
| S1 | 补镜 M56 | 0.00–1.00s | 真实整段 0–5.885s；长配音补镜至少 1 秒，不静帧 |
| S1 | 公式 M12 | 7.48–8.88s | 人工区间 1.0–9.2s；动作做完 8.4s + 0.5s 余量按 25fps 就近取 12 帧 |
| S1 | 公式 M16 | 1.00–6.00s | 人工区间 1.0–6.0s；5 秒配音用满区间，不进入开头和最后一秒回拉 |
| S1 | 公式 M1 | 5.80–6.80s | 真实整段 0–6.803s；动作余量被有效片段终点夹住，不越界 |
| S1 | 替代 S99→M52 | 0.00–1.76s | 真实边界 0–7.981s；替代镜头同样只取有效片段 |
| S2 | 公式 M56 | 0.00–1.00s | 真实整段 0–5.885s |
| S2 | 公式 M52 | 0.00–1.00s | 真实边界 0–7.981s |
| S2 | 公式 M16 | 1.00–6.00s | 人工区间 1.0–6.0s；片尾收尾和多用原片都不越界 |
| S2 | 结尾 M12 | 7.88–8.88s | 人工区间 1.0–9.2s；双用途素材在结尾补镜中实际被选中 |

- **M12**：自动真实结果仍是 `reviewed_entire` 0–9.603s（已知限制，测试只读取并断言该记录，不作为模型质量通过）；组合流程设置用户确认的人工区间 1.0–9.2s，实际排时间全部落在 7.48–8.88s / 7.88–8.88s。
- **M16 人工入出点：1.0–6.0s 可用，最后一秒回拉（用户 2026-11-15 确认）**。模型 0–6.625s 偏松，组合验收用人工区间；本机 `outputs/verification/2026-11-15-material-usage-placement-and-boundary-quality/` 保存开头 0.0–1.9s 共 20 张、结尾 5.4–6.8s 共 15 张检查帧和 `m16-contact-sheet.html`（不进 Git）。
- **不静帧**：全部补镜不少于 25 帧（1 秒），每个镜头原片取段为正，时间线长度等于原片取段，`validateFormulaShortFilm` 无问题。
- **取段硬边界**：所有公式、替代、补镜、结尾镜头都按各自 `usableInUs`/`usableOutUs` 断言，允许的单帧取整误差不超过 1 帧。

### 冻结、人工优先与调用量

- 人工用途、人工说明、人工有效片段优先：删除 M12 画面分析后重分析，AI 返回的相反用途/说明没有覆盖人工双用途、人工说明和 1.0–9.2s 区间；M8 的人工开头用途同样保留。
- 人工清空：M56 人工清空为 `[]` 后，新配镜不再把它当结尾偏好；旧冻结快照仍保留当时的 `promo_ending`。
- 冻结兼容：创建生成请求后逐字比较 `request.input`，数值不变；冻结快照仍读 M56 的旧用途和 M12 的 1.0–9.2s；同一冻结请求重排 S2 得到逐字相同的时间轴；外来公式顺序不变。M8 冻结后新增的 3.5–8.0s 人工区间只出现在新资料，不改写旧请求。旧脚本、旧快照和旧时间轴没有被自动重写。
- 调用量：本轮组合验收 **0 次真实收费调用**；可控替身实际调用为视觉分析 7 次（六条首轮 + M12 重分析 1 次）、归类 0、首尾复核 0、原声识别 0；升级、刷新、浏览、改用途、无缺口的显式分析均 0 次。真实模型结果来自此前用户授权的 42 次调用，本轮只读复用。
- 未覆盖/限制：没有运行正式导出、真实 TTS、真实 ASR 或真实收费模型；M12 自动整段仍是已知限制；M16 人工 1.0–6.0s、模型 0–6.625s 偏松；25fps 下「动作完成 +0.5 秒」按就近帧取整，实际可能为 0.48 秒；本轮只覆盖六条真实样本和其编号，不代表其他素材类型或运动方式已全部可靠识别。

## 四、旧产物、版本与费用边界

- 方法版本升级为 `boundary-frames/4`、`boundary-review/3`；旧 `boundary-frames/3`、`boundary-review/2` 结果在显式分析时被补齐，浏览、刷新、改用途、读取旧批次都不会自动调用模型或重排。
- 旧冻结脚本、生成快照和旧成片继续读取当时事实；本次没有自动重分析全部旧素材、重排旧批次或重新导出。
- 人工用途、人工说明、人工有效片段和人工清空继续优先；边界未完成不删除其他已成功资料。
- 真实评估只调用视觉分析与复核，共 42 次视觉调用；未调用 ASR、TTS、文本改写、归类或正式导出。正式库和原片未被写入。
- 可控测试与真实模型证据分开记录：可控测试证明契约和落库，真实模型评估证明识别结果；人工观感只覆盖本轮确认的 M12 和此前已确认的 M8/M52/M1/M56。

## 五、未完成项与下一步

1. **M12 自动识别仍是已知限制**：静态图片在 0.25 秒和 0.1 秒两种密度下都无法让当前视觉模型稳定识别轻微起手晃动和收尾回拉；用户接受在工作台第三步人工调整（1.0–9.2s），不作为模型质量通过。
2. **运动连续性证据方案另行评审**：可选方向包括光流、本地运动检测、另一视频模型或完整原片上传；这些都在原规格的 Out of Scope 内，必须先评审并由用户授权后再实施（已有跟进卡）。
3. **票 04 组合验收的可控部分已完成**：真实临时 SQLite、真实 FFmpeg 与可控服务下，用途位置偏好、实际编号公式、有效片段、M12 人工 1.0–9.2s、M16 人工 1.0–6.0s、冻结兼容和零隐式调用均已通过；剩余是真实导出/真实收费模型等本轮明确未执行的项目。
4. **M16 人工目视已记录**：用户确认 1.0–6.0s 可用、最后一秒回拉；模型 0–6.625s 偏松，组合验收采用人工区间，模型边界保留为对照。

## 复现

```sh
node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-boundary-review.test.ts scripts/live-mixcut-effective-boundary.test.ts scripts/video-analysis-frames.test.ts
node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-placement-boundary-acceptance.test.ts
npx tsc --noEmit
```

真实模型评估脚本为本地未跟踪文件 `.scratch/material-usage-placement-and-boundary-quality/real-boundary-eval.mjs`；默认只打印计划，显式 `--run-real` 才调用付费模型。运行命令：

```sh
node .scratch/material-usage-placement-and-boundary-quality/real-boundary-eval.mjs \
  --app-root .worktrees/integration --run-real --codes M12,M16,M8,M52,M1,M56
```

脚本只读复制正式库，不写正式库或原片；COS 受控媒体传输不可用时只报告 blocker，不绕过 provider-execution-gate。
