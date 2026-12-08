Status: ready-for-agent
Execution: resolved
Blocked by: 03, 05

# 06 · GPU 零拷贝合成器单条 1080p 原型验证（PoC）

执行者在 Windows i7-12700KF / RTX 3060 上独立验证 GPU 合成。单条 30 秒 1080p 成片完整导出 1～2 秒是待验证目标。执行者交付计时、逐帧差异图和是否值得接入的建议。

## 验收条件

- [x] 从[工单 04](./04-remove-legacy-packaging-and-dead-code.md)取得已冻结的编排、参考 MP4 和可复跑基准。样本为 1080×1920、25 fps、约 30 秒，包含多个 4K 原片取段、至少一处变速、LUT、至少 15 句字幕、一套现行模板的 0.18 秒封面淡出与 0.3 秒便签动效，以及 EBU R128 混音。核对原片与资源指纹，同机复跑现行单遍管线。
- [x] 在独立实验目录验证实际使用的 FFmpeg 构建或原生 GPU 实现。记录解码、缩放、LUT、字幕与包装混合、编码各步的像素格式与设备，用滤镜图日志或跟踪证明主视频帧从解码到编码留在显存。单列透明贴图上传和音频处理；出现主视频帧回传时记录位置及耗时。
- [x] 对现行与原型分别测冷启动单条、预热后单条和连续 10 条。单条计时从提交导出到可交付 MP4 完整写出，含字幕包装、混音及封装；记录缓存条件、逐条原始秒数、总耗时、实际吞吐、显存峰值和 CPU/GPU 占用。冷、热两档分别判定是否达到 1～2 秒。同一成品的文件复用不计为重新导出。
- [x] 对齐所有输出帧，计算逐帧像素差，定位最差帧，并附封面淡出、便签动效、字幕和 LUT 切换的并排图。核对色彩、输出帧数、音轨时长、响度及镜头切点处的音画同步。以真实原片为输入核对指纹。
- [x] 执行者在 Comments 提交中文结论和证据链接，列出已达到与未达到的目标、适用硬件和回退路径。原型可得出暂缓接入的结论。只有质量、速度验收通过且用户看过报告并同意接入，才解锁 07。

[所属规格](../spec.md)

## Comments

### 2026-12-08 · 执行结果：**原型跑通，但建议暂缓接入**

报告：[`06-gpu-zero-copy-poc-report.md`](../06-gpu-zero-copy-poc-report.md)（含完整表格、证据索引、失败尝试）。
实验台：`experiments/gpu-zero-copy/`（独立目录，**未改任何生产代码**，工单 07 未实施）。分支 `t06/gpu-zero-copy-poc`。

**样本（04 的冻结基准不存在，按工单口径自建，已在报告 §2 标注）**：30.00 s / 750 帧 / 1080×1920 / 25 fps；取自冻结编排 `6460b2fe…` 的 4 段真实原片 + `G:\2026\20260207-PS289-强尼\素材` 的 6 段 4K HEVC 3840×2160；2 处变速（1.25× / 0.75×）、2 段自建 LUT、16 句字幕（来自冻结编排原文）、`overlay-minimal` 的 0.18 s 封面淡出与 0.3 s 便签动效（9 cue）、原声 EBU R128 前置测量+固定增益。一条命令重建：`node experiments/gpu-zero-copy/build-sample.mjs`；指纹在 `sample/manifest.json`。

**速度（真实测量，冷/热分别判定）**

| 档 | 现行单遍 | GPU 原型 | 倍数 | ≤2 s？ |
| --- | ---: | ---: | ---: | --- |
| 冷启动单条 | 88 599 ms | 23 750 ms | 3.73× | 两者都 **否** |
| 预热后单条（3 次均值） | 85 805 ms | 27 500 ms | 3.12× | 两者都 **否** |
| 连续 10 条（均值 / 总计） | 95 860 ms / 958.6 s | 28 085 ms / 280.8 s | 3.41× | — |

显存峰值：现行 816 MiB（10 连 1 599），GPU **11 996 MiB**（10 连 12 023，12 GB 卡几乎打满）；GPU 利用率 6～16%，说明瓶颈是回传同步而非算力。冷启动**未清空 OS 文件缓存**（无管理员工具），已在 bench JSON 里标注。**1～2 s 目标冷热两档均不达标**；即使放宽到「热路径 ≤3 s」也不达标，实测可达值 20～34 s/条。

**零拷贝取证（`trace/trace.json`）**：NVDEC→`scale_cuda`→`concat`→`overlay_cuda`×27→`h264_nvenc` 这一整段主帧全程在显存；但**8 处显式回传躲不掉**——本机 4K 原片 100% 带 ±90° 旋转（本构建无 `transpose_cuda`，6 处）＋无 GPU `lut3d`（2 处），回传合计 **1928 MiB**（650 帧）。严格零拷贝只在 4 段无旋转的 1080p/1440p 片段成立。透明贴图上传单列：字幕 0.2 MiB、便签序列 2.7 MiB（342 次）、封面 0.3 MiB，合计 ≈3.2 MiB，**不是瓶颈**。音频链与视频解耦，两路成片音频解码后 max delta = 0。

**画质（`quality/final.json` + 14 组并排图）**：两路各 750 帧逐帧对齐；平均绝对差 **5.81/255**、P95 11.03、最差 17.33（#362/#623–626），PSNR **30.72 dB**、SSIM **0.9753**。并排图覆盖封面淡出（5 组）、便签入/出场（4 组）、字幕（3 组）、LUT 切换前后（2 组）。帧数/时长/分辨率/帧率/编码一致；音轨 30.016 s（与视频差 0.016 s < 1 帧）；两路响度均 **-18.4 LUFS**（距 -16 目标 2.4 LU，**超 ±2 容差 0.4**，因 +20 dB 增益上限截断）；色彩标注不一致（GPU 侧 nvenc 自动标 `bt470bg`，现行无标注）；10/10 原片 sha256+mtime+size 渲染后不变（只读契约成立）。

**关键副产物（与 GPU 无关，建议单独修）**：现行单遍 88.6 s 里 **71% 是生产包装滤波**（封面 `geq` 对整条 30 s 逐帧算 + 便签 `zoompan/geq`）。变体实测：现行链去掉包装叠加后 **25.3 s**。也就是说 GPU 原型 3.1～3.7× 的加速里，大部分来自「把 0.18 s 淡出预烘成 4 帧」这个纯 CPU 架构改动。另外发现**生产「无口播/原声」路径可能存在 0.8 s 音画偏移**（`adelay=800|800,apad,atrim,asetpts=PTS-STARTPTS` 顺序会把片头静音当 NOPTS 丢掉，音轨只剩 29.2 s；按 `batch-renderer.ts:1377-1382` 的公式路径顺序才是 30.000 s）——本轮未改生产代码，建议单独核对。

**验收条件对照**（只标已验证的）

- [x] 第 12 条：独立实验目录 + 逐阶段像素格式/设备取证 + 回传位置与代价 + 透明贴图与音频单列
- [x] 第 13 条：现行/原型各自冷、热、10 连实测 + 逐条原始秒数 + 总耗时 + 吞吐 + 显存峰值 + CPU/GPU 占用；冷热分别判定
- [x] 第 14 条：全帧对齐、逐帧差、最差帧、四类并排图、色彩/帧数/音轨/响度/切点同步、原片指纹与只读复核
- [x] 第 15 条：中文结论 + 已达到/未达到 + 适用硬件 + 回退路径（本文即 Comments）
- [ ] 第 11 条：**部分**——样本按工单口径自建并标注。开工时 04 的冻结基准不存在；04 随后落地并随 `integration/phase2-recognition-lean-gpu` 合入，其 `baseline/contract.json` 输出口径与本样本一致（1080×1920/25fps/0.8 s 片头/29.2 s 正文/750 帧），但只含 4 段原片 + 3 个便签 cue；本样本为 10 段 / 6 段 4K / 9 个 cue。两者均由 manifest 驱动，可互换复跑。
- [ ] 速度（1～2 s）：**未达标**，冷 23.8 s / 热 27.5 s
- [ ] 质量「与现行等价」：**未通过**（PSNR 30.7 dB / 最差帧 17.3，scaler 实现差异未收敛）

**结论：暂缓接入。** 适用硬件 = 有 NVENC 的 NVIDIA 卡 + 生产 `ffmpeg-static` 6.1.1（自带 `scale_cuda`/`overlay_cuda`/`hwupload_cuda`/`hwdownload`，**不必换系统 FFmpeg**）；显存需求 12 GB 是本样本的下限，2 路并发大概率 OOM。回退路径三级：`NVDEC+GPU 合成` → `CPU 解码+GPU 合成` → `CPU 全链`。只有用户看过报告并同意、且速度判据改判（例如热路径 ≤30 s）与 scaler 差异收敛后，才建议解锁 07；07 的范围建议缩为「预烘动效 + GPU 叠加，4K 段 CPU 解码」。

### 2026-12-08 · 用户决定与两项副产物跟进

用户看完报告后决定：**07 不解锁、GPU 不接入**；只做「预烘动效」这一项纯 CPU 改动；同时要求把上面提到的 0.8 秒音画偏移查清并修掉。

#### 一、0.8 秒音画偏移：已核实为真实缺陷并修复（提交 `d157900`）

- 根因：`adelay` 插入的片头静音帧 PTS 为 NOPTS，而旧的非公式链把 `asetpts=PTS-STARTPTS` 放在 `atrim` 之后；该滤镜对 NOPTS 帧无法做「本帧 PTS − 首帧 PTS」，整段片头静音被丢弃。
- 触发条件（本机实测定位）：**非公式路径**（`formulaAudio` 为空，即统一配音／静音占位）**且上游带非零起始 PTS**。最现实场景是配乐为 MP3——encoder delay 让 `start_time≈0.023 s`。WAV 配乐不触发；有 MP3 配乐时非公式链音轨只剩正文长度（30 s 成片只剩 29.2 s），全片音画不同步。公式路径（原声＋配音）一直正确，不受影响。
- 影响面：**声音方式为「统一配音」或有配乐的静音占位成片**，命中概率取决于配乐文件格式。
- 修复：两条路径统一为 `adelay → asetpts=N/SR/TB → apad → atrim`，抽成纯函数 `buildBatchIntroDelayFilter`（`lib/live-mixcut/batch-renderer.ts`）。非公式路径不引入混音软限幅，响度行为不变。
- 证据：新增 `scripts/live-mixcut-audio-intro-sync.test.ts`，用真实 FFmpeg 跑 MP3 配乐断言片头保留 1.800 s，并在同用例内置修复前反例（必须复现丢 0.8 s，否则报错提示触发条件已变）。音频相关 4 个既有用例全部通过。

#### 二、包装逐像素滤镜按时间窗生效（纯 CPU 优化，成片 sha256 不变）

只改生产包装滤镜图，**不动 `batch-renderer.ts`**，架构仍是单遍。

**改了什么**（`lib/media-core/packaging-overlay-filter.ts`）

1. **封面**：`[cover:v]` 先 `trim=duration=<coverSec>` 再进 `format=rgba,geq`。原来封面 PNG 被 `-t totalSec` 循环成整条时间轴（750 帧）全帧逐像素求值，`overlay` 的 `enable='lte(t,coverSec)'` 只拦得住叠加那一步、拦不住上游；现在只有 `[0, 0.8s)` 的 20 帧进入 `geq`，之后靠既有的 `eof_action=pass:repeatlast=0` 透传。`buildPackagingOverlayCompositeArgs` 里封面输入时长同步改成 `coverSec`。
2. **便签**：每个 cue 先 `trim=start_frame=<ceil(startSec*fps)>:end_frame=<ceil(fadeEndSec*fps)>`，只让 `[startSec, fadeEndSec)` 的帧进 `pad`+`zoompan`+`geq`。**关键坑**：`zoompan` 会把输出 PTS 从 0 重新编号，所以必须在 `geq` 之前 `setpts=PTS+<startFrame>/<fps>/TB` 把 PTS 推回绝对时间轴——否则 `geq` 的 `T` 丢掉偏移、`back.out/back.in` 表达式全部错位（已用独立探针确认 `zoompan` 的 `in_time` 仍跟随绝对输入 PTS，只有输出 PTS 被重编号）。
3. 所有淡出/回弹表达式、`overlay` 的 `enable` 时间窗、位置、帧率、单遍结构**一字未改**。新增 `cueFrameWindow()`，`ceil(x*fps - 1e-9)` 防止 `1.8*25` 这类整值被浮点误差多丢一帧。

**真实计时（同一台机器、同一份 30.00 s / 750 帧 / 1080×1920 / 25 fps 样本、同一个 `ffmpeg-static` 6.1.1、同一个 `runExportVideo` 编码器选择器 nvenc p5）**

| 变体 | 单条耗时 | 说明 |
| --- | ---: | --- |
| 改造前（`current` 管线） | **89 218 ms** / **91 133 ms**（均值 **90 176**） | 两次独立冷进程 |
| 改造后 | **38 211 ms** / **32 349 ms** / **32 525 ms**（均值 **34 362**，中位 **32 525**） | 三次独立冷进程 |
| 改造后「去掉包装叠加」地板 | 25 146 ms / 25 476 ms | 复现了报告 §5 的 25 340 ms，说明机器条件可比 |

- **提速 2.6～2.8×**（均值比 2.62×，中位比 2.77×），单条 30 s 成片省 **≈56 s**。
- 机器当时有 ≈29～31% 的其它负载；首次「改造后」38.2 s 明显偏高，故取了 3 次；两次地板值与报告 §5 一致，可判定不是负载漂移。
- **成片逐字节一致**：`baseline-88s.mp4` / `baseline-2.mp4` / `after-1.mp4` 三个文件 **sha256 全部 = `8F2CB8875254439C225EC4ACCE78C9B450E362825ABABFC20615FE8F26CA3213`**，大小同为 35 278 873 B、750 帧、30.000 s。另有独立探针在 320×240 上用「半透明封面 + 带 alpha 渐变便签」逐帧对比改造前后滤镜图，**50/50 帧零字节差**（帧对齐 0.4 s 与非对齐 0.43 s 两种窗口都验过）。
- 改造后与地板的差（≈7～13 s）是包装的固有成本：10 层 RGBA 叠加（1 封面 + 9 便签）+ 270 帧 1620×2880 画布上的 `pad/zoompan/geq` + 342 帧便签 PNG 解码。再往下压只能走「便签动效预烘成 PNG 序列」（GPU 原型那条路），本轮按最小改动原则未做。

**测试**

- 新增 `scripts/packaging-overlay-window.test.ts`：断言封面链 `trim=duration=<coverSec>`、便签链 `trim=start_frame/end_frame` + `setpts=PTS+<frame>/<fps>/TB`、`back.out(1.5)`/`back.in(1.2)`/封面 `1-p²` 表达式与两个 `enable` 时间窗原样保留、命令行封面输入时长 = 封面窗口（不是成片时长）；并用真实 ffmpeg 实测「封面链只产出 20 帧」「便签链只产出窗口长度帧数」「成片 50 帧不变、窗口外逐字节一致、窗口内除入场首帧（p=0 无可见像素）外每帧都真的改变画面」。
- 通过：`packaging-overlay-window` / `live-mixcut-render-contract` / `live-mixcut-output-packaging` / `packaging-render` / `live-mixcut-renderer` / `live-mixcut-throughput`（6/6）。
- `npm run typecheck` 通过；`npm run lint` **0 error / 26 warning**（与基线一致）。

**残留风险**

1. `batch-renderer.ts` 未改，但它调用的就是同一个 `buildPackagingOverlayFilters`，所以生产主路径自动生效；它的封面输入仍是 `-t totalDurationSec`，由滤镜图里的 `trim` 兜住（benchmark 的 `current` 管线形状与此完全一致，测的就是这条）。
2. `enable='between(t,startSec,fadeEndSec)'` 现在与 `trim` 窗口冗余，但**故意保留**：它是 overlay 的语义护栏，也避免 framesync 在窗口边界上多配一帧。
3. 便签窗口用 `ceil(startSec*fps - 1e-9)` 对齐帧网格；`startSec` 不是帧整数倍时（如 0.43 s）已实测仍逐字节一致，但依赖 `fps` 是正整数（`buildPackagingOverlayFilters` 本来就有这条校验）。
4. 极短 cue（窗口 < 1 帧）会 trim 成空流、整条不可见——与改造前 `enable` 空窗口的观感一致，不是回归。
5. `experiments/gpu-zero-copy/build-sample.mjs` 需要从生产链里剥掉新的 `trim`+`setpts` 两段才能从 t=0 烘焙便签序列，已加「结构不符就报错」的断言。`sample/manifest.json` 的这次重新生成只改了 `createdAt` 与工作树绝对路径，**全部 sha256 不变**，因此合并时还原为原文件，避免把一次性的工作树路径写进版本库。
6. 未做：便签动效预烘进生产（可再省几秒，但要改静态资源物化与缓存，属于新工单）、多路并发、真正的磁盘冷启动（无管理员权限清 standby list）。
