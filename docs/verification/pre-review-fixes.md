# 统一候选预审修复

2026-10-30，Mac arm64 / Node 22.22.2。针对[两轴预审](preliminary-code-review.md)的首轮三项及二次一项实际发现，全部在 `fix/live-mixcut-review` 单一实现分支处理。起点为统一候选 `248447b`，产品修复提交 `c193311`、`b85650e`，另有验收脚本补充；已同步 integration `e041fe1`。本记录不认领或关闭工单 10，不替代工单 09 的 Finder 原生验收。

## 1. 当前 V2 使用已确认的整篇外部配音

**实际红结果：** 在未修复的已编译当前 V2 下，通过公开接口导入并确认真实 WAV/SRT，再禁用 TTS/ASR。任务仍在生成配音阶段失败，报“本次制作未选择配音音色”。原有外部配音回归没有传 `rulesVersion`，只证明旧链。见[原始失败](pre-review-fixes/external-before.json)及[日志](pre-review-fixes/external-before.txt)。

**修复：** V2 配音阶段冻结已确认外部录音的完整身份，并直接核验和使用该录音；不合成、不猜测逐字切点，不要求 SRT 按原脚本文案行拆开。画面仍保留原 voiceplan 的行、镜头和公式顺序；仅把整段音频的总帧预算交给既有画面排片、有效区间、补镜和收尾函数。音轨始终是完整连续 take，原始 SRT 的文字与时间不随画面预算切割。`manual` 时间来源和 `externalNarrationId` 一并进入成片依据和导出清单。普通 TTS/mixed 路径保持原来的逐行逻辑。

**真实绿结果：** `scripts/independent-external-narration-v2.test.mjs` 在新生产构建上完成三例：4 秒双字幕、4 秒单条跨行字幕、20 秒长音频。各例保留 VO1 → G1 的公式镜头和合法源区间；长录音实际增加动态补镜，所有画面保持 1 倍速。所有立体声 PCM 样本与导入音频完整一致，预览指纹等于冻结指纹。前半段左右声道分别为 880/550Hz，后半为 1320/1760Hz；正式 MP4 解码在前后窗口均测得对应频率及 -3dB 编辑后的幅度，避免恒定音调掩盖重复前半段的问题。

生产页在未配置可用 TTS/ASR 时实际点击“生成”成功，进入播放器后播放位置超过 2.3 秒并显示第二条人工字幕；三例均完成编辑、正式 MP4/封面交付和重启回读。重复生成请求与导入丢回复重试没有新建重复链。未确认、错误文字、超出音频范围、过期输入修订均被拒绝；冻结文件被改动时，V2 预览返回 409。三例外部录音的 TTS/ASR/对齐调用均为 0。额外的普通统一配音对照仍分别合成两行并对齐两次，不需要原声 ASR；普通 mixed 的真实生产页和播放回归也通过。

[完整外部录音报告](pre-review-fixes/external-report.json)、[执行日志](pre-review-fixes/external-green.txt)、[无语音服务时可生成的页面](pre-review-fixes/external-ready.png)、[实际外部配音播放器](pre-review-fixes/external-player.png)。三例 WAV/MP4 和隔离数据保留于本修复树的 `outputs/verification/pre-review-external-v2/` 及报告的 `dataRoot`；均为合成测试媒体。

## 2. npm 启动可发现项目级公司代理配置

**实际红结果：** 使用真实 `scripts/start-litellm.sh` 启动受本应用控制的健康代理，配置仅在应用根；经真实 `scripts/run-next.mjs start` 启动后，公开公司健康接口返回 `not_configured`。见[失败报告](pre-review-fixes/npm-before.json)与[日志](pre-review-fixes/npm-before.txt)。

**修复：** `run-next.mjs` 在 Next 引导前从自身文件位置设置默认 `CREATIVE_STUDIO_APPLICATION_ROOT`。已提供的显式值保留；数据根配置优先级及公司代理可用性检查均未绕过。

**真实绿结果：** `scripts/independent-npm-company-launcher.test.mjs` 通过实际 start/dev 入口验证：项目配置回退可用；两份配置同时存在时，真实 sidecar 收到数据根配置路径；显式应用根只在 dev 子进程指定，仍被正确保留并报告 `ready`。服务退出码为 0，实际服务端口关闭，真实 stop 脚本清理受控 sidecar 及状态。这里仅把外部 LiteLLM 执行器替换为健康端点夹具，没有发起公司模型调用。[报告](pre-review-fixes/npm-report.json)、[执行日志](pre-review-fixes/npm-green.txt)、[服务日志](pre-review-fixes/npm-server.txt)。

## 3. 全部异步媒体探测进入统一停机闭包

**严格实际红结果：** 使用与 integration `b9a8042` 的 `ffmpeg.ts` 完全相同的修复前已编译负载，通过真实视频导入启动真正 FFprobe。该进程以 `-count_frames` 和 `movie=真实文件,realtime` 做慢速真实扫描。服务却返回 `stopped: true / pendingTasks: 0` 并退出 0，真实 FFprobe PID 仍存活。见[含实际 PID/命令的失败报告](pre-review-fixes/probes-before.json)和[日志](pre-review-fixes/probes-before.txt)。这证明进程退出码本身不能代替媒体子进程清理证据。

**修复：** 所有异步 FFmpeg/FFprobe、时长、元数据、兜底和滤镜探测共享进程级登记；只在真实 `close` 后释放，不在 `error`/AbortError 时提前移除。时长探测接受并传递 AbortSignal。关闭状态禁止新起媒体进程或转入新的兜底；仍保留原有探测失败和正常回退行为。

**真实绿结果：** `scripts/independent-probe-shutdown.test.mjs` 覆盖元数据 FFprobe、元数据 FFmpeg 兜底、时长 FFprobe、时长 FFmpeg 兜底四条实际 HTTP 路径。FFprobe 两例均执行真正 FFprobe 的实时帧扫描；兜底两例显式注入 FFprobe 失败后，由真正 FFmpeg 实时解码真实视频，不伪造成功元数据。所有记录的子进程 PID 都在服务退出前消失，关闭期间没有追加兜底进程，服务正常退出。额外的滤镜探测收尾用慢速真实 FFmpeg 解码作为故障注入，只证明该公开能力调用的进程所有权，不把它当作真实滤镜能力检测成功。正常滤镜/媒体功能由全回归和真实生产、导出另外验证。[完整报告](pre-review-fixes/probes-report.json)、[日志](pre-review-fixes/probes-green.txt)。

既有实际 FFmpeg 任务中断/恢复与显式表格、视频分析停机/立即重试均通过：[媒体任务](pre-review-fixes/media-recovery.json)、[分析请求](pre-review-fixes/analysis-recovery.json)。

## 4. 成功的 FFmpeg 时长回退不丢失早期元数据

二次 Standards 复核指出统一捕获器只保留末 8000 字符，但完整解码后才从该尾部解析开头的 `Duration:`，合法文件可能误报失败。`scripts/media-duration-fallback.test.mjs` 用真实 3 秒 MP4/72 帧和真实 FFmpeg `-loglevel debug -debug_ts` 成功解码产生约 91 KB 日志，明确确认 `Duration:` 不在末 8000 字符；修复前确实报“ffmpeg fallback also failed”。只有 FFprobe 不可用通过 `/usr/bin/false` 注入，成功时长与诊断均由真正 FFmpeg 产生，不伪造元数据。

修复改为流式解析并单独保存时长，只保留 64 字符跨块元数据窗口和原有 8000 字符错误尾部；时间字段须读到分隔符才接受，避免跨块时读半个秒数。仍等真实进程结束，取消不会因已看见时长而返回成功。修复后同一合法文件得到 3 秒；正常 FFprobe 也是 3 秒；非法媒体仍拒绝，预取消不会启动新的回退。[红结果](pre-review-fixes/duration-before.json)、[红日志](pre-review-fixes/duration-before.txt)、[绿结果](pre-review-fixes/duration-report.json)、[绿日志](pre-review-fixes/duration-green.txt)、[真实 FFmpeg 诊断](pre-review-fixes/duration-real-debug.txt)。

最终编译负载另外经真实 HTTP 画面分析完成有大量 FFmpeg 日志的成功回退，回读 G1 原片时长 6 秒且分析状态 completed。四类探测/兜底停机和滤镜调用收尾也在最终构建重新通过，见更新后的[探测报告](pre-review-fixes/probes-report.json)。

## 整体验证与独立复核

外部录音三例、普通 mixed、npm 启动和既有 06 恢复证据来自第四项修复前的 `fbG3xMCX7A2wU_q75MDYp` 产物。第四项只更改时长回退的元数据捕获；最终 `CAv12OIwdNqwuZsduut6i` 重新通过主/桌面构建、类型、静态检查、52 项回归和全部受影响探测控制（包括真实 HTTP 成功回退）。下表把前后两层证据分开记录。

| 边界 | 结果 | 证据 |
| --- | --- | --- |
| 类型、静态检查 | typecheck 通过；lint 0 错误，3 个既有 unused 警告 | [类型](pre-review-fixes/typecheck.txt)、[lint](pre-review-fixes/lint.txt) |
| 主应用与桌面构建 | 均通过；本树最终运行构建 ID `CAv12OIwdNqwuZsduut6i` | [主构建](pre-review-fixes/build.txt)、[桌面](pre-review-fixes/desktop.txt) |
| 保留实拍回归 | 52/52，无豁免；运行器仍只匹配 `live-mixcut-*.test.ts` | [52 项日志](pre-review-fixes/regression-52.txt) |
| 普通 mixed 当前 V2 生产、实际播放器、重启及识别失败 | 通过，额外执行，不包含在 52 项内 | [报告](pre-review-fixes/mixed-production.json)、[日志](pre-review-fixes/mixed-production.txt) |
| 严格 standalone 迁移（第四项修复前） | 7623 文件、10 个内部链接、0 外链、0 凭证；实际三次包装导出、归档、失败重试、重启和播放器/声音/字幕均通过 | [审计](pre-review-fixes/portable-audit.json)、[摘要](pre-review-fixes/portable-summary.json)、[完整流程](pre-review-fixes/portable-report.json) |
| 精确 Git archive 干净源码构建（第四项修复前） | 仅跟踪源码及本新应用的安装资源，main/desktop 均通过；构建 ID `p0sR4YT3B_NToGtW8atYa` | [来源](pre-review-fixes/clean-source.json)、[main](pre-review-fixes/clean-build.txt)、[desktop](pre-review-fixes/clean-desktop.txt) |
| 最终运行时代码精确 Git archive → 构建 → 仅 standalone 搬移 | 来源 `b85650e`，main/desktop 与完整三次包装导出、编辑、归档、失败重试、重启及播放器/音频/字幕均通过；构建 ID `DM7ZealHtlQyDofj4dX50`，0 外链、0 凭证、0 页面/夹具错误 | [来源](pre-review-fixes/final-clean-source.json)、[main](pre-review-fixes/final-clean-build.txt)、[desktop](pre-review-fixes/final-clean-desktop.txt)、[搬移审计](pre-review-fixes/final-portable-audit.json)、[公开主链](pre-review-fixes/final-portable-report.json) |

上述严格迁移与干净构建由独立代理复核，来源固定为 `bc2667e`，因此只覆盖首轮三项修复。它们不能代替第四项之后最终负载的独立性证明。随后主任务已从最终运行时代码 `b85650e` 执行一次新的精确 Git archive 构建和严格搬移全链，全部通过。该 archive 不含 `.git`，所以搬移审计中的 `sourceRevision` 如实为 `null`；通过 `source.json` 的 archive 来源提交与两份记录一致的构建 ID `DM7ZealHtlQyDofj4dX50` 关联，不伪造运行目录的 Git HEAD。最终本树产品构建、类型、桌面和 52 项回归，以及受影响探测/成功回退均已通过。第四项前的搬移数据仍在 `/private/tmp/live-mixcut-portable-8kJNtE/`；最终搬移数据在 `/private/tmp/live-mixcut-portable-sGbIBS/`。最终完整媒体已由主任务归档至原始新项目 `outputs/verification/clean-source-final-code/runtime/`。[精简机器审计](pre-review-fixes/audit.json)记录运行时文件 SHA256、固定点及红绿摘要。

独立 [Standards 最终复核](pre-review-fixes/standards-final-recheck.md)已确认其三项发现全部 resolved、剩余 0；Spec 的媒体生命周期发现也完成复核。此处只关闭具体预审发现，不代表全部工单完成后的正式最终审查已通过。

本轮不包含原生 Mac Finder/关窗操作，不将 headless 浏览器等同于 Mac 原生验收。09/10 的原生门槛继续 pending，10 未认领。未调用真实收费模型、未使用用户产品素材、未改动原 Creative Studio，未新增供应商、模板、剪辑能力或 Windows 验证。真实模型效果及用户产品素材的最终视听质量仍由用户验收。
