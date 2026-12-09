# 工单 04 · 导出基准（冻结记录）

> 本目录是**可追溯的冻结记录**，产物（MP4 / 中间文件）在 `outputs/verification/04-packaging-export-baseline/`（被 `.gitignore` 忽略）。
> 人读报告：`docs/verification/04-packaging-export-baseline.md`。
> 复跑脚本：`scripts/packaging-export-baseline.ts`。

## 目录内容

| 文件 | 说明 |
|---|---|
| `contract.json` | 冻结契约：输出规格（1080×1920 / 25 fps / 30.000 s / 750 帧）、4 条真实 4K 原片的路径 + 大小 + mtime + sha256 + ffprobe 规格、4 段取用区间与变速、确定性 LUT 的 sha256、16 条字幕、包装配置（overlay-poster + 3 条便签 + 三槽用户字体）、编码与混音口径 |
| `results-baseline.json` | 实测结果：冷/热完整落盘耗时、编码器、静态截图耗时、帧数、sha256、整合响度 |
| `baseline-warm.cube` | 本次使用的确定性 3D LUT（17³，内容寻址，可逐字节复现） |

## 复跑命令

```powershell
cd I:\实拍混剪工作台-PUIKIN\.worktrees\t04

# 真正的冷启动：先清隔离数据根（包装静态资源缓存 + 浏览器上下文）与旧产物
Remove-Item -Recurse -Force "$env:TEMP\pui-kin-t04-baseline" -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force "outputs\verification\04-packaging-export-baseline\runs" -ErrorAction SilentlyContinue

# 冻结 + 真实渲染（约 20～25 分钟：4 段 4K HEVC 解码 + 粗剪 + 三次 30 s 1080×1920 落盘）
node scripts/packaging-export-baseline.ts

# 只冻结编排与指纹、不渲染（约 1 分钟）
node scripts/packaging-export-baseline.ts --no-render

# 复跑标签（工单 06/07 对照用）
node scripts/packaging-export-baseline.ts --label after

# 换原片根 / 换模板
$env:PACKAGING_EXPORT_BASELINE_MEDIA_ROOT = 'D:\other-media'
node scripts/packaging-export-baseline.ts --templates overlay-poster,overlay-journal
```

## 实测摘要（label=baseline，2026-12-08）

| 观测 | 值 |
|---|---|
| 输出 | 1080×1920 / 25 fps / 30.000 s / 750 帧 / h264 / yuv420p / AAC 48 kHz 双声道 |
| 改造前旧版单条（`renderVideoPackaging`，冷） | **61.777 s** |
| 现行单遍（冷，静态资源缓存已清空） | **53.443 s**（其中静态截图 2.470 s，编码 57.397 s） |
| 现行单遍（热，缓存命中） | **61.558 s**（静态截图 0.031 s，编码 68.326 s） |
| 三者成片 sha256 | 完全一致 `9ce7f512a129669511ca60f4fb9e6812a7a8bfa2b8b95c34db20366becde29fd` |
| 整合响度 | **-20.6 LUFS**（目标 -16 ±2，**未达标**；原声仅 -40.5 LUFS，`AUTO_GAIN_LIMIT_DB=20` 封顶后仍差 4.6 LU） |
| 粗剪（4 段 4K → 1080×1920） | 15.545 s（视频）+ 0.285 s（原声 atempo） |

### 诚实说明（不要当成已验证）

- **未走 DB 层入口**：`renderBatchOutputVersion` 需要完整的公式批（TTS/ASR/素材分析/选片/排时）DB 夹具，本机无法在预算内构造。基准测的是它内部组合的同一批 media-core 构件
  （`materializePackagingStaticAssets` + `buildPackagingOverlayFilters` + `runExportVideo` + `measureIntegratedLoudness`），**规格与生产包装段逐帧一致**（三者 sha256 相同即可证明），但「从 HTTP/UI 点正式导出」这条链路未在本基准中跑。
- **响度未进容差**：这是真实结论，不是笔误。源 4K 原声只有 -40.5 LUFS，`lib/media-core/audio-contract.ts` 的 `AUTO_GAIN_LIMIT_DB = 20` 把增益封顶在 +20 dB，最终 -20.6 LUFS。工单 06 若要用这条基准核 EBU R128，需要先决定是放宽自动增益上限还是换更高电平的源。
- **只有 overlay-poster 一套模板**：工单 06 只要一套；工单 07 的四套用 `--templates` 复跑。
- **`legacy-single` 的口径**：`renderVideoPackaging`（`lib/media-core/packaging-render.ts:86`），即改造前生产里唯一在跑的「单条包装工具」。`package-video.mjs`（HyperFrames 全片透明层）不支持 LUT/变速/字幕/混音，规格不可比，**本基准未使用**；删除后也无法再现。
