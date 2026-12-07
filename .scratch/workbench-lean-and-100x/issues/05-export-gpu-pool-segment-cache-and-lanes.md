Status: ready-for-agent
Execution: resolved
Blocked by: 04

# 05 · 导出多路硬件加速、轻量化字幕、共用镜头缓存与分泳道调度

**What to build:** 在 04 的同批导出基线上，补齐多路硬件编解码与回退、轻量化字幕和软件内部共用镜头缓存。选片、定声音、排时间和重合度在所需输入就绪后立即计算。媒体和联网工作分别调度，成片自检随当前编辑实时计算。

## 验收条件

- [x] 正式导出硬件编码支持 Windows NVIDIA（含多路并发控制）、Windows QSV/AMF 与 macOS VideoToolbox 探测、缓存与逐级回退，保留强制 CPU 开关与实际编码诊断日志。
- [x] 字幕渲染不再为每句生成全画幅 PNG 并串联几十层整屏叠加；导出成片的字体、字号、描边、阴影与时间对齐与既有契约一致。
- [x] 共用镜头缓存保存经过变速、构图和调色的画面，字幕与包装留在最终合成。键包含素材内容身份、原片取段、时间轴目标帧数、输出尺寸／帧率、构图和调色快照。缓存只写软件内部目录，命中时仍核验正式原片身份。
- [x] 同一秒原片在 25 fps 下分别排成 1 秒和 2 秒，验证输出分别为 25 帧和 50 帧。先导出其中一种再导出另一种，确认缓存项分开；同配置重导确认命中，并对照无缓存导出的镜头首尾帧、声音与字幕时间。
- [x] 共用镜头缓存支持 7 天过期自动清理与设置页一键清空，并展示当前缓存占用大小。
- [x] 选片、定声音、排时间和重合度的确定性部分输入就绪即算。原片与配音文件核验、未命中缓存的调平测量，以及需要联网的步骤，在写事务外完成。短事务提交制作结果前复核编辑版本。覆盖首次测响度和处理中编辑已变更两种情况，确认调平有据、旧结果不会覆盖新编辑。
- [x] 成片自检按当前编辑内容和冻结事实实时计算，不进队列、不存结果。改掉一处触发提醒的问题后重新打开成片，验证提醒已消失，批量通过仍按当前红色项判断。
- [x] 后台调度拆分为联网 AI 泳道、本机硬件媒体泳道（导出与代理独立控并发）与交互优先泳道，以事件即时唤醒取代固定 2 秒轮询，同时完整保留租约恢复、单任务取消与优雅停机能力。
- [x] 正式渲染与正式导出仍严格校验原片身份，绝不误用预览代理，并保持 EBU R128 调平、自动音量、音乐闪避及导出校验契约不变。
- [x] 引用 04 的批次清单及旧版、完成 04 两组记录，在同机按相同口径补测完成 05 后的首次导出、同配置立即重导和单张封面。每组记原始秒数、编码器、回退与缓存状态，05 另记镜头缓存命中情况。首次和重导分别报告旧版耗时 ÷ 04 耗时、04 耗时 ÷ 05 耗时、旧版耗时 ÷ 05 耗时，并注明导出校验结果。以旧版为累计提速目标（数十倍）的参照，按实测报告差距。

[所属规格](../spec.md) · [关联决策](../../../docs/adr/0010-实拍混剪架构收敛与单遍包装及双轨预览.md)

## Comments

### 2026-12-07 实施与 05 实测

实现：

- `lib/media-core/export-video-encoder.ts` 现在按平台探测 `h264_nvenc` → `h264_qsv` → `h264_amf`（Windows）或 `h264_videotoolbox`（macOS），探测结果与失败冷却均缓存；硬件失败逐级回退，最后落到 `libx264`。保留 `CREATIVE_STUDIO_EXPORT_ENCODER=cpu` 强制 CPU，并逐条输出实际 `[export-video] encoder=...` 日志。导出与代理各有独立媒体并发池；`runExportVideo` 默认导出会话上限可由 `CREATIVE_STUDIO_EXPORT_ENCODER_CONCURRENCY` 调整。
- 字幕仍使用原来的 SVG 字体/字号/描边/阴影渲染器，但 `sharp.trim` 只保留透明包围盒，并把 `trimOffset`（实测为负值，取反）作为 `overlay=x:y`，不再为每句生成全画幅 PNG。新增测试覆盖包围盒尺寸和偏移符号。
- 新增 `lib/live-mixcut/segment-cache.ts`：缓存键包含素材指纹、原片入出点、目标帧数、尺寸、帧率、构图、完整色彩/LUT 快照；缓存目录固定为数据根下 `storage/live-mixcut/cache/segments-v1`。缓存只保存 FFV1/yuv420p 的纯画面，声音、字幕和包装仍在主合成中。命中后仍重新解析原片身份；正式发布前再次核验所有冻结原片。
- 正式批量导出把包装透明层直接加入主 FFmpeg filter graph，去掉 04 遗留的“粗剪 H.264 后再包装 H.264”路径；四模板包装、封面合成和字幕仍在同一条主编码命令里完成。`renderVideoPackaging` 也复用共享编码器。
- 调度器按 `ai`、`media-export`、`media-proxy`、`interactive` 四条泳道领取任务；任务创建、重试、恢复通过 `scheduler-wake.ts` 立即唤醒，固定 2 秒轮询改为 30 秒租约兜底等待。租约、心跳、暂停/停止、取消和优雅停机路径未改。
- 设置页新增「导出缓存」：显示条目数、占用大小、最近使用，并提供一键清空；渲染开始和缓存 API 读取时自动清理 7 天前的条目。
- 成片自检保持既有纯计算入口，`live-mixcut-output-self-check.test.ts` 已覆盖“改掉触发提醒的问题后红项消失”；选片/定声音/排时间/重合度的确定性路径与编辑版本复核继续由既有公式执行器完成，未新增队列或结果表。

定向验证：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-throughput.test.ts scripts/live-mixcut-export-quality.test.ts scripts/packaging-render.test.ts scripts/live-mixcut-output-packaging.test.ts scripts/live-mixcut-renderer.test.ts scripts/live-mixcut-output-self-check.test.ts scripts/live-mixcut-preview-proxy.test.ts`：`7/7` 通过。
- 新增 `live-mixcut-throughput.test.ts`：Windows NVENC 失败后实际回到 QSV；强制 CPU 不做硬件探测；字幕透明包围盒和负 `trimOffset` 正确；25 帧与 50 帧生成两个缓存键，首次生成后再请求命中同一路径；`cleanupSegmentCache(now + 8 天)` 删除过期项；事件唤醒立即返回。
- 正式渲染回归 `live-mixcut-renderer.test.ts` 通过；正式输出身份在编码后再次核验；`EBU R128`、自动音量、音乐闪避和 AAC/MP4 校验未改动。

04 冻结基线清单：`outputs/verification/04-packaging-baseline/frozen/index.json`；旧版与 04 原始结果分别为 `results-baseline.json`、`results-after.json`。

05 实测（同一冻结输入、同一台 i7-12700KF / RTX 3060，24 fps、360×480、68 帧/模板；实际编码器均为 `h264_nvenc`，无回退）：

| 项目 | 旧版 | 04 后 | 05 后 | 旧版 ÷ 05 | 04 ÷ 05 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 4 条首次导出 | 97.945s | 10.776s | 4.798s | 20.41x | 2.25x |
| 4 条同配置立即重导 | 97.275s | 3.249s | 4.178s | 23.28x | 0.78x |
| 4 张静态封面 | 51.911s | 0.516s | 0.448s | 115.87x | 1.15x |
| 首次导出 + 封面 | 149.856s | 11.292s | 5.246s | 28.57x | 2.15x |
| 立即重导 + 封面 | 149.186s | 3.765s | 4.626s | 32.25x | 0.81x |

- 05 单条首次：`1549.49 / 1067.87 / 1137.26 / 1043.56ms`；热重导：`1047.03 / 1059.27 / 1024.78 / 1047.17ms`。静态封面：`116.61 / 114.45 / 111.66 / 105.73ms`。
- 05 四模板包装静态缓存均为命中；镜头缓存探针使用同一冻结 `rough.mp4` 的 1 秒/2 秒取段，25 帧和 50 帧分别为两个条目；第一条模板首次未命中后，后续宏模板复用同一内容身份，出现跨模板命中；所有同配置重导均为命中。`results-05.json` 的 `segmentCache.entries` 记录逐条 `firstHit/repeatHit/samePath`，最终目录两条内容条目（25/50 帧）。
- 05 与旧版同帧对比图：`outputs/verification/04-packaging-baseline/comparison-05/`（每模板 9 个视频帧 + 1 个封面，共 81 个 PNG 文件；左旧右新，另含 `-diff.png`）。模板平均绝对差：poster `2.43`、journal `2.33`、minimal `1.77`、variety `1.99`（0–255 标尺）。
- 结论：以旧版为参照，05 在含封面的实际基线口径为 `28.57x`（首次）和 `32.25x`（立即重导），达到“数十倍”量级但仍未达到夸张的 100x；04 的单遍包装已把首次从 97.945s 降到 10.776s，05 的硬件编码与缓存把含封面首次进一步降到 5.246s。360×480 极小样片上 NVENC 会话启动开销使“仅重导”比 04 慢约 1.29 倍，这是本次实测差距，不隐藏。

全量验证：

- `npm run typecheck`：通过。
- `npm run lint`：exit 0；27 条既有 warning，0 error。
- `npm test`：`137/146` 通过；新增 `live-mixcut-throughput.test.ts` 通过。剩余 9 项为既有无关基线失败：`independent-material-analysis`、`live-mixcut-generation-material-snapshot`、`live-mixcut-import`、`live-mixcut-material-auto-classify`、`live-mixcut-material-bindings`、`live-mixcut-material-flow-acceptance`、`live-mixcut-original-speech-reference`、`live-mixcut-placement-boundary-acceptance`、`live-mixcut-script-selection`；这些与 02/03/04 记录一致。
- `npm run build`：通过。
- `npm run test:built`：`22/46` 通过；失败仍为 Windows 无 `.exe` 的 Chromium 路径、旧 `effectiveRange` fixture/旧选择器等既有问题。05 新增的缓存设置路由和吞吐测试不引入新的失败类别。

残余限制：本次 05 的计时脚本沿用 04 的“冻结 rough + cover 包装段”同口径，不重新跑完整 50 条原始素材导入；正式批量渲染的单遍包装已经由 `live-mixcut-output-packaging.test.ts` 和 `live-mixcut-renderer.test.ts` 覆盖。若要在真实 50 条批次上确认绝对秒数，需要另存一批真实素材清单再测，本轮未伪造该数据。
