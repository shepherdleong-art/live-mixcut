# M31 有效片段只读核验

核验时间：2026-11-16。未调用收费模型，未修改正式数据库、原片或生产代码。SQLite 使用 `mode=ro` 和 `PRAGMA query_only=ON`；证据文件仅写入工作区 `outputs/verification/effective-range-editor/analysis-evidence/`。

## 结论

M31 的 0–9.02 秒来自两次模型明确的 `entire` 判断，不是缺字段回退，也不是漏跑复核。当前运行的桌面构建与源码的分析方法、复核方法和相关提示词一致。真实画面约 7.7–8.1 秒开始明显上抬，随后向右回摆；模型把这些变化继续判断为正式、稳定的产品展示。现有静帧证据支持“模型没有把该段运动判为退出正式拍摄状态”，但不能仅凭此次核验认定精确人工出点。

另有独立、可重复验证的抽帧时间问题：标签用输出序号乘间隔，实际图片来自更晚的原片帧。M31 全片第一张标 0.00 秒，实际源帧为 0.116667 秒；复核最后一张标 8.644163 秒，实际约 8.82 秒。此问题影响边界精度，但不能单独解释本条整段误判——本条全片分析的第 37 张已经包含真实末帧 9.003333 秒。

## 数据位置与运行构建

- 实际数据根：`I:/LiveMixcutData`。`start-desktop.cmd:15` 将 `LIVE_MIXCUT_DATA_ROOT` 默认设为这里；默认 `%APPDATA%/LiveMixcut` 中没有实拍混剪任务，不能以其统计当前截图。
- 数据库：`I:/LiveMixcutData/data/workbench.db`。
- 当前服务：`http://127.0.0.1:14813`。只读 `/api/desktop/health` 返回的 instanceId 与 `storage/run/electron-service.json` 一致：`2e61d688-cc1e-44e7-831f-88a5884746b1`。
- 运行首页 HTML 包含构建 ID `ymrZ6T4t6CeWacqst77EA`，与本地 `.next/BUILD_ID` 一致；构建文件时间为 2026-11-16 00:17，桌面进程来自当前仓库 `node_modules/electron/dist/electron.exe`，00:17:40 启动。
- 对应 standalone chunk：`.next/standalone/.next/server/chunks/lib_media-core_adapters_video-analysis_ts_0rpoq30._.js`，时间 00:16:46。已检查其中 `boundary-frames/2`、`boundary-review/1`、首尾每边 12 张、`fps=1000000/<interval>`、按序号生成 `timeUs`、初判证据传入复核等实现，与当前源码一致。
- 这里核验的是分析相关版本与行为，不代表本轮后续 UI 修改已进入运行构建。

## 截图对应身份与分析

任务：`20261116-B店-PS289-实拍混剪-测试`。

- projectId：`ca2d7a51-b2dd-4589-ab54-13ff402e8094`
- batchId：`8cb0c65d-4097-4634-8981-35e93c900e2b`
- collectionId：`d1769635-9df1-4801-a8fa-fac57fa474d2`
- assetId：`dff9d91d-9a19-44cb-b9d4-20584483491d`
- bindingId：`8ec24f6e-a9be-4567-9465-3420411d7fba`
- 素材编号 M31，原文件名 `2026_02_07_11_47_IMG_9943.MP4`。
- 来源是健康 `linked` 原路径：`G:/2026/20260207-PS289-强尼/素材/2026_02_07_11_47_IMG_9943.MP4`。
- ffprobe：HEVC，541 帧，视频时长 9.020000 秒，末帧 PTS 9.003333 秒，音轨时长 9.012812 秒；不是音轨尾巴把时长撑长。
- 分析保存时间 `2026-11-16T01:02:07.247Z`，模型 `GPT-5-6-Luna-Standard`，方法 `boundary-frames/2`，全片抽帧间隔 250000 微秒。
- 原始 `boundary.raw`：`kind=entire, startFrame=1, endFrame=37`。初判状态 `model_entire`，0–9020000 微秒，`corrections=[]`。
- 初判起点理由：“第1帧已经是沙发主体清晰可见的正式展示画面。”
- 初判终点理由：“末帧仍在展示沙发和室内环境，没有明确的内容退出信号。”
- 初判总理由：“全段均为连续的沙发产品展示运镜，未见调机位、遮挡或正式内容结束。”
- 原始动作判断为 `continuous`，0–9020000 微秒，`doneUs=null`，但最终有效片段从 boundary 派生。
- `qualityIssues=[]`。

复核：`method=boundary-review/1, status=reviewed, kind=entire`，最终 `reviewed_entire`，0–9020000 微秒。

- 原始返回 `startFrame=1, endFrame=24`。
- 起点证据：“图1中沙发主体已清晰完整入画，画面构图稳定且无明显遮挡，已进入正式产品展示状态”。
- 终点证据：“图24仍保持对沙发及室内环境的正式展示构图，未见撤镜、明显抖动、遮挡、离场或其他退出正片信号”。
- 总理由：“首尾均处于连续、稳定的产品展示运镜中，未发现应排除的非正式拍摄片段”。
- 请求 24 张，开头窗口 0–4.51 秒，结尾窗口 4.51–9.02 秒，每边 12 张，记录的最后时间为 8.644163 秒。
- `audio.used=false, cueCount=7`。实际原声识别为“嗯。我像个呆子。嗯”，最后“嗯”为 8.72–8.80 秒，没有明确 cut/好类尾部口令。不能将没使用这条声音当作漏尾依据。

## 同批次分布

128 个素材身份，127 有画面分析；全部使用 `boundary-frames/2`、`boundary-review/1`、`GPT-5-6-Luna-Standard`。人工有效片段记录为 0。

| 口径 | 数量 |
| --- | ---: |
| 初判 entire / partial | 118 / 9 |
| 最终 reviewed_entire / reviewed_partial / incomplete | 94 / 32 / 1 |
| 复核 reviewed / uncertain / 调用失败 | 126 / 1 / 0 |
| 已完成边界 | 126 |
| 已完成边界中起点为 0 | 119 / 126（94.44%） |
| 已完成边界中数值覆盖全片 | 96 / 126（76.19%） |
| 只裁开头 / 只裁结尾 / 首尾都裁 | 6 / 23 / 1 |
| 已分析行 usableInUs 为 0（包括 incomplete 的 0/0 占位） | 120 / 127 |
| 终点等于原片时长 | 102 / 127 |
| 复核使用声音证据 | 0 |

“reviewed_partial 32”不等于实际裁短 32 条：M86 和 M106 的模型返回 `partial`，却选了第 1 张至最后一张，最终数值仍覆盖全片。不能仅按状态词统计裁短率。

运行 `87908315-ae20-471d-adca-70063d082ede` 的阶段进度：video 127/128，review 127/127。M115 画面分析遇 HTTP 451 上游内容审核拒绝，导致总运行标记 failed；与 M31 的边界复核无关。M94 复核返回 uncertain，按 0/0 占位且保留 incomplete，没有静默补全片。

## 帧证据与可验证代码问题

证据目录：`outputs/verification/effective-range-editor/analysis-evidence/`。

- `m31-database-record.json`：M31 身份、原始分析与复核记录。
- `ps289-batch-summary.json`：批次统计、运行阶段和逐条边界摘要。
- `m31-probe.json`：原片媒体信息。
- `m31-frame-manifest.json`：16 张代表帧的真实源帧索引与 PTS。
- `m31-overview.jpg`：0–7.50 秒代表帧。
- `m31-tail.jpg`：8.00–9.003333 秒代表帧。
- `m31-review-tail-reproduction.jpg`：复核结尾窗口 12 张图片的重新抽取，标明标签时间与真实源帧时间。
- `m31-fps-reproduction.json`、`initial/showinfo.log`、`review-tail/showinfo.log`：使用仓库自带 ffmpeg，比较 fps 前后图片 checksum 与源 PTS。缩放移到 showinfo 前以降低离线核验负载，不改变 fps 选择；不是历史请求原图（正式分析完成后会清理缓存）。

已看见的变化：首帧 0 秒、0.25 秒、0.75 秒构图基本相同；中段继续沿沙发展示；约 7.7–8.1 秒构图明显上抬，随后向右回摆，墙面占比增加，沙发始终仍可见。静态缩略图不足以判定精确的运动速度、可用终点或起点是否应晚于 0；可将 7.7 秒附近作为人工播放核对候选，不能自动当作已确认出点。

`lib/media-core/adapters/video-analysis.ts:444` 与 `:655` 使用 ffmpeg fps 降采样；`:453` 与 `:660` 把图片时间写成 `window.startUs + position * interval` / `position * stepUs`。fps 输出时间与被选源帧 PTS 不相同。M31 复现：

| 抽帧位置 | 程序标签 | 实际图片源 PTS |
| --- | ---: | ---: |
| 全片第 1 张 | 0.000000 | 0.116667 |
| 全片第 31 张 | 7.500000 | 7.620000 |
| 全片第 37 张 | 9.000000 | 9.003333 |
| 复核 tail 第 1 张 | 4.510000 | 4.685000 |
| 复核 tail 第 12 张 | 8.644163 | 8.820000 |

复核 ffmpeg `-frames:v 12` 只写 12 张；showinfo 在滤镜排空时还显示过一张没有写到 JPEG 的预计算帧，已在 JSON 中另列 `unwrittenFilterFrames`，不能算作模型看到的第 13 张。

每边间隔用 `length / count`，最后一个标签不会落在窗口最后。9.02 秒短片的“首尾密集复核”实际标签间隔为 0.375833 秒，反而比全片 0.25 秒疏。另一方面，本条全片最后一张已覆盖原片真实最后一帧；不能把 M31 的整段结果归咎于尾部 0.38 秒完全漏看。

`readVideoEffectiveBoundary`（`:251`）与 `readVideoBoundaryReview`（`:519`）在 `kind=entire` 时直接使用 0–duration；合法 partial 选到最后一张时也把 endUs 扩到 duration（`:280`、`:544`）。这使没有精确覆盖首尾的抽样可以被扩成文件边界。M31 两次明确 entire，本身并没有发生字段非法或程序纠错。

现有 `scripts/video-analysis-frames.test.ts:45` 只验证 label 等于 `i * stepUs`，测试视频主要为不随时间变化的纯色，不能发现图片与标签不对应的问题。

## 复核锚定：事实与推断分开

事实：`lib/media-core/adapters/video-analysis-prompt.ts:89` 至 `:93` 在复核请求中明确给出初判状态、初判区间、起点/终点理由、起点/终点证据。M31 因此会把 `model_entire`、0–9.02 秒和“首帧正式、末帧没有退出信号”等先验叙述带入第二次视觉判断。运行构建也包含这些提示词。

事实：复核输入没有 `action` 对象，也没有直接传入动作的 `continuous`、`action.reason` 或动作 0–duration 区间。不能说复核把“动作打点”直接当边界；它带入的是初判正片边界及叙述。

推断：带入已有“全片正式”的叙述可能造成模型锚定，而只有静帧时，也容易把“每张还能看到沙发”当成“运镜始终正式”。当前记录支持这个风险，不能证明因果或确认移除文字一定能修复。

## 不调用收费模型的修正与验证建议

1. 时间修正应以实际解码帧 PTS 为准。选择目标采样时刻时保留选中帧的原片 PTS，将其用于标签、帧号换算和 request 证据；避免仅对现有标签加半个间隔，因为 VFR、seek 对齐与末帧都不是固定偏移。
2. 可用一次窗口解码的 `select` 选帧并记录保留帧的 source PTS，或先读帧时间表、确定索引后单次 `select`；不得用 `setpts`/fps 输出 PTS 冒充原始 PTS。首帧、末帧应显式保留，并在 50/24 张上限内重新分配其余图片。
3. 若继续沿用 fps，也必须保存被选原片帧的真实 PTS，而不是输出 PTS；仅改 `round` 参数仍不能证明标签准确。使用 checksum 的离线复现已证明两种 PTS 不同。
4. 添加真正随帧变化的离线合成片（逐帧编号或唯一色码），覆盖 24 fps、60 fps、VFR、非整间隔时长、非零 seek 窗口、单帧片、音轨比视频长。把图片解码识别出的帧号与保存 PTS 对应，误差限为原片一个帧时长；断言首尾覆盖且不超图片上限。测试 fake provider，只测试真实 ffmpeg、请求组装和解析，不调模型。
5. 边界若按实际最后可用帧与下一帧的中点处理，应使用相邻真实 PTS；不能继续假设恒定间隔。没有看到末帧时，不应仅因选中了“本请求最后一张”就推到 duration；全片合法 entire 的业务规则仍保留。

## 本轮提示词是否值得调整

值得作为独立的识别策略改进，但不能把本轮离线测试结果宣称为真实模型质量已经修复。

建议让复核先比较连续 2–3 张的方向、速度、构图和主体占比变化，区分“已建立的展示运镜”与“展示完成后的抬机、回摆、重找构图”；明确主体仍可见、单张仍好看也不能证明这一段仍是正式内容。要求给出发生状态转变的前后图号及画面变化，entire 也须说明首尾连续性，而不是只说最后一张仍有产品。避免把所有构图变化一律判坏：正常推拉摇移、转场式展示、全程正式内容仍可保留全片。

降低锚定可让复核使用候选窗口和必要范围约束，不先陈述“初判整段稳定”的理由；对已有合法部分区间的只收紧约束仍由代码保证。此项需要真实代表样本对照才能证实是否改善。

若采样或提示词改变，现行已完成方法缓存不会自动补跑：`material-analysis.ts:116` 同方法保留首份，`video-analysis.ts:418` 已 reviewed 返回不再复核。应明确版本/补跑策略，只在用户显式分析时消化新方法；不要为本轮人工区间编辑后台重跑或产生模型费用。人工编辑可立即作为本轮可验证交付，识别质量改进另列真实样本验收。
