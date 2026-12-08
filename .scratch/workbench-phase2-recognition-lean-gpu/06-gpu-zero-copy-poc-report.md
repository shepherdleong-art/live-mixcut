# 工单 06 · GPU 零拷贝合成器 PoC 验证报告

- 工单：`.scratch/workbench-phase2-recognition-lean-gpu/issues/06-gpu-zero-copy-compositor-poc.md`
- 规格：`.scratch/workbench-phase2-recognition-lean-gpu/spec.md` §4
- 分支：`t06/gpu-zero-copy-poc`（基于 `integration/phase2-recognition-lean-gpu`）
- 实验台：`experiments/gpu-zero-copy/`（**不改任何生产代码**，工单 07 未实施）
- 机器：Windows / i7-12700KF（20 逻辑核）/ 63.8 GiB / RTX 3060 12 GB（驱动 610.47）/ FFmpeg = `ffmpeg-static` 6.1.1（**生产实际使用的那条**，非系统 2025-01 full build）
- 测量时间：2026-12-08

## 0. 结论先行

| 问题 | 结论 |
| --- | --- |
| 硬件零拷贝能跑通吗？ | **能，但不是全链路**。NVDEC→`scale_cuda`→`concat`→`overlay_cuda`(27 层)→`h264_nvenc` 全程主帧留在显存；**8 处显式回传**不可避免（6 段 4K 旋转 + 2 段 LUT），合计 1928 MiB 出入显存 |
| 单条 30 秒 1080×1920 成片 1～2 秒？ | **不达标，且差一个数量级**。冷 23.8 s / 热 27.5 s / 10 连均值 28.1 s；现行单遍冷 88.6 s / 热 85.8 s / 10 连均值 95.9 s。速度比 **3.1～3.7×** |
| 画质退步吗？ | 逐帧平均差 5.81/255、P95 11.03、最差 17.33，PSNR 30.72 dB、SSIM 0.9753；差异主要来自 `scale_cuda` 与 swscale 的 bicubic 实现差异（集中在 1440×2560 下采样段）。**建议接入前先解决这一项** |
| 建议接入吗？ | **暂缓接入（同意原型结论）**。理由三条：1～2 s 物理不可达；4K 素材的旋转回传把「零拷贝」这个卖点削掉一半；画质差异需要先收敛。详见 §10 |

> 与本机前置调研笔记（`I:\phase2-notes\t06-gpu-compositor-poc.md`）的关系：笔记的「1～2 s 不达标」结论被**证实**；但笔记「热路径 2.6～3.2 s」的乐观估计在本样本上**不成立**——本机所有 4K 原片都带 ±90° 旋转元数据（见 §4.2），而本 FFmpeg 构建没有 `transpose_cuda`，每段 4K 必须回传一次。

## 1. 交付物与一条命令复跑

```
experiments/gpu-zero-copy/
├── build-sample.mjs   # 一条命令造样本（真实 4K 取段/变速/LUT/16 字幕/0.18s 封面淡出/0.3s 便签/EBU R128）
├── render.mjs         # 单条渲染 + 生产编码器选择器 + 产物校验 + 用时
├── bench.mjs          # 冷/热/10 连 + 显存/GPU/CPU 采样
├── trace.mjs          # -v verbose 帧驻留取证
├── compare.mjs        # 逐帧差异/最差帧/并排图/音频/响度/原片只读复核
├── attribute.mjs      # 代价归因变体
├── lib/{util,graph}.mjs
└── sample/manifest.json   # 冻结输入清单（入库；assets 由命令重建，不入库）
```

```powershell
node experiments/gpu-zero-copy/build-sample.mjs                    # ~50 s
node experiments/gpu-zero-copy/bench.mjs --pipeline gpu     --runs 1  --label cold
node experiments/gpu-zero-copy/bench.mjs --pipeline gpu     --runs 3  --label warm
node experiments/gpu-zero-copy/bench.mjs --pipeline gpu     --runs 10 --label ten
node experiments/gpu-zero-copy/trace.mjs
node experiments/gpu-zero-copy/compare.mjs --current <current.mp4> --gpu <gpu.mp4> --label final
```

证据目录（`outputs/` 已被仓库 `.gitignore` 排除，属本机证据）：
`outputs/verification/06-gpu-zero-copy/{renders,bench,quality,trace,attribute}/`

## 2. 样本：30.00 s / 750 帧 / 1080×1920 / 25 fps

**工单 04 的冻结基准（1080×1920、30 s、多 4K 段、变速、LUT）在本次开工时不存在**（04 当时仍 `ready-for-agent`，`outputs/verification/` 下没有产物），因此本样本按工单口径**自建**。开工后 04 落地并随 `integration/phase2-recognition-lean-gpu` 合入，其 `baseline/contract.json` 的输出口径与本样本完全一致（1080×1920 / 25 fps / 0.8 s 片头 / 29.2 s 正文 / 750 帧），但只用了 **4 段原片 + 3 个便签 cue**；本样本更重（**10 段、6 段 4K、9 个 cue**），用于压 4K 解码与多路叠加。两者都以 `manifest.json` 驱动，换样本只需换清单。

- 真实来源**取自工单 04 的冻结编排** `outputVersion 6460b2fe-6048-4e4a-bd31-5af8b444463b` 的 4 段原片（`h-40`/`h-180`/`h-181`/`h-124`，H 盘 `XM1A_高清\后期`，1080×1920 与 1440×2560，无旋转），外加 `G:\2026\20260207-PS289-强尼\素材` 的 6 段 **4K HEVC 3840×2160 59.97 fps**（该目录 128 条真实实拍，是笔记实测用的同一批）。
- 包装/字幕/封面语义**取自同一份冻结编排**：模板 `overlay-minimal`、`varsOverrides`、9 个便签 cue 文案（重排到 30 s 时间轴），字幕 16 句由编排原有 12 句拆句得到（不改字）。
- 骨架：片头 0.80 s（20 帧）+ 正文 29.20 s（730 帧）= **750 帧**；10 段取段（`timelineSec` 和为 29.20）。
- **两处变速**：`g-9914` 1.25×（源 4.0 s → 3.2 s 时间轴）、`g-9915` 0.75×（3.15 s → 4.2 s）。
- **LUT**：自建 33³ 轻度暖调 `.cube`（最大通道偏移 ≈16/255），用在 `g-9913`、`g-9917` 两段。
- **封面**：`overlay-minimal` 的透明全画幅层 + 生产 0.18 s 淡出（`geq` alpha `1-p²` 与 `y=-18p²` 位移），烘焙成 4 帧（t=0.64/0.68/0.72/0.76）。
- **便签**：9 个 cue，每个 0.3 s 入场 `back.out(1.5)` + 0.3 s 出场 `back.in(1.2)`，0.3 s 窗口逐帧预烘共 **342 帧**。
- **音频**：10 段原声 `atrim→atempo(变速段)→adelay→amix(normalize=0)`，**先测 EBU R128 再加固定增益**（不动态归一）；测得混音 **-37.9 LUFS**，增益被 **+20 dB 上限截断**，成片 **-18.4 LUFS**（距 -16 目标 2.4 LU，**超出 ±2 容差 0.4 LU**，如实记录）。
- 指纹：`sample/manifest.json` 含 10 段原片/ LUT / 封面 / 字幕 PNG / 包装 PNG / 烘焙序列的 `sha256` 与字节数；渲染后 10/10 原片 `sha256 + mtime + size` 不变（只读契约成立）。

## 3. 两条管线

| | 现行单遍（current） | GPU 原型（gpu） |
| --- | --- | --- |
| 解码 | CPU（默认，自动旋转） | NVDEC（`-hwaccel_output_format cuda`），旋转段 `-noautorotate` |
| 缩放/裁切 | `scale`+`pad`+`crop`（CPU） | `scale_cuda`（GPU） |
| LUT | 每段 `lut3d`（CPU trilinear） | `hwdownload→lut3d→setparams→format=yuv420p→hwupload_cuda` |
| 字幕 | 每 cue 单帧 PNG + `overlay` + `enable` | 每 cue `-loop 1 -t` PNG + `setpts` 推窗 + `overlay_cuda` |
| 封面 0.18 s 淡出 | 生产 `geq` 逐帧算 alpha（**整条 30 s 都在算**） | 4 帧预烘 RGBA + `overlay_cuda` |
| 便签 0.3 s | 生产 `pad+zoompan+geq`（CPU） | 342 帧预烘 + `overlay_cuda` |
| 编码 | 生产 `runExportVideo`（nvenc p5 → qsv → amf → libx264） | **同一个** `runExportVideo` |
| 音频 | 同一份滤镜链 | 同左（逐字节一致，见 §6.4） |

包装 PNG、字幕 PNG、LUT、封面静帧、音频链、编码器选择器、产物校验口径全部复用生产实现或共用同一份代码。

## 4. 帧驻留取证（`trace/trace.json`）

### 4.1 逐阶段格式/设备

| 阶段 | 期望 | 实测证据 |
| --- | --- | --- |
| 解码输入（10 段） | `pixfmt:cuda` | `distinctPixFmts=["cuda","yuvj420p","rgba"]`；10 条裁剪输入均为 cuda，`yuvj420p` 只出现在封面 JPEG、`rgba` 只出现在透明贴图 |
| 缩放/构图 | `scale_cuda` | `scale_cuda×17`（10 段 + 每段回传后归一化 + concat 后归一化） |
| 旋转 | 无 `transpose_cuda` → 必须回传 | `hwdownload×8` 中的 6 处 |
| LUT | 无 GPU `lut3d` → 必须回传 | `hwdownload×8` 中的 2 处 |
| 叠加 | `overlay_cuda` | `overlay_cuda×27`（16 字幕 + 9 便签序列 + 静态封面 + 淡出序列） |
| 透明贴图上传 | `hwupload_cuda` | `hwupload_cuda×36` |
| 编码输入 | nvenc 直接吃 cuda 帧 | `encoder=h264_nvenc`；GPU 链**不能**给 `-pix_fmt`、也不能给 `-r 25`（见 §11） |
| 音频 | CPU 链 | `atrim/atempo/adelay/amix/volume` → AAC 48 kHz |

**判据说明**：FFmpeg 不会隐式 `hwdownload`/`hwupload`（本构建实测：需要时直接报 `Impossible to convert between the formats supported by …`）。因此「滤镜图里 `hwdownload` 计数 = 0」等价于「主视频帧没有回传」。GPU 链是 8，现行链是 0（现行链没有硬件帧可言）。

### 4.2 为什么 8 处回传躲不掉

1. **旋转（6 处，最大单项）**：本机 **128/128 条 G 盘 4K 实拍都是 3840×2160 + rot=-90**；H 盘「实拍」目录 180 条 4K 为 yuv422p10le（NVDEC 直接不支持 4:2:2 10-bit）且 rot=±90。本构建**没有 `transpose_cuda`**（`-filters` 全文核对），4K 段想得到正确的 9:16 竖屏画面就必须 `hwdownload→transpose→hwupload_cuda`。为降代价，回传发生在 `scale_cuda` 缩到 1920×1080 **之后**，单帧 3.1 MB 而不是 12.4 MB。
2. **LUT（2 处）**：本构建没有任何 GPU 3D LUT 滤镜。而且 `lut3d` 的输出会被协商成 **`rgb0`**，必须显式 `format=yuv420p` 才能 `hwupload`——这一步是 CPU swscale。

回传总量 **1928 MiB**（按 yuv420p 帧大小计）：

| 段 | 位置 | 帧数 | 回传量 |
| --- | --- | --- | --- |
| g-9913 | rotation | 100 | 296.6 MiB |
| g-9913 | lut3d | 100 | 296.6 MiB |
| g-9914 | rotation | 80 | 237.3 MiB |
| g-9915 | rotation | 105 | 311.5 MiB |
| g-9916 | rotation | 75 | 222.5 MiB |
| g-9917 | rotation | 70 | 207.6 MiB |
| g-9917 | lut3d | 70 | 207.6 MiB |
| g-9918 | rotation | 50 | 148.3 MiB |
| **合计** | | **650 帧** | **1928 MiB** |

**严格零拷贝仍然成立的部分**：4 段无旋转的 1080p/1440p 片段（h-40/h-180/h-181/h-124）从 NVDEC 到 nvenc 全程只有 `scale_cuda` 与 `overlay_cuda`，没有任何回传；`concat`→归一化→27 层叠加→编码这一段也全程在显存里。

### 4.3 透明贴图上传（单列，不计入主帧）

| 层 | 数量 | 上传次数 | 字节 |
| --- | --- | --- | --- |
| 字幕 PNG（静态，每次导出 1 次） | 16 | 16 | 195 091 B（0.2 MiB） |
| 包装便签（0.3 s 动效预烘序列） | 9 段 | **342**（=9×38 帧） | 2 796 914 B（2.7 MiB） |
| 封面淡出帧（全画幅 RGBA） | 4 | 4 | 187 868 B（0.2 MiB） |
| 封面静态层（全画幅 RGBA） | 1 | 1 | 72 073 B（0.1 MiB） |
| 片头静帧（JPEG → hwupload） | 1 | 1 | ≈0（已在显存按 4:2:0 上载） |
| **合计** | | **364 次** | **≈3.2 MiB** |

上传量相对主帧（1928 MiB 回传 + ≈4.4 GB 解码面）可忽略，**瓶颈不在贴图**。

### 4.4 音频（与视频解耦，单列）

`[i:a] atrim → asetpts → aformat=stereo → aresample=48000 → [atempo] → adelay → apad → atrim` → `amix(normalize=0)` → `volume=<固定增益>` → `adelay=38400S:all=1`（0.8 s 片头静音）→ `asetpts=N/SR/TB → apad → atrim=30.0` → AAC 48 kHz 立体声。两路成片音频**解码后逐样本比较 max delta = 0**。

## 5. 计时（工单三档，真实测量）

口径：提交导出 → 产物通过生产同款校验（宽高/25 fps/时长≤0.12 s/有音轨/h264+yuv420p/aac 48k/mp4/帧数）为止，含字幕包装、混音与封装。
冷/热：cold = 新进程第一条（含 nvenc 三档探活、滤镜初始化、原片首次读取）；warm = 同进程后续；ten = 同进程连续 10 条。
⚠️ **冷启动未清空 OS 文件缓存**（本机没有管理员工具可清 standby list），因此「冷」只代表进程与编码器缓存冷，不代表磁盘冷——已在 `bench/*.json` 的 `cacheConditions` 里写明。

| 档 | 现行单遍 | GPU 原型 | 倍数 |
| --- | ---: | ---: | ---: |
| 冷启动单条 | **88 599 ms** | **23 750 ms** | 3.73× |
| 预热后单条（3 次） | 88 608 / 84 757 / 84 049（均值 **85 805**） | 27 360 / 28 496 / 26 645（均值 **27 500**） | 3.12× |
| 连续 10 条 | 93 754 / 93 837 / 88 450 / 97 776 / 94 264 / 98 103 / 98 121 / 96 561 / 100 556 / 97 176 | 29 071 / 34 215 / 25 427 / 29 291 / 28 258 / 31 639 / 23 796 / 27 189 / 24 742 / 27 220 | — |
| 10 连总计 / 均值 | 958 598 ms / **95 860 ms** | 280 848 ms / **28 085 ms** | 3.41× |
| 吞吐（成片秒/墙钟秒） | 0.31× | 1.07× | — |

**1～2 秒判定（冷、热分开）**：

- 现行单遍：冷 88.6 s、热 85.8 s —— **均不达标**（超 2 s 上限 43～44 倍）。
- GPU 原型：冷 23.8 s、热 27.5 s —— **均不达标**（超 2 s 上限 12～14 倍）。
- 即使把工单判据放宽到「热路径 ≤3 s」，两条路都不满足；GPU 原型实测的可达值是 **20～34 s/条**（30 s 成片）。

**资源占用**（`bench/*.json`）：

| | 显存峰值 | GPU 利用率均值 | 系统 CPU 均值 |
| --- | ---: | ---: | ---: |
| 现行单遍 | 816 MiB（10 连 1599 MiB） | 6.4%（10 连 7.0%） | 72.4%（10 连 76.7%） |
| GPU 原型 | **11 996 MiB**（10 连 12 023 MiB） | 9.7%（10 连 15.9%） | 21.3%（10 连 35.7%） |

> GPU 原型把整卡显存吃满（12 288 MiB 中的 12 023 MiB），GPU 利用率却只有 10～16%——说明时间花在**等待**（回传同步、CPU transpose、文件读取）而不是算力。这也是「再加一路输入就 OOM」的直接原因（实测 37 路输入 OK、38 路边界、更多即 `cuCtxCreate → CUDA_ERROR_OUT_OF_MEMORY`）。

**代价归因**（`attribute/attribute.json`，单次变体，只给量级）：

| 变体 | 用时 | 相对 | 说明 |
| --- | ---: | --- | --- |
| current（完整） | 88 599 ms | — | 基线 |
| current 去掉包装叠加 | **25 340 ms** | **−71%** | 现行链 71% 的时间花在生产的 `geq/zoompan` 包装滤波上（封面 `geq` 对整条 30 s 逐帧算） |
| gpu（完整） | 23 750 ms | — | 基线 |
| gpu 跳过旋转回传 | 20 131 ms | −15% | 6 段旋转回传约 3.6 s |
| gpu 跳过 LUT 回传 | 20 830 ms | −12% | 2 段 LUT 约 2.9 s |
| gpu 去掉全画幅封面层 | 21 288 ms | −10% | 封面层/淡出上传约 2.5 s |

**这条归因比速度比更重要**：现行单遍 88.6 s 里有 63 s 是生产包装滤波（`geq`/`zoompan`）——**把 0.18 s 淡出改成预烘 4 帧，现行的 CPU 链也能从 88.6 s 降到 ~25 s**。也就是说 GPU 原型 3.1～3.7× 的加速里，**大部分来自「预烘动效」这个与 GPU 无关的架构改动**，纯零拷贝本身的增益远小于 3×。

## 6. 质量对照（`quality/final.json`，14 组成对图）

对照对：`renders/current-final/video.mp4` vs `renders/gpu-final/video.mp4`（两条都用修好片头静音后的音频链）。

### 6.1 逐帧对齐与差异（750 帧逐帧比）

| 指标 | 值 |
| --- | --- |
| 对齐 | 两路均 750 帧，逐帧一一对应（`currentFrames=750, gpuFrames=750, comparedFrames=750`） |
| 平均绝对差 | **5.813 / 255** |
| 中位数 | 2.774 |
| P95 | 11.034 |
| 最差帧 | 17.325 |
| 最差帧位置 | #362、#625、#626、#624、#623 |
| PSNR | 平均 **30.72 dB**，最低 21.56 dB |
| SSIM | **0.9753** |

最差帧集中在 **1440×2560 → 1080×1920 的下采样段**（h-181/h-124 所在区间）：`scale_cuda` 的 bicubic 与 swscale 的 bicubic 是不同实现，这是差异主因，不是编码器（两条都用 nvenc p5 cq20）。LUT 段与旋转 4K 段的平均差反而更小（1.4～1.5），说明 `hwdownload→lut3d` 与 `transpose` 的像素结果与 CPU 路径一致。

### 6.2 并排图（左现行 · 右原型 · 右右差异×4）

`outputs/verification/06-gpu-zero-copy/quality/final/` 下 14 组（`-side.png` + `-diff.png`）：

| 组 | 帧 | 平均差 | 覆盖验收点 |
| --- | ---: | ---: | --- |
| cover-early / cover-fade-before / cover-fade-p1 / cover-fade-p3 / cover-after | 3 / 15 / 16 / 18 / 23 | 0.97～1.18 | **封面 0.18 s 淡出**（起始/前/两帧淡出中/结束） |
| cue-in / cue-hold / cue-out / cue-after | 49 / 60 / 79 / 88 | 1.65～1.87 | **便签 0.3 s 入场与出场**（中段/保持/出场中段/之后） |
| subtitle-in / subtitle-hold / subtitle-after | 32 / 45 / 73 | 1.53～1.85 | **字幕出现/保持/消失** |
| lut-before / lut-inside | 112 / 124 | 1.45 / 1.51 | **LUT 切换前后**（同一镜头有/无 LUT） |

### 6.3 帧数、时长、色彩

| 项 | 现行 | GPU | 判定 |
| --- | --- | --- | --- |
| 帧数 | 750 | 750 | 一致 |
| 时长 | 30.000 s | 30.000 s | 一致 |
| 分辨率/帧率 | 1080×1920 / 25 | 1080×1920 / 25 | 一致 |
| 视频编码/像素格式 | h264 / yuv420p | h264 / yuv420p | 一致 |
| 容器色彩标注 | 无 | `color_space=bt470bg`, `range=tv` | **不一致（元数据级）**：nvenc 自己填了 bt470bg；两条都没显式声明 bt709，接入前要补 `-colorspace/-color_primaries/-color_trc/-color_range` |
| 平均色（逐帧 rgb 均值） | — | — | 已在逐帧差异里覆盖；没有整帧偏色（差异为高频/局部，不是整体平移） |

### 6.4 音频、响度、A/V 同步

| 项 | 值 | 判定 |
| --- | --- | --- |
| 音频逐样本差 | max 0 / RMS 0（29 248 ms 解码长度完全一致） | 两路完全同位，音画同步关系与现行一致 |
| 音轨时长 | 30.016 s（含 AAC priming 16 ms） | 与视频差 **0.016 s < 1 帧(40 ms)** ✓ |
| 片头静音 | 0→0.8 s 静音（`adelay=38400S`） | ✓ |
| 响度（EBU R128） | 两路均 **-18.4 LUFS**，true peak -1.3 dBFS，LRA 14.8 | 目标 -16 ±2 LU → **差 2.4 LU，超容差 0.4**（+20 dB 增益上限截断所致，如实在此记录） |

> 修音频时发现一个真问题：`adelay=800|800,apad,atrim=duration=30,asetpts=PTS-STARTPTS` 这种「生产非公式路径」的顺序会把 0.8 s 片头静音当 NOPTS 丢掉，音轨只剩 29.2 s、与画面差 0.8 s。我按 `batch-renderer.ts:1377-1382` 的**公式路径顺序**（`adelay=<samples>S:all=1,asetpts=N/SR/TB,apad,atrim`）才拿到 30.000 s。**生产无口播/原声路径可能存在同样的 0.8 s 音画偏移**，建议 07 或修复工单一并核对（本次只做原型，未改生产代码）。

### 6.5 原片只读契约

10/10 原片在全部渲染之后 `sha256`、`mtime`、`size` 全部不变（`sourceReadOnly.allOk = true`）。原片目录全程只读，中间产物只写 `sample/assets` 与 `outputs/`。

## 7. 未达到 / 未测（如实标注）

**未达到**

- 1～2 s/条（30 s 成片）：冷、热两档均不达标（见 §5）。
- 「主视频帧从解码到编码全程留显存」：**只在 4 段无旋转片段成立**；6 段 4K 旋转 + 2 段 LUT 共 8 处回传。
- 画质「与现行等价」：PSNR 30.7 dB / SSIM 0.975，最差帧 17.3/255，主要来自 scaler 实现差异，尚未收敛。
- 响度目标：-18.4 LUFS，超 ±2 LU 容差 0.4 LU。

**未测（本轮范围外）**

- 真正的磁盘冷启动（无法清空 OS 文件缓存）。
- 多路并发（生产 export 泳道默认 2；本机 38 路输入已到显存边界，2 路并发大概率 OOM，未系统性测）。
- nvenc 编码档位矩阵（p1/p3/p5/p7）与画质取舍——本轮统一用生产的 p5。
- 便签动效预烘的**每次导出**成本（本轮算在样本准备，且未实现在生产侧缓存）。
- 移动盘（G:/H:）掉线、nvenc 会话上限、GPU 驱动崩溃恢复。
- 工单 07（接入正式导出）——按工单要求**未实施**。

## 8. 失败尝试与新坑（省后来人两天）

1. **`-pix_fmt yuv420p` 不能给 GPU 链**：会在 `null` 后面插 `auto_scale`，报 `Impossible to convert between the formats supported by 'Parsed_null_131' and 'auto_scale_8'`。sw_format 由 `scale_cuda=…:format=yuv420p` 决定，ffprobe 读出来仍是 yuv420p。
2. **`-r 25` 也不该给 GPU 链**：cuda 帧上多插一层 fps 同步，实测 +9 s（24 s → 15 s 量级的差）。
3. **`concat` 之后 nvenc 会拒帧**：`Error registering an input resource: resource register failed (23)`。原因是 concat 输出沿用了某个输入的 `hw_frames_ctx`。解法：concat 之后加一个 `scale_cuda=w=1080:h=1920:format=yuv420p:passthrough=0` 归一化；**每次回传/重新上传之后也要加一次**，否则下游 `scale_cuda` 报 `cuTexObjectCreate → CUDA_ERROR_INVALID_VALUE`。
4. **`lut3d` 的输出格式是 `rgb0`**：`hwupload_cuda` 不收，`scale_cuda` 也不做 rgb→yuv 转换，必须 `format=yuv420p` 再上传（等于 LUT 段多一次 CPU 色彩转换）。
5. **`hwupload_cuda` 要显式绑设备 0**：`hwupload_cuda=0`。不绑时几十个实例 + 多路 NVDEC 会把 CUDA 上下文耗到 `cuCtxCreate → CUDA_ERROR_OUT_OF_MEMORY`；绑完之后显存回落到 500 MiB 基线、只在 4K 解码面处冲高。
6. **38 路输入是 12 GB 卡的边界**：10 路 4K NVDEC + 27 层 overlay + 多路 PNG 序列，实测 37 路 OK、38 路开始 OOM；4 帧封面淡出合成 1 条 image2 序列就是为了把输入数压下来。
7. **`overlay_cuda` 没有 `enable`**：时间窗靠 `setpts=PTS+<start>/TB` + `eof_action=pass:repeatlast=0`，实测窗口精确（[3 s,5 s) 的探针：t=2.96 蓝、3.48 红、5.96 蓝）。
8. **H 盘「实拍」4K 是 `yuv422p10le`**：NVDEC 不支持 4:2:2 10-bit H.264，`-hwaccel cuda` 会静默退回软解，然后 CUDA 链在 `auto_scale` 处炸。选 4K 素材时先 `ffprobe` 看 `pix_fmt`。
9. **h264_nvenc 会给 yuv420p 自动标 `bt470bg`**：与现行链（无标注）不一致，接入前要显式声明 bt709。

## 9. 适用硬件与回退路径

- **适用**：有 NVENC 的 NVIDIA 卡（本轮 RTX 3060 12 GB / 驱动 610.47）；FFmpeg 需要 `scale_cuda` + `overlay_cuda` + `hwupload_cuda` + `hwdownload`（生产 `ffmpeg-static` 6.1.1 全都有，这是本轮的一个重要好消息：**不需要换系统 FFmpeg**）。
- **显存要求**：本样本峰值 12.0 GB。12 GB 卡是「刚好够」，要留余量必须把 4K 段数降到 4～6 段或改走镜头缓存（GPU 友好编码），否则 2 路并发必然 OOM。
- **回退路径**（逐级，任一级失败不得产出「半 GPU」成片）：`NVDEC+GPU 合成` → `CPU 解码 + GPU 合成`（只对 4K 段关硬解）→ `CPU 全链`（现行）。判定沿用 `lib/live-mixcut/preview-proxy/transcode.ts` 的故障分类与逐级回退形状。

## 10. 建议：暂缓接入（同意原型结论）

**不建议现在解锁工单 07。** 三条硬理由：

1. **速度**：1～2 s/条在这台机器上不是「再优化一点」的问题——30 s 成片光 nvenc p5 编码就是 ≈2.8 s（笔记实测），加上 10 路 4K 解码 ≈7.7 s、8 处回传 ≈6 s、27 层叠加与音频 ≈4 s，实测 23.8～34.2 s。而且 GPU 利用率只有 10～16%，说明瓶颈是「同步/回传」而不是算力，换更强的卡收益有限。
2. **零拷贝的卖点被素材现实削掉一半**：本机 4K 原片全部带 90° 旋转，本构建没有 `transpose_cuda`，6/6 的 4K 段必须回传；再加 2 段 LUT。真正零拷贝的只有无旋转的 1080p/1440p 段。
3. **画质还没收敛**：PSNR 30.7 dB、最差帧 17.3/255，差异来自 `scale_cuda` 与 swscale 的 scaler 实现不同。要让用户接受「换 scaler」，得先做一轮插值算法对齐（例如 GPU 侧显式 bicubic + CPU 侧同参数）与逐帧复核。

**但如果只做一件不依赖 GPU 的事，收益立竿见影**：把封面 0.18 s 淡出从「整条时间轴 `geq`」改成「4 帧预烘」，现行 CPU 链从 **88.6 s → 25.3 s（−71%）**。这条建议与是否上 GPU 无关，可以直接进工单 07 或独立修复。

**给 07（若用户同意接入）的输入**

| 问题 | 建议 |
| --- | --- |
| 判据 | 放弃 1～2 s；改为「热路径 ≤30 s/条」或先只上「预烘动效」优化（CPU 链 25 s） |
| 范围 | 档 A：只做「预烘 + GPU 叠加」，4K 段保持 CPU 解码（避免 8 路回传 + 显存打满）；把「缓存改 h264/hevc 以便 NVDEC」作为前置 |
| 前置修复 | ① 无口播/原声路径的 0.8 s 音画偏移（§6.4）；② 色彩标注显式 bt709；③ scaler 对齐 |
| 回退 | 逐级回退 + 失败整目录清理 + 不发布（照 `batch-renderer.ts:1501-1513`） |
| 验证 | 扩写 `scripts/live-mixcut-throughput.test.ts` 的断言族，而不是新造一套 |

## 11. 证据索引

| 证据 | 路径 |
| --- | --- |
| 冻结输入清单（含 sha256） | `experiments/gpu-zero-copy/sample/manifest.json` |
| 计时原始 JSON | `outputs/verification/06-gpu-zero-copy/bench/{current,gpu}-{cold,warm,ten}.json` |
| 帧驻留取证 | `outputs/verification/06-gpu-zero-copy/trace/trace.json` |
| 逐帧质量 JSON | `outputs/verification/06-gpu-zero-copy/quality/final.json` |
| 14 组并排图/差异图 | `outputs/verification/06-gpu-zero-copy/quality/final/` |
| 代价归因 | `outputs/verification/06-gpu-zero-copy/attribute/attribute.json` |
| 成片 | `outputs/verification/06-gpu-zero-copy/renders/{current-final,gpu-final}/video.mp4` |
| 原始命令与日志 | `I:\phase2-notes\06\`（bench.log / trace.log / compare-final.log 等） |

> 说明：`renders/current-final` 那次是我为修音频重跑的，落盘时机器上有别的任务（另一个 ffmpeg 网格抽帧）抢占，用时 637 s，**不作为计时证据**；计时一律用 §5 的专用 bench 链（当时机器空闲）。
