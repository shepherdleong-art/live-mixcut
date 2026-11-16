Status: ready-for-agent
Execution: resolved
Blocked by: 01

# 02 · 接入 Luna 全片粗定位与独立端点密集复核

关联：[spec D04、D05](../spec.md#implementation-decisions)。要先完成 [01](01-boundary-contract-and-adr.md)。

## 要解决的问题

现有稀疏画面观察和旧首尾复核不能直接代表今天测试的 4 fps 全片观察、10 fps 端点复核。需要把已验证的输入与证据方式做成可由现有分析运行调度的服务。

## 工作范围

- 沿用现有视频模型／媒体工具入口，为粗定位和两端复核提供可独立调用、取消及缓存的阶段接口。输入能力为时序图片，目标为当前已配置 Luna，不声称原生视频或直接听音。
- 获取真实视频流时间信息，以 4 fps、长边 960 抽全片；候选 ±1.5 秒分别与首／末 3 秒取并集，以 10 fps、长边 960 复核。保留约 33%、50%、67% 上下文，重叠取样去重，时间为原片绝对时间。
- 两端独立请求，不注入粗定位答案或人工范围；允许编排层只请求未被口令确定的端。窗口可依赖候选，但模型不知道候选结论。
- 生产化现有角点跟踪、光流及 RANSAC 部分仿射辅助信息，记录平移、旋转、缩放和可靠性。不使用运动阈值直接裁切；缺少可靠估计时显式记录缺失。
- 复用完整实验提示词中的判据，强调正式拍摄状态、调机位／收机和正常有意运镜的区别。提示词不内置一秒内缩，只返回未内缩的观察结果。
- 校验边界值、证据帧、观察窗口和不确定区间。处理已知 keep_edge 与时间矛盾：合法数值及证据可以显式纠正标签并留痕，其余不得猜测。
- 预检图片数／体积预算，记录实际输入清单、配置模型与方法版本。确定并记录当前提供方可用预算；超限明确失败，不默默截片或稀释采样。
- 确保抽帧和运动估计依赖能随桌面运行环境提供，不能要求用户的开发 Python／OpenCV 环境。源文件只读，临时图片放受控缓存并按运行清理。

## 验收条件

- [x] 时间夹具证明全片覆盖、两个窗口正确、10 fps 时间映射正确，入点不是总被固定到原片零点（T02）。
- [x] 粗定位／复核没有收到人工范围；两端请求不收到粗定位答案；ASR 文本明确标参考而非已听音。
- [x] 模型返回未内缩范围，且正常平稳运镜／静止展示不因运动量单独判废。
- [x] 对非零视频起始时间、可变帧率、音轨较长和尾部无更多帧的素材，证据帧与时间真实，不靠复制尾帧补齐（T08）。
- [x] 非法端点、无证据、明确不确定以及标签矛盾有可见处理结果，不默认为整段（T07）。
- [x] 缺运动证据和容量超限分别可诊断；未知提供方容量不能当作无限输入。
- [x] 提供方身份变化或不支持所需图片输入时报告失败，不自动换模型。
- [x] 每个阶段尊重 signal；完成后只返回结构化事实，由编排负责提交和统一调用闸门。
- [x] 桌面打包运行时可完成抽帧／运动估计的本机烟测，且原片身份未变。

## 验证与导航

优先在现有边界复核测试入口验证“媒体输入 → 可观察边界与失败状态”；只对真实帧时间／运动提取补必要媒体夹具。模型返回可控用于验证契约；模型实际剪辑效果由 08 验收。

参考：[实验提示词](../../../outputs/verification/luna-boundary-refinement/experiment-prompts.md)、[实验准备脚本](../../luna-boundary-refinement/prepare.py)、[实验运行脚本](../../luna-boundary-refinement/run.py)、[视觉适配器](../../../lib/media-core/adapters/video-analysis.ts)、[现有提示词](../../../lib/media-core/adapters/video-analysis-prompt.ts)、[复核测试](../../../scripts/live-mixcut-boundary-review.test.ts)、[帧时间测试](../../../scripts/live-mixcut-boundary-frame-timing.test.ts)。

## 交付与完成规则

交付阶段服务、版本化提示词、解析校验、依赖打包方案及媒体时间证据。不在此任务重跑全部真实素材；不把模型自评置信度当成准确率。通过后记录证据再 resolved。

## Comments

2026-11-16：实验实际使用图片时序；Luna 网关未读取原生视频。需保留这一输入事实。

2026-11-16：已实施并提交到 `spec/luna-02`，实现提交 `7e52fb4`；随后合入当时的 integration tip `17f1ecf`，合并提交 `6a63efc`。工作树保留在 `I:\实拍混剪工作台-PUIKIN\.cache\worktrees\luna-02`。

交付内容：

- 新增公共入口 `lib/media-core/luna-boundary/index.ts`。阶段接口 `prepareVideo()`、`locateCoarse()`、`reviewEndpoint()` 可独立调用；只返回版本化事实、原始响应和缓存身份，不写资料库，不计算最终一秒内缩。
- `prepareLunaVideo()` 读取真实视频流时长、容器起点、首末帧和全部实际帧 PTS；边界坐标以首条真实画面为零点，原始 PTS 单独保留。非零起点、VFR、音轨较长和尾部真实帧均有媒体夹具。
- 4 fps 全片粗定位与 10 fps 独立端点复核按 ticket 规则实现。端点窗口为候选 ±1.5 秒并集首／末 3 秒，0.1 秒网格向外取整、合并重叠；另取 33%／50%／67% `contextOnly` 参照图。两端请求不含粗定位、另一端或人工答案，ASR 固定标注为文本参考且“没有听到音频”。
- 提示词、采样、解析、运动、阶段缓存身份均带版本，见 `docs/verification/luna-boundary-service.md`。端点事实保持未内缩值；`keep_edge` 标签与合法向内数值矛盾时显式纠正为 `trim` 并保留原始响应。
- 运动证据生产化为纯 Node/TypeScript 的角点、块匹配光流和 RANSAC 部分仿射，Sharp 解码；不依赖用户的 Python/OpenCV。缺失、断窗和不可靠估计写 `reliable=false` 与具体原因，不动裁切结果。
- 未知提供方容量按保守 50 张、20 MiB 编码输入预算处理；4 fps 的 50 张边界为 12.5 秒，超限在模型调用前失败，不截片、不稀释采样。提供方声明容量时参与缓存身份。
- `completeJson()` 增加响应身份回调；阶段要求请求模型、实际响应模型与固定配置一致，身份缺失、漂移、模型变化或不支持图片输入都 fail closed，不自动换模型。
- 打包沿用现有 `ffmpeg-static`、`@ffprobe-installer/ffprobe`、`sharp`／`@img`；隔离数据根烟测实际完成抽帧、JPEG 解码、运动估计，并核验原片 size/mtime 未变。

验证命令与结果（媒体夹具因沙箱禁止 ffmpeg 子进程，在沙箱外执行）：

- `node scripts/live-mixcut-port/run-tests.mjs <7 个新 Luna 测试>` → `7/7 通过`。覆盖：
  `live-mixcut-luna-boundary-sampling.test.ts`、`-media`、`-motion`、`-contract`、`-service`、`-packaging`、`-provider-meta`。
- `npm run typecheck` → exit 0。
- `npx eslint lib/media-core/luna-boundary lib/script-providers/... scripts/live-mixcut-luna-boundary-*.test.ts` → exit 0。
- 既有相关回归：`boundary-facts-contract`、`automatic-boundary-policy`、`boundary-frame-timing`、`video-analysis-frames`、`boundary-review`、`automatic-boundary`、`script-provider-json-repair`、`script-provider-sse`、`script-provider-stream-adapters` 全部通过；`material-flow-acceptance` 仍命中探索文档已记录的陈旧断言 `scripts/live-mixcut-material-flow-acceptance.test.ts:433`（期待 `review=1`，当前生产明确为 `0`，本票未改该文件）。
- `npm run lint` → 全仓仍有既有 `prefer-const` 错误 `scripts/live-mixcut-boundary-review.test.ts:176` 和 35 个既有 warning；本票新增/修改文件的定向 lint 为 exit 0。

剩余限制：

- 本票只交付可调度阶段服务和证据，不包含 ticket 04 的显式分析接入、持久缓存提交、进度、统一调用闸门与运行级清理。
- 50 张图片上限来自现有应用上限；供应商没有可信声明值，20 MiB 是保守预检而非供应商承诺。长于 12.5 秒的 4 fps 粗定位需后续分段策略。
- 运动实现为版本化的 Node 角点／块匹配光流／RANSAC 方法，不是实验机上的 OpenCV 同名实现；方法身份和可靠性已显式保存。
- 未调用真实 Luna，也未重跑真实素材；模型实际切点效果仍由 ticket 08 用独立人工参考验收，模型自评置信度不当作准确率。

2026-11-16 补记：integration tip 在记录证据后前进到 `74c208d`（合入 ticket 03 路由与确定性范围）。已再次合入 `spec/luna-material-boundaries`，合并提交 `e73369c`。在最终 tip 上复验：

- 本票 7 个测试加 ticket 03 的 `live-mixcut-effective-boundary-decision.test.ts`、`live-mixcut-source-speech-clean.test.ts` → `9/9 通过`。
- `npm run typecheck` → exit 0。
- 本票新增/修改文件的定向 `eslint` → exit 0。
- 既有相关 10 个测试 → `9/10 通过`；唯一失败仍是未修改的陈旧断言 `scripts/live-mixcut-material-flow-acceptance.test.ts:433`（期待 `review=1`，生产当前为 `0`）。
