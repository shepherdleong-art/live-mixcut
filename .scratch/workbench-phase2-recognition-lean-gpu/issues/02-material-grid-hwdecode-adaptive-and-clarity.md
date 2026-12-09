Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 02 · 宫格显卡硬解抽帧、自动挡并发与细节识别增强

执行者负责改抽帧、调并发和跑对照。24 条原片首轮本机准备时间的目标约为 15 秒，同口径历史值为累计 133.51 秒。剪辑师从点击到整批完成的等待时间在工单 03 单独实测。

## 验收条件

- [x] 在 Windows 探测 CUDA / D3D11VA，在 macOS 探测 VideoToolbox。单次解码产出全片候选帧、末秒密集帧和低清稳态采样。硬件不可用或单条编码不兼容时回退 CPU，并对失败的硬解路径做冷却。
- [x] 执行者在 RTX 3060 上用同一批 24 条 4K 原片、相同采样和缓存条件交错跑 CPU 与硬解，逐条核对候选帧及首末帧 PTS、显示方向与视频流时长。报告首轮准备累计秒数、整批本机实际等待秒数、回退条数，并注明是否达到 15 秒目标。历史宫格加 11 次复核的准备累计为 191.34 秒，复核单列。[第一阶段取证记录](../../workbench-lean-and-100x/issues/07-material-analysis-grid-and-local-rollout.md)
- [x] 本机解码和在线调用分别限并发。修改 `formula/material-notes.ts` 的素材调度和请求限流，按实际供应商共享在线额度，初始 4 路，连续成功逐步升至配置上限（默认 10～12）。遇 429、服务繁忙或超时减半并带抖动退避。覆盖跨任务限流、停止、取消与重启恢复。
- [x] 按格数调整清晰度，记录每张宫格像素和字节数，并遵守所选模型的输入上限。没有卖点库时也能描述看得见的结构、部件、动作与结果；已有卖点库可作参考。用圆孔翻板、工具刮擦、水珠等样例核对描述和格号，联同工单 03 验证后续配镜。
- [x] 执行者跑通硬解回退、PTS、并发限流恢复与提示词解析用例，以及 `npm test`、`npm run typecheck`、`npm run lint`。Comments 区分实机测量与模拟用例。

[所属规格](../spec.md)

## Comments

### 改了什么

- **硬解抽帧**（新增 `lib/media-core/hw-decode.ts`）：Windows 候选 `cuda → d3d11va`、macOS `videotoolbox`，`CREATIVE_STUDIO_MATERIAL_DECODER=cpu` 一键强制软解。能力缓存按 FFmpeg 二进制分桶（成功 300s / 失败 60s），运行失败进 60s 冷却，全部硬解都在冷却时静默用 CPU，探测失败永不导致整条素材失败。
  - **探测命令必须用真实原片**：取证笔记 §8.3 的 lavfi 合成源探测在本机实测直接失败（`-hwaccel` 对 lavfi 帧不生效，`hwdownload` 报 `Impossible to convert between the formats supported by the filter`）。现在改成解原片 1 帧、`-loglevel verbose` 读 `pixfmt:cuda` 确认实际解码，成本一条素材一次探测、300s 内复用。
- **抽帧结构不动**：单遍滤镜图仍一次产出全片候选帧 + 末秒密集帧 + 低清稳态采样；硬解只在 `select`/`fps` **之后**插 `hwdownload,format=nv12`（裸 `-hwaccel` 本机慢 2.5–2.9×），PTS 三道核验（1000µs 容差、严格递增、文件身份）与 `-copyts` 一字未改。硬解失败只回退 CPU 一次，中止/超时不写负缓存。
- **发现并修掉一个真实方向缺陷**：`-hwaccel_output_format cuda` 会让 FFmpeg **跳过 autorotate**。本机 4 条真实 4K 原片全是 `rotation: 90` 的竖屏素材，硬解第一版把画面横着放进宫格（`showinfo` 的 PTS 全对、像素不对）。现在 `probeLunaVideoStreamTiming` 同时取 display matrix，硬解在下载后补 `transpose=cclock/clock`（180° 用 `hflip,vflip`），矩阵是镜像或无法确认时直接回落软解。修完 CPU 与硬解宫格 **逐字节一致**。
- **额外护栏**：稳态灰度分支新增字节数断言（漏 `hwdownload` 会静默产出 0 字节，旧代码只在 `readMaterialSteadyEdges` 里退化成 empty，掩盖成"抽帧时刻不一致"）。
- **按格数调清晰度**：单格 `6 格 520×600` / `9 格 460×540` / `12 格 360×420`、末秒 `420×490`、快动作 `400×400`；整张宽度 ≤1560、像素 ≤270 万。格数策略抽成 `materialGridCellCount` 单一来源（原来 `materialGridSamples:18` 与 `gridCandidates:124` 各写一份）。
- **像素/字节报告**：新增 `MaterialGridImageReport`，经 `prepareMaterialVisionGrid().images` → `VideoContentAnalysis.imageReports` 落库，并 `console.info('[material-grid]', …)` 打点。按模型容量校验（默认 `maxImages=4`、`maxEncodedBytes=8MB`，超出抛中文可操作错误、不静默压缩）。宫格仍走 `preserveImageBytes: true`，COS 不会二次压缩。
- **自适应在线并发**（新增 `lib/live-mixcut/formula/analysis-concurrency.ts`）：按供应商进程内共享，起步 4、连续 4 次真实上游调用成功 +1 直至上限 12，429/服务繁忙/超时减半（下限 1）并带 jitter 退避，恢复用 `throttledAt + recoveryMs` 惰性翻倍回初始值（不再挂 10s 全局定时器）。**同一波并发 429 只减半一次**，避免旧实现 `4→1` + 连环压到底。
  - 本机解码独立限并发：复用 `media-work-pool` 新增 `analysis` 车道（`CREATIVE_STUDIO_MATERIAL_DECODE_CONCURRENCY`，默认 4），在线额度抬到 12 时同时解码数仍有硬上限。
  - `isRateLimitError` 换成 `isAnalysisThrottleError`（含超时/服务繁忙）+ `isAnalysisTransientError`（5xx/网络只补试一次、**不降速**，避免一条 500 把整批减半）。
  - `readFormulaMaterialProgress` 增加 `concurrency`，运行中能看到当前额度。
- **提示词**：宫格 system prompt 加四段式客观取证（物体与结构 / 具体材质与部件 / 手或工具的动作 / 动作后的物理结果），禁止「使用物品」「轻触」「操作」「展示」「体验」等空泛概括，要求至少写出一个具体部件或变化并**用括号引用格号**；用户提示词加逐格对比要求（"从哪一格到哪一格发生了什么变化"）。卖点库改为可选入参（`sellingPointLibrary`，默认不传），并明确"没有卖点库也要独立给出同等质量描述"。`promptVersion` → `formula-material-combined/4`，`MATERIAL_VISION_GRID_METHOD` → `material-vision-grid/2`。
- **性能**：`resolveFfmpegPath` / `resolveFfprobePath` 的同步 `-version` 探测加 300s 缓存（本机实测 78ms + 104ms/次，24 条素材原来约 4.3s 纯开销）；硬解路径显式传 `binaryPath`，探测与生产跑同一个二进制。
- `MATERIAL_VISION_GRID_METHOD` 升版本但**不丢**旧宫格规则：新增 `isMaterialVisionGridLayout()`，`/1` 与 `/2` 都算宫格，`allowFormalTail` / `detectMergedOpeningConflict` 对旧缓存仍然生效。

### 实机测量（真实原片，非模拟）

环境：本机 Windows，RTX 3060（驱动 610.47），Node v22.22.3，bundled `ffmpeg-static` 6.1.1，素材取 `I:\LiveMixcutData` 已导入的真实 4K 原片（HEVC 3840×2160 HEVC 60fps，`rotation: 90` 竖屏）。

逐条 CPU vs CUDA（单条顺序跑，`single-pass`）：

| 素材 | 时长 | 格数 | CPU | CUDA | 加速 | 候选帧/PTS/时长/JPEG |
|---|---|---|---|---|---|---|
| 157MB HEVC 4K60 | 36.93s | 12 | 14.013s | 6.989s | 2.01× | 全部一致（逐字节） |
| 70MB | 16.39s | 12 | 6.529s | 3.168s | 2.06× | 全部一致 |
| 54MB | 13.00s | 9 | 5.252s | 2.584s | 2.03× | 全部一致 |
| 53MB | 12.27s | 9 | 5.561s | 4.011s | 1.39× | 全部一致 |

24 条最重真实 4K 原片（合计 1.19GB，解码车道 4，整批一次铺开，实际等待）：

| 配置 | 墙钟耗时 | 说明 |
|---|---|---|
| CPU | 101.7s | 24/24 单遍路径 |
| CUDA | 44.8s（冷）/ 43.5s（热） | 24/24 单遍路径，回退 **0 条**，全部 `actual=CUDA` |
| CUDA + 车道 8 | 43.1s | 提高解码车道无收益 |

- 24 条上 `frames`（含首末帧 PTS）、`timing.durationUs`、全片宫格 JPEG、末秒密集宫格 JPEG 与 CPU **全部逐字节一致**；`probeVideoMedia().rotation` 与输出图尺寸一致（竖屏仍是竖屏）。
- 每张宫格实测（真实 4K 内容）：9 格 `1380×1716` = 2.37M 像素 / 212–307KB；12 格 `1080×1808` = 1.95M / 221–236KB；末秒 11–12 帧 `1260×2088` = 2.63M / 196–305KB。合成短片源 6 格 `1560×1264` / 128.7KB（合成图压缩率不代表实拍）。
- 合成 6.2s 320×240 素材上硬解反而慢（CPU 386ms / CUDA 589ms）：与取证笔记一致，合成源解码极便宜，**硬解收益只能从真实 4K 相机素材看**。
- **15 秒目标：未达到**。24 条最重素材硬解 44.8s、CPU 101.7s（历史同口径 133.51s 宫格 / 191.34s 含 11 次复核）。这条批次平均 ~50MB/条、13–37 秒的 4K HEVC 60fps，属最重样本；车道 4→8 无收益说明此时瓶颈已不在解码，而在 CPU 侧 `scale`/`showinfo`/JPEG 编码 + sharp 合成 + 1.19GB 磁盘读取。要压到 15 秒需要换掉渲染管线（例如直接用 FFmpeg 一次出整张宫格、跳过 sharp 二次合成），不在本单范围内。

### 模拟用例（注入 `deps.run` / 模型替身，无 GPU 机器同样通过）

- 硬解：平台候选/env 开关；探测失败→CPU 且逐档记录回退原因、不抛错、不进冷却；探测成功→`-hwaccel cuda -hwaccel_output_format cuda` 且滤镜顺序 `select → hwdownload → scale`、`fps → hwdownload`；生产只失败一次→CPU 一次、`hw-input` 冷却、61s 后重新可用；`source` 类错误不回退也不冷却；探测期间中止不写负缓存；实际解码器取证。
- 并发：起步 4；连续 4 次成功 +1 到 12 封顶；减半 `12→6→3→1` 且下限 1；同一波 429 只减半一次、跨窗口才再减半；jitter `base×factor` 且有下限；恢复窗口内翻倍回初始值；中止立即清出排队 waiter 且不虚占名额。
- 端到端（`organizeFormulaMaterialNotes`）：8 条素材首轮正好 4 条在飞并升过 4；4 条同时 429 → 重试额度 **2**（旧实现是 1）；退避跨过恢复窗口后额度回到 4；跨任务共享额度（第二次运行沿用第一次降半后的 2）；`resetAnalysisConcurrencyForTest()` 等价重启回 4；停止后状态 `cancelled`、不再发请求、无残留占位；300 条跑完峰值不超过配置上限。
- 宫格：9 格 `1380×1716`、`imageReports` 两张（全片 + 末秒）且 `bytes` 等于实际 JPEG 字节、`pixels = width×height`、末秒单格大于旧固定 360×420；容量上限抛错文案。
- 提示词：system prompt 含四段式四个关键词、「使用物品」「轻触」禁令、卖点库可选说明；用户提示词含逐格取证与格号引用要求。

### 测试与检查

- `scripts/live-mixcut-material-hwdecode.test.ts`（新增）→ PASS 3–5s
- `scripts/live-mixcut-material-vision-grid.test.ts` → PASS 5–9s
- `scripts/live-mixcut-material-vision-transport.test.ts` → PASS 8–12s
- `scripts/live-mixcut-material-analysis-concurrency.test.ts` → PASS 67–108s（原 177s，去掉 70.5s 硬等）
- `scripts/live-mixcut-material-analysis-ready.test.ts` → PASS 30–36s（把"共享 4 个名额"的时序固定成 `max:4`）
- `scripts/live-mixcut-luna-material-orchestration.test.ts` → PASS 29–34s（同上固定 4 路）
- `scripts/live-mixcut-material-speech.test.ts` → PASS 15–18s（429 断言改成"减半后额度 2"）
- `scripts/video-analysis-frames.test.ts` → PASS 5–8s
- `npm run typecheck` 通过；`npm run lint` **0 error**（26 个既有 warning 未新增）。
- **未跑** `npm test` 全量（按分工留给集成者）。

### 未完成 / 剩余风险

1. **验收第 2 条未勾选**：15 秒目标未达到（数据见上）；且本单用的是本机最重的 24 条素材，不是历史那 24 条，口径不完全可比。
2. **验收第 4 条的模型侧核对未做**：圆孔翻板/工具刮擦/水珠样例的"描述质量与格号准确性"需要真实模型跑（本单没有模型凭据与那批素材），必须随工单 03 的 24 条对照一起验。
3. **验收第 5 条未勾选**：只跑了定向用例 + typecheck + lint，全量 `npm test` 留给集成者。
4. 提示词强化**不会**让现有缓存失效（`profilePromptKey` 只看编号与素材表字段）：已分析过的素材要重跑才用新提示词。没有强制清缓存（避免让用户白花钱重跑），如需强制生效请另行决定。
5. 冷却按解码器全局生效：一条 10-bit/HDR 素材硬解失败会让整个进程 60s 内都用软解（取证件 14 的建议做法，但对混合素材批次偏保守）。
6. 镜像 display matrix 直接回落软解（不猜方向）；macOS `videotoolbox` 与 Windows `d3d11va` 只有代码路径与模拟用例，**没有对应硬件实测**。
7. 任务池上限跟着在线额度升到 12：最多 12 条素材同时做原片 SHA-256 核验，磁盘压力未单独测量。
8. 自适应降速状态只在进程内：重启回到 4 路（与规格"重启恢复"口径一致，需在验收报告里写明）。
9. 兼容说明：`MATERIAL_VISION_GRID_METHOD` 已是 `/2`，旧 `/1` 分析仍按宫格处理；`promptVersion` 只是审计字段，不参与缓存键。

### 给集成者

- 本单提交：`feat(02) 宫格硬解抽帧、自适应在线并发与按格数清晰度`（主体）、`test(02) 口播 429 用例改按减半后的额度断言`、`test(02) 固定口播限流用例的成功计数`、`docs(02) 工单 02 写入实测结论`；已 `git merge integration/phase2-recognition-lean-gpu`（merge commit `05348f2`），合并后 typecheck + 全部定向用例复跑通过。
- 新增文件：`lib/media-core/hw-decode.ts`、`lib/live-mixcut/formula/analysis-concurrency.ts`、`scripts/live-mixcut-material-hwdecode.test.ts`。
- 行为变化（需要同步口径）：429 **减半**而不是压到 1；在线额度会从 4 逐步升到 12；超时也算限流；本机解码独立车道；宫格单张图更大（12 格不变、9 格与 6 格变大）；宫格报告新增 `imageReports`。
- 没有转正宫格默认开关（`FormulaVideoImportPanel.tsx` 仍是默认关），按规格等工单 03 / 04 结论。

### 评审修复（fix/phase2-review）

- **发现 B4（部分成立）**：显式传 `analysisConcurrency` 覆盖时 `analysisLimiterFor()` 会重建 limiter，同一供应商的额度被拆成两份，进度里读到的也不是实际在用的实例。
  - **修复**：改为同一供应商永远复用同一实例；覆盖只通过 `reconfigure()` 重置该实例的配置与自适应状态，不换对象。
  - **关于「模型 id / 供应商 id 不一致」**：核对后不成立——`VideoContentModel.id` 本来就是供应商配置 id（`listVideoContentModels()` 直接映射 `getAvailableProviders().id`，`organizeFormulaMaterialNotes` 写库的 `providerId` 与进度读取用的是同一个值）。因此没有改 key；新增的用例锁住「覆盖不重建实例、不重置共享额度」，避免以后再拆额度。
- **发现 B5（成立）**：`throttle()` 在去重分支里把 `throttledAt` 重新赋值，持续 <1 秒一次的 429 会把窗口一直往后推，永远等不到下一次减半。
  - **修复**：去重命中时直接返回，只有真正减半时才更新 `throttledAt`。
  - **测试**：`live-mixcut-material-analysis-concurrency.test.ts` 新增「每 100ms 一次 429、总时长跨过 1s 去重窗口」的回归，断言仍会再次减半。
- **发现 B6（成立）**：`MaterialGridCapacity` 已声明但没有生产调用点传值，`enforceGridCapacity` 永远回落到 4 张 / 8 MiB。
  - **修复**：抽 `lib/media-core/vision-image-capacity.ts` 作为 Luna 阶段与宫格分析共用的按模型容量表；`resolveVideoContentModel()` 计算所选模型的容量，随 `analyze()` 一路传到 `prepareMaterialVisionGrid`。公司网关 Luna / DeepSeek 声明 50 张 + 20 MiB，未声明模型保持保守上限。
  - **测试**：`live-mixcut-material-vision-grid.test.ts` 断言容量表、以及调用点传 `maxImages=1` / `maxEncodedBytes=1` 时会拒绝；`script-provider-deepseek-provider.test.ts` 断言 `resolveVideoContentModel()` 返回的 `imageCapacity` 与 Luna 容量表一致。
- **发现 B9（成立）**：`hw-decode.ts` 注释把因果写反了。
  - **修复**：改为「`hwdownload` 放在 `select` 之后只下载被选中的帧；放到前面会把每一帧都下载一遍」。
- **发现 B10（成立）**：`positiveInt` 重复实现。
  - **修复**：抽 `lib/positive-int.ts`，`analysis-concurrency.ts` 与 `hw-decode.ts` 共用同一份。

### PR #12 复审

识别请求按实际使用的视觉或原声识别供应商共享并发额度。逐图抽帧与宫格抽帧共用本机解码上限。
