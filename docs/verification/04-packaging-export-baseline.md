# 04 · 包装导出基准（废弃包装残余清理前冻结）

> 工单：`.scratch/workbench-phase2-recognition-lean-gpu/issues/04-remove-legacy-packaging-and-dead-code.md`
> 规格：`.scratch/workbench-phase2-recognition-lean-gpu/spec.md` §3「废弃包装残余清理」
> 冻结记录（跟踪）：`.scratch/workbench-phase2-recognition-lean-gpu/baseline/`
> 产物（不跟踪）：`outputs/verification/04-packaging-export-baseline/`
> 复跑脚本：`scripts/packaging-export-baseline.ts`

## 1. 为什么冻结

工单 06 要求复用「清理前保存的真实 1080×1920、25 fps、约 30 秒基准」做 GPU 零拷贝逐帧对照；
工单 07 要求「改造前旧版引用 04 冻结的同规格单条基准作参照，不重跑 50 条旧版」。
HyperFrames 依赖删除后 `package-video.mjs` 无法再现，所以必须在删除前落地。

## 2. 冻结内容

| 维度 | 值 |
|---|---|
| 输出规格 | 1080×1920 / 25 fps / 30.000 s（片头 0.800 s + 正文 29.200 s）/ 750 帧 |
| 编码 | h264 / yuv420p / AAC 48 kHz 双声道；编码器策略 NVENC→QSV→AMF→libx264 回退 |
| 原片 | 4 条真实 4K HEVC（`I:\LiveMixcutData\storage\live-mixcut\media`，只读），逐条记录 path/size/mtime/sha256/ffprobe |
| 取段与变速 | 4 段：1.00×（7.5 s）/ 1.25×（4.5 s）/ 0.80×（7.0 s）/ 1.00×（9.35 s） |
| LUT | 确定性 17³ `.cube`（真实 `lut3d` 生效，sha256 记录在 `contract.json`） |
| 字幕 | 16 条（`materializeSubtitleOverlays` 生产同款 PNG overlay + `enable='gte(t,..)*lt(t,..)'`） |
| 包装 | `overlay-poster`，封面淡出 0.18 s、便签弹入/退场 0.3 s、3 条便签、三槽用户字体 |
| 混音 | 原片原声多段 `atempo` → 固定 `volume` 增益 + `afade` 首尾；渲染期不做 `loudnorm`；EBU R128 目标 -16 ±2 LUFS |
| 隔离数据根 | `%TEMP%\pui-kin-t04-baseline\data-root`（真实原片只读，缓存/字体/产物全部隔离） |

## 3. 实测（label=baseline，2026-12-08）

| 观测 | 秒 |
|---|---|
| 粗剪：4 段 4K 解码 + 缩放 + LUT + 变速 → 1080×1920 | 15.545 |
| 粗剪：原声 `atempo` + `concat` | 0.285 |
| 正文合成：片头静帧 + 16 条字幕 + 增益/淡入淡出 | 3.927 |
| 改造前旧版单条（`renderVideoPackaging`，冷） | **61.777** |
| 现行单遍（冷，清空静态资源缓存） | **53.443**（静态截图 2.470 / 编码 57.397） |
| 现行单遍（热，缓存命中） | **61.558**（静态截图 0.031 / 编码 68.326） |

**三条产物的 sha256 完全一致**：`9ce7f512a129669511ca60f4fb9e6812a7a8bfa2b8b95c34db20366becde29fd`
→ 旧版单条工具与现行单遍包装在**同一输入上逐字节等价**，06/07 可以直接拿它做帧级对照基线。

整合响度 **-20.6 LUFS**（目标 -16 ±2，**未达标**）。原因：源 4K 原声仅 -40.5 LUFS，
`AUTO_GAIN_LIMIT_DB = 20` 封顶后仍差 4.6 LU。这是真实结论，未做任何修饰。

## 4. 复跑

```powershell
cd I:\实拍混剪工作台-PUIKIN\.worktrees\t04
Remove-Item -Recurse -Force "$env:TEMP\pui-kin-t04-baseline" -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force "outputs\verification\04-packaging-export-baseline\runs" -ErrorAction SilentlyContinue
node scripts/packaging-export-baseline.ts                       # 冻结 + 真实渲染（约 20～25 分钟）
node scripts/packaging-export-baseline.ts --no-render           # 只冻结编排与指纹
node scripts/packaging-export-baseline.ts --label after         # 06/07 对照复跑
```

## 5. 口径与缺口（不要当成已验证）

1. **未走 DB 层入口**：`renderBatchOutputVersion` 需要完整公式批（TTS/ASR/素材分析/选片/排时）DB 夹具。
   本基准测的是它内部组合的同一批 media-core 构件（`materializePackagingStaticAssets` +
   `buildPackagingOverlayFilters` + `runExportVideo` + `measureIntegratedLoudness`），
   包装段逐字节等价（三条 sha256 相同），但「从 HTTP/UI 点正式导出」这条链路不在本次基准里。
2. **只有 overlay-poster 一套模板**（06 只需一套）；四套模板的真实渲染由
   `scripts/packaging-render.test.ts` 覆盖。
3. **`legacy-single` 不是 `package-video.mjs`**。HyperFrames 全片透明层不支持 LUT/变速/字幕/混音，
   规格不可比，删除后也无法再现；本基准采用的旧版口径是改造前生产里唯一在跑的
   `renderVideoPackaging`（`lib/media-core/packaging-render.ts:86`），同规格、可逐帧对照。
4. 响度未进容差（见 §3），06 若要核 EBU R128 需先定「放宽自动增益上限」还是「换更高电平的源」。
