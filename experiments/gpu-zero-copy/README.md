# GPU 零拷贝合成器 PoC（工单 06）

独立实验台：**不改 `lib/`、`app/`、`components/` 的任何生产代码**，只读复用生产模块，
验证「4K 原片 → NVDEC → scale_cuda / 旋转 → LUT → overlay_cuda 叠字幕与包装 → nvenc」
这条硬件合成路径能不能跑通、画质如何、以及单条 30 秒 1080×1920 成片到底要多久。

- 工单：`.scratch/workbench-phase2-recognition-lean-gpu/issues/06-gpu-zero-copy-compositor-poc.md`
- 规格：`.scratch/workbench-phase2-recognition-lean-gpu/spec.md` §4
- 前置调研：`I:\phase2-notes\t06-gpu-compositor-poc.md`
- **工单 07（接入正式导出）不在本目录范围**：这里不注册任何生产入口，不碰导出默认实现。

## 一眼看懂

```
experiments/gpu-zero-copy/
├── build-sample.mjs      # 一条命令造 30s 样本（真实 4K 取段/变速/LUT/16 字幕/封面淡出/便签动效/EBU R128）
├── render.mjs            # 单条渲染：--pipeline current|gpu，跑生产编码器选择器 + 产物校验 + 计时
├── bench.mjs             # 冷/热/10 连计时 + 显存/GPU/CPU 采样，写 outputs/verification/06-gpu-zero-copy/bench/
├── trace.mjs             # -v verbose 取证：逐阶段像素格式、透明贴图上传、主帧回传清单
├── compare.mjs           # 逐帧对齐算差异 + 最差帧 + 封面/便签/字幕/LUT 并排图 + 音频/响度/只读复核
├── lib/util.mjs          # ffmpeg/ffprobe 解析、进程执行、探测、指纹
├── lib/graph.mjs         # 两条管线的滤镜图（现行 = 生产语义复刻；GPU = 零拷贝链）
├── sample/manifest.json  # 冻结输入清单（原片路径 + sha256 + 取段 + 时间轴 + 字幕/便签几何 + 响度增益）
└── sample/assets/        # 生成物（不入库）：LUT / 封面 / 包装层 / 字幕 PNG / 预烘动效帧
```

## 用法

```powershell
# 0) 需要本机数据根与素材盘在线：I:\LiveMixcutData、H:\2026\十一月AI\XM1A_高清、G:\2026\20260207-PS289-强尼\素材
#    不需要 npm install（node_modules 是 junction）

# 1) 造样本（约 50-60 秒；包含生产 materializePackagingStaticAssets 的 chrome 截图）
node experiments/gpu-zero-copy/build-sample.mjs

# 2) 单条渲染（自己看时间）
node experiments/gpu-zero-copy/render.mjs --pipeline gpu     --out I:\phase2-notes\06\out\gpu.mp4
node experiments/gpu-zero-copy/render.mjs --pipeline current --out I:\phase2-notes\06\out\current.mp4

# 3) 冷/热/10 连（每条都会采样显存/GPU/CPU）
node experiments/gpu-zero-copy/bench.mjs --pipeline gpu     --runs 1  --label cold
node experiments/gpu-zero-copy/bench.mjs --pipeline gpu     --runs 3  --label warm
node experiments/gpu-zero-copy/bench.mjs --pipeline gpu     --runs 10 --label ten

# 4) 帧驻留取证（verbose 落盘 + 阶段表）
node experiments/gpu-zero-copy/trace.mjs

# 5) 质量对照（逐帧差异 + 并排图 + 音频/响度/原片只读复核）
node experiments/gpu-zero-copy/compare.mjs --current <current.mp4> --gpu <gpu.mp4> --label main
```

产物目录：`outputs/verification/06-gpu-zero-copy/{renders,bench,quality,trace}/`（仓库 `.gitignore` 已排除 `outputs/`）。

## 两条管线怎么才算「同源对照」

| | 现行单遍（current） | GPU 原型（gpu） |
| --- | --- | --- |
| 解码 | CPU（ffmpeg 默认，自动旋转） | NVDEC（`-hwaccel_output_format cuda`），旋转段 `-noautorotate` |
| 缩放/裁切 | `scale` + `pad` + `crop`（CPU） | `scale_cuda`（GPU），旋转/ LUT 段之后 `passthrough=0` 归一化 |
| LUT | 每段 `lut3d`（CPU，trilinear） | 每段 `hwdownload→lut3d→setparams→format→hwupload_cuda` |
| 字幕 | 每 cue 一帧 PNG + `overlay` + `enable` 时间窗 | 每 cue 一段 PNG（`-loop 1 -t`）+ `overlay_cuda` + `setpts` 推窗 |
| 封面 0.18s 淡出 | 生产 `geq` 逐帧算 alpha（整条时间轴都算） | 预先烘焙 4 帧 RGBA + `overlay_cuda` |
| 便签 0.3s 入/出场 | 生产 `pad+zoompan+geq`（CPU，逐 cue 全时段） | 同一表达式预烘成 PNG 序列 + `overlay_cuda` |
| 编码 | 生产 `runExportVideo`（h264_nvenc p5 → qsv → amf → libx264） | 同左（**完全同一个编码器选择器**） |
| 音频 | 同一份滤镜链（原声 atrim→变速→对齐→amix→固定增益→AAC 48k） | 同左 |

重合点：包装层 PNG、字幕 PNG、LUT、封面静帧、音频链、编码器选择器、产物校验口径全部复用生产实现或同一份代码。

## 已知取舍（报告里逐条量化）

1. **本机所有 4K 原片都带 ±90° 旋转元数据**，而本 FFmpeg 没有 `transpose_cuda`：
   4K 段必须 `hwdownload→transpose→hwupload_cuda`，「主视频帧全程留显存」在 4K 段不成立。
2. **没有 GPU 版 `lut3d`**：用了 LUT 的段落必然回传一次（并且 lut3d 输出会被协商成 `rgb0`，
   需要 `format=yuv420p` 再上传）。
3. **便签/封面动效预烘**：GPU 侧只做上传 + 叠加；生产侧是每帧 `geq/zoompan`。
   预烘开销算在样本准备（一次性、可缓存），不计入单条导出计时——报告里单列。
4. `-pix_fmt yuv420p` 不能给 GPU 链（会插 swscale 直接失败）；`-r 25` 也会多插一层 fps。
