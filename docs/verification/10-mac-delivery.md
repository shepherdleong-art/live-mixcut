# 工单 10：独立性与 Mac 技术交付

2026-10-30，当前 Mac arm64，Node 22.22.2。本项基于已完成 09 的 integration `002db63`，分支 `ticket/10-delivery`。本项只核验交付与整理说明，没有修改产品代码，也没有新增测试接口。非原生核验与从空库开始的最终原生流程均已完成，10 项验收通过，`Execution: resolved`。最终规范／规格集成审查仍须在本项合入后执行。

固定运行代码为 `b85650e68b00832d461fec43d8d1aa24dbf63607`。从该提交到本项基线仅有文档和探测停机验收脚本变化，主应用、桌面、资源及启动代码均无差异。原始目标目录当前构建为 `nnKZNteQqDLBPzDtF_liV`，与桌面使用的 standalone ID 一致；本项没有使用准备工作树里较旧的 `elWg…` 构建。

## 范围与独立性

实际构建清单共有 62 个 API，其中 42 个属于实拍混剪，其余仅为桌面、退出、辅助 AI、公司服务就绪、配乐、字体和包装共享服务。业务页面为实拍任务列表、任务四步页面与辅助 AI 设置，首页直接转入实拍任务。跟踪的源码接口与构建接口完全一致；没有生图、生视频、画布和其他生产工作台接口。设置只注册理解、ASR、TTS；启动只注册实拍代理生成、渲染与 formula stage 三类执行器，没有旧生成供应商或后台调度器。

以只读方式检查已经正常关闭的独立 standalone 验收库：79 张表均为 `live_mixcut_*` 或所需共享结构，没有旧 `projects`、`jobs`、`video_jobs`、`shots` 或画布表。`job_logs` 是通用供应商日志；`final_edit_*` 只保留配乐、标题预设与 TTS；空的 `usage_backfill_state` 仅为已发布用量 schema 的历史结构，没有旧生成回填运行器。该库两份素材来源均为 `managed`，不读取原工程库。

共享媒体代码仍有只读兼容 reader：文件命名、时间戳、编号和旧 module4 身份回读不等于生成服务。`registerModule4Video` 没有应用或组件调用方；无 module4 来源时，对应批量 reader 在查询旧表前返回。安排与冻结输入的旧角色回读在旧表不存在时回落 `body`。这些代码不创建旧表、不注册生成入口、不打开原工程数据库；本项没有为清除旧名称改动已验收的运行代码。

当前实际桌面负载另行盘点为 7623 个文件、10 个内部相对链接、0 个外部或绝对链接、0 个配置凭证文件；业务数据、开发目录及旧运行目录均不在负载内。构建阶段把两个支持的数据根变量都指定为临时 stage，避免构建使用运行中的业务库。[本项审计](10-delivery/source-audit.json)记录接口、表、链接、配置与源码基线，原工程只读 HEAD 仍为固定 `25bbbe25d7cce0ce1c5d0e73a4b6c6cdc2db1309`；其中已有未提交工作没有整体纳入。

更强的独立性证据是此前从精确 Git 归档构建 `DM7ZealHtlQyDofj4dX50`，再**只搬移 standalone** 到另一位置，清除资源、媒体与供应商路径覆盖后，以空数据根完成真实制作和三次包装交付。[源码来源](pre-review-fixes/final-clean-source.json)、[搬移审计](pre-review-fixes/final-portable-audit.json)、[完整生产报告](pre-review-fixes/final-portable-report.json)分别保存。归档没有 `.git`，运行报告的 revision 保留空值，通过来源 SHA 和相同 Build ID 关联，没有补写虚假 Git HEAD，也没有移动或修改原工程来验证独立性。

## 启动、资源与首次配置

在本项目根目录，准备当前 Mac 的 Node.js 22 后运行：

```sh
npm ci
npm run setup:packaging
npm run build
npm run dev:desktop
```

后续使用 `./start-desktop.command`；`--rebuild` 强制构建。源码或锁文件更新后，先重新执行 `npm ci`；包装锁文件或版本契约更新时重新执行 `npm run setup:packaging`，再构建。`--rebuild` 本身不代替依赖安装。启动入口清除 `ELECTRON_RUN_AS_NODE`，不要求原 Creative Studio 运行。

包装使用本项目锁文件安装 HyperFrames `0.8.134` 和 Chrome headless shell `152.0.7977.30`，首次准备需要网络。构建带入本项目的 FFmpeg、FFprobe、Sharp、四套模板、静态字体、包装模块和匹配浏览器；渲染关闭自动安装与遥测，缺失资源明确失败。没有复制原应用的 node_modules、浏览器缓存、运行数据或密钥。

数据根按 `LIVE_MIXCUT_DATA_ROOT` → `CREATIVE_STUDIO_DATA_ROOT` → `~/Library/Application Support/LiveMixcut` 选择；自定时使用独立的绝对路径。数据库位于 `data/workbench.db`；素材、缓存、导出和运行状态位于该数据根的 `storage/`，升级备份位于 `data/backups/schema-upgrades/`。新库只初始化必要预设，不导入旧任务和旧素材。设置密钥保存在此应用的本机数据中，读取设置不返回明文，standalone 不携带这些数据。

首次在“辅助 AI 设置”保存所需的理解模型、原声识别与口播配音。理解模型使用本应用已保存的连接、模型和密钥；保存、刷新、切换模型不启动分析。识别、素材理解、连通测试与试听由用户显式操作。统一配音也可导入并确认整篇 WAV 和人工 SRT；使用该录音时无需 TTS／ASR，选片理解仍按原有规则运行。缺少必需配置时保留明确的继续提示。

公司 GPT/Luna 需在本项目独立准备可选 `.venv-litellm` 和 `config.yaml`，步骤见[根目录说明](../../README.md)。本应用数据根的 `config.yaml` 优先于项目根配置。标准启动脚本在资源齐备时启动本应用的 loopback 代理；直接运行 `npm run dev:desktop`、`npm run dev` 或 `npm run start` 时先运行 `bash scripts/start-litellm.sh`。网页启动会先初始化应用根，再检查公司代理归属，不绕过公司服务就绪门禁。

公司视觉所需 COS、ASR／TTS 环境兜底可写入独立数据根 `.env.local`，桌面重开时加载，显式进程环境优先；已保存的语音配置优先，显式停用阻断兜底。具体变量名见根目录说明。不读取原工程配置、旧 `.env`、旧代理状态或旧业务库。

窗口关闭或菜单退出显示“停止服务并退出”；取消后继续工作，确认后停止领取任务、结算在途工作、停止分析和识别、回收媒体子进程后关闭数据库。也可在同一数据根环境下运行 `./stop-desktop.command`，只停止状态与健康身份匹配的实例。重开后恢复未完成制作；已停止批次保持停止，显式分析由用户重新启动。

## 从空库开始的原生完整流程

主任务通过原始目标项目的真实 Electron 应用执行本轮 Mac 操作，使用全新独立数据根 `live-mixcut-production-ZFsYbc`。开始时公开任务数和模型调用数均为 0；在原生页面创建 K店／MAC10／原生验收任务，经 NSOpenPanel 导入两份合成 MP4，再由原生文件选择器导入标准 XLSX。导入和选择模型没有调用 AI；点击“分析画面”后才开始理解。选择原声优先混合口播、Qwen3 Flash／Cherry、f3 和 3:4，完成一条真实当前 V2 制作。

在审片界面把第二句字幕改为“Mac 原生修改已保存。”，失焦提交后回读 revision 1，并实际播放到 4.25 秒。重新检查并通过成片，明确确认占位标题规则后执行正式渲染和导出。正式播放器实际前进至 6.33333 秒；原生“打开文件夹”显示本轮 MAC10 的确切成片目录，Finder 内仅有 MP4、配对封面和 CSV 三个交付文件。导出的真实 H.264 为 1080×1440、24 fps，AAC 为 48 kHz；1.25 秒原声窗约 660 Hz、4.25 秒配音窗约 440 Hz，两个窗口均非静音。已查看[正式视频抽帧](10-delivery/formal-edited-subtitle.jpg)，新字幕确实烧入了导出视频。

关窗后点击取消，健康接口仍为 HTTP 200 且实例身份相同。确认退出后实际进程以 0 结束、状态文件消失、原端口 50151 拒绝连接。随后通过 `start-desktop.command` 重开同一数据根，新实例使用端口 52540，原任务、字幕修改、审核和正式视频均可回读；完整成片 card 对象前后相等，10 个后台任务 ID 不变，正式视频再次播放到 6.33333 秒，没有重复模型调用。最终再次确认关闭，退出码仍为 0，状态文件消失且新端口拒绝连接；本次控制器与外部响应夹具也已关闭。

[原生观察原始记录](10-delivery/observations.json)、[首次退出](10-delivery/first-exit.json)、[取消前](10-delivery/health-before-cancel.json)／[取消后](10-delivery/health-after-cancel.json)身份、[重启比较](10-delivery/restart-verification.json)、[会话与五次外部响应](10-delivery/session.json)、[媒体检查](10-delivery/media-verification.json)和[桌面日志](10-delivery/desktop.log)已保存。JSON 保持原样；桌面日志仅移除末尾空行，原始日志仍在 `outputs/verification/10-native/desktop.log`。只有 vision、ASR、judgment、TTS、alignment 五次本机 HTTPS 响应，夹具错误为 0。主任务原生屏幕观察保留在会话中，没有宣称另存原生 PNG；提交内 JPEG 来自真实导出 MP4 解码。

本轮正式渲染在关窗前已经结束，**不声称执行了原生在途制作中断**。本项证明已完成任务的原生退出和重开回读；真实在途 worker、分析、探测和媒体进程的中止／恢复由 [06](06-batches-recovery.md) 与[预审修复](pre-review-fixes.md)的独立进程证据覆盖。两类证据不互相冒充。

本轮另观察到批次侧栏在退出前仍显示“待生成·未生成”，重开后显示“制作中·已生成”，而成片、审核与导出均已完成。该误导性状态已提交最终 Spec 审查，**不是已接受限制，也没有以它申请豁免**。只读定位为侧栏列表未随 V2 工作区刷新，以及批次聚合字段没有随完成态更新；本项没有为此修改冻结运行代码。最终集成审查仍需处理该观察。

完整测试交付保存在原始目标项目 `outputs/verification/10-native/delivery/`，三份文件的字节数和 SHA256 在原生观察中保存并已逐项复核。早期机器快照中的“待解锁／10 未领取”描述保留其记录时点；当前验收状态以本文和工单为准。

## 证据与验收层次

| 检查 | 已核验依据 |
| --- | --- |
| 主应用、桌面编译、类型检查、静态检查 | [最终修复记录与精确日志](pre-review-fixes.md)，lint 为 0 错误、3 条既有 unused 警告 |
| 保留实拍回归 | [52/52 日志](pre-review-fixes/regression-52.txt)，供应商、用量、生产界面与媒体边界另行列证 |
| 全部四套包装 | [08 实际渲染、播放器、音频与逐张画面检查](08-cover-packaging.md)，当前 V2 每套 1080×1440、24 fps、152 解码帧 |
| V2 生产、修改、发布、失败重试及重启 | [精确跟踪源码构建后的完整搬移主链](pre-review-fixes/final-portable-report.json)，三次真实 f3 MP4／封面／CSV |
| 在途停机、迟到保护及实际媒体子进程 | [06 恢复](06-batches-recovery.md)、[预审修复](pre-review-fixes.md) |
| 原生目录、正式播放与退出 | [09 原生记录](09-export/native-export.json)，只证明该记录内的已完成数据操作 |
| 最终从空库开始的原生完整流程 | [10 原生观察](10-delivery/observations.json)、[退出与重开比较](10-delivery/restart-verification.json)、[导出字幕抽帧](10-delivery/formal-edited-subtitle.jpg) |

没有把旧综合主流程原样搬来，也没有继承历史豁免。52 项仅覆盖匹配的实拍脚本，其他现行 V2、外部录音、真实媒体、HTTP 停机与适配器检查在各自报告单列。四项预审修复已复核为剩余 0 项；全部工单合入后的正式规范／规格两轴集成审查尚未进行，本记录不提前宣称该审查通过。

技术验收中的文本／视觉理解、ASR、TTS 与对齐在既有外部边界使用本机 HTTPS 可控响应；本地 SQLite、文件处理、媒体探测、FFmpeg、Chrome、HyperFrames、发布与回读均真实执行。故障验收明确注入目录阻塞、探测器不可用或真实进程慢扫描，不伪造成功元数据。本项没有调用真实收费模型，没有使用用户产品素材；素材为合成运动画面与可区分的测试音频，验证声音、字幕、帧和身份规则，不表示模型质量已验收。

交付范围为当前 Mac 的源码准备、构建和桌面运行。Windows、其他平台、安装包、签名、公证、商店发布及新增供应商／模板／剪辑能力均未验收或扩展。真实产品素材与真实模型效果由用户最终审片。测试媒体保留在原始目标项目的 `outputs/verification/`，不随 Git 源码或 standalone 分发。

## 后续最终集成复验

本页保留工单 10 完成时的原始版本与观察。之后的正式集成审查、侧栏及自动发布修复、最终产品提交 `0fef0ed` 的构建／搬移／原生复验均已完成，最新分阶段记录见[最终完成记录](final-completion.md)。
