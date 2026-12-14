# 实拍混剪

基于 Creative Studio 固定提交提取的 Mac 本地应用。首页直接进入实拍任务；采用独立空库，不导入原应用任务、素材或密钥。

准备 Mac arm64 Node.js 22：

```sh
npm ci
npm run setup:packaging
npm run build
npm run dev:desktop
```

以后可运行 `./start-desktop.command`；`--rebuild` 强制重建。启动入口会清除 `ELECTRON_RUN_AS_NODE`。首次使用在辅助 AI 设置中配置需要的理解模型和语音服务。“统一配音”也支持导入并确认整篇 WAV 和 SRT，使用该录音时无需配置 TTS／ASR。完整规格及工单见 [.scratch/live-mixcut-extraction/README.md](.scratch/live-mixcut-extraction/README.md)。

Windows 桌面入口：双击 `start-desktop.cmd` 启动，双击 `stop-desktop.cmd` 停止。终端里可用 `start-desktop.cmd --rebuild` 强制重建、`start-desktop.cmd --no-pause` 让脚本调用时启动失败也不等按键。首次启动会自动完成 `npm ci`、包装运行时准备和构建，需要网络且耗时数分钟；之后按构建戳判断是否重建。也可以先按上面的四条命令手工准备，再运行 `start-desktop.cmd`。启动逻辑在 [scripts/windows/start-desktop.mjs](scripts/windows/start-desktop.mjs)，`.cmd` 只做定位和透传。停机和启动共用同一份数据根判定（[lib/data-root.ts](lib/data-root.ts)），`stop-desktop.cmd` 只停止状态文件与健康身份一致的实例。

这两个入口按同一套启动顺序移植，但阶段一交付只验收了 macOS：`desktop/`、媒体与包装链本身已有 win32 分支，未做 Windows 原生界面验收。公司 LiteLLM 代理会在 `.venv-litellm` 与 `config.yaml` 齐备时由 `start-desktop.cmd` 自动启动（端口默认 4001，可用 `CREATIVE_STUDIO_LITELLM_PORT` 覆盖），`stop-desktop.cmd` 一并停止；也可单独运行 `start-litellm.cmd` / `stop-litellm.cmd` 或 `node scripts/windows/litellm.mjs start|stop|status`。规格与工单见 [.scratch/windows-desktop-entry/README.md](.scratch/windows-desktop-entry/README.md)。

默认数据根为 `~/Library/Application Support/LiveMixcut`（Windows 为 `%APPDATA%\LiveMixcut`）。可通过 `LIVE_MIXCUT_DATA_ROOT` 指定独立位置；保留 `CREATIVE_STUDIO_DATA_ROOT` 兼容现有媒体适配器和测试。不要将它们指向原应用数据。运行时不从原项目读取配置。

Windows 如果因端口被系统保留而报 `WinError 10013`，可以在工作台数据根的 `.env.local` 里指定空闲端口，例如 `CREATIVE_STUDIO_LITELLM_PORT=14001`。进程环境变量优先。重启代理后，在「辅助 AI 设置」把已保存的公司 DeepSeek 地址同步为 `http://127.0.0.1:14001`。运行 `node scripts/windows/litellm.mjs status` 可核对实际端口和健康状态。

桌面入口、`npm run dev` 和 `npm run start` 采用统一退出流程。关闭服务或收到 SIGINT／SIGTERM 后，应用停止领取新工作，将处理中任务保存为可恢复状态，中止显式识别和分析，并回收媒体进程后关闭数据库。重开后可恢复未完成的制作；已停止的批次保持停止，显式分析由用户再次启动。

辅助 AI 设置只保留文本／视觉理解、原声识别和口播配音。理解模型保留 OpenAI-compatible、OpenAI Responses、Anthropic Messages 和 Native Gemini 协议；连接地址、模型、视觉支持与密钥在本应用界面保存。理解模型只使用已保存密钥，不读取旧的模型环境变量。原声识别及配音保留各自的环境变量兜底规则；显式停用后不调用服务。编辑时密钥留空保留，点击“清除密钥”删除本地值。保存、刷新和切换服务不发起模型调用，原声识别“测试连通”与配音试听需要主动点击。

**AI 写脚本**入口在实拍混剪批次的「脚本与口播」一步：脚本来源选「AI 写脚本」，导入这个任务的商品详情页（长图会自动切片），点「提取卖点」后勾选要讲的卖点，设置平台、每个平台写几条、目标时长和每条份数，再点「写脚本」。写完的脚本在「审脚本表」里逐条检查模板来源、平台、编号公式、每行配的镜头、贴合分和卖点依据；表中的三档标记（红必须处理、黄要看、灰知道就行）和整批重合度报告都在上方，可以改文案、换镜头、删除某条或某一份、补写几条。确认后这批脚本锁定成现有脚本表的六列（序号、平台、镜头数、预估时长、编号公式、脚本文案），第二步起的选片、声音、配音、排时间、审片和导出与导入脚本表完全一样；确认后的 AI 脚本每行固定 1 份，多出的份数已经是独立的脚本行。

**爆文模板库**在「设置 → 爆文模板库」导入 xlsx，列名沿用 creative studio：脚本编号、类目、子类目、模板名称、标题、参考文案、结构拆解、结构摘要（也认「子类」「名称」「文案」等别名）。导入按版本保存，旧版本保留；导入时自动标出不可用或待检查的模板并写明原因，可以停用单条。运行时不读取 creative studio 的数据、配置和代码。规格与任务见 [.scratch/爆文脚本配镜/README.md](.scratch/爆文脚本配镜/issues/README.md)。

`DJ` 加数字的脚本编号标记抖音专用模板。写抖音脚本时优先选同类目的抖音模板，数量不足时用同类目的普通模板补足。多平台一起写时，每个平台按自己的候选模板挑选。

公司 GPT/Luna 预设保留 `GPT-5-6-Luna-Standard` 和本机 LiteLLM 连接方式，初始密钥为空。使用公司服务时，在**本项目**独立准备可选运行时：

```sh
python3.12 -m venv .venv-litellm
.venv-litellm/bin/python -m pip install -r requirements-litellm.txt
cp litellm-config.example.yaml config.yaml
```

在新 `config.yaml` 中填写网关地址、公司密钥和自选的本机代理密钥，再在辅助 AI 设置为公司模型填写同一本机代理密钥。配置可放在项目根或独立数据根；独立数据根优先。`./start-desktop.command` 在运行时和配置齐备时启动本应用的代理，代理只监听 `127.0.0.1`，失败不阻塞直连服务。使用 `npm run dev:desktop` 或开发服务器时先运行 `bash scripts/start-litellm.sh`，结束后可运行 `bash scripts/stop-litellm.sh`。不复用原应用的配置、运行目录或代理实例。

公司视觉理解还要求 COS 中转。在独立数据根的 `.env.local` 配置 `CREATIVE_STUDIO_COS_SECRET_ID`、`CREATIVE_STUDIO_COS_SECRET_KEY` 和 `CREATIVE_STUDIO_COS_DOMAIN`，重启桌面后生效。ASR 可用同位置的 `CREATIVE_STUDIO_VOLC_ASR_API_KEY`，配音可用 `VAPI_TTS_API_KEY`／`DOUBAO_TTS_API_KEY`；界面已保存的密钥优先。该文件不会打入 standalone 构建，设置响应只显示配置状态。

构建只复制本项目源码及本项目安装的依赖；包装依赖和匹配浏览器由 `setup:packaging` 按版本契约独立安装。首次安装需要网络，运行期不自动下载包装资源。

窗口关闭或菜单退出会显示「停止服务并退出」确认；取消继续工作，确认后停止本应用调度、媒体进程和数据库。也可运行 `./stop-desktop.command`，它仅停止状态文件与健康检查身份匹配的本应用实例。

01–10 技术验收已完成，包括当前 Mac 从空库创建、原生导入、制作、字幕修改、正式导出、Finder 目录操作、退出和重开回读。启动配置、测试成片与独立性证明见 [最终技术交付](docs/verification/10-mac-delivery.md) 和 [验收索引](docs/verification/README.md)。正式规范／规格审查及修复复核剩余均为 0；侧栏状态和自动发布回归已修复，并经最终构建、独立搬移和原生新修订导出复验。最新证据及测试视频见[最终完成记录](docs/verification/final-completion.md)。

本轮技术验收使用测试素材和外部服务可控响应，不调用真实收费模型。真实产品素材与模型效果由用户最终审片。各项实现和验收状态按工单记录。

## 测试

- `npm test` 运行全部 `.test.ts`，每个测试使用独立临时数据根。
- `npm run build && npm run test:built` 构建并运行全部 `.test.mjs`，包括生产浏览器与关机链路。
- 批次 3 的两项人工验收见 [A 版验收记录](docs/verification/script-layout-a.md)。其中真实供应商脚本需要显式传入数据根，会产生调用费用。

GPL-3.0-only；来源和提取边界见 [docs/extraction-baseline.md](docs/extraction-baseline.md)。
