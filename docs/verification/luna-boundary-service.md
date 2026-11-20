# Luna 两阶段有效片段服务

日期：2026-11-16；边界质量修订 2026-11-17\
范围：ticket 02（D04、D05；T02、T07、T08）。本文记录阶段服务交付，不代表 ticket 04 的正式分析运行、缓存提交、进度或并发闸门已经接入。

## 入口

公共入口：`lib/media-core/luna-boundary/index.ts`。

- `prepareLunaVideo()`：只读 ffprobe，返回真实视频流时长、首末帧 PTS、全部已解码帧时间、VFR 标记及原片文件身份。
- `LunaBoundaryStages.locateCoarse()`：4 fps 全片粗定位。返回未内缩的候选范围及阶段事实。
- `LunaBoundaryStages.reviewEndpoint()`：独立 `head` 或 `tail` 密集复核。返回单个未内缩端点及阶段事实。
- `resolveLunaBoundaryStages()`：复用现有供应商注册和 `completeJson()`，固定实际配置的模型；不提供自动模型回退。

阶段函数只返回证据事实和缓存身份，不写数据库、不更新素材资料、不计算最终一秒内缩。最终路由、内缩、13 帧检查、提交和缓存复用由后续 ticket 负责。

## 时间坐标

- 边界、复核窗口和模型返回的 `timeSec` 都使用素材相对时间：零点为第一条真实解码画面，出点排他，终点不超过真实视频流结束。
- 每帧同时保留原始时间线上的 PTS（`sourcePtsUs`）和 ffprobe 容器流起点（`containerStartUs`）。
- 视频时长来自视频流与实际帧 PTS，不采用可能更长的音轨或容器时长。
- 帧采样只引用 ffprobe 列出的实际帧，并在 ffmpeg 中按原始帧序号 `select` 抽取；不复制尾帧，也不按“序号 × 固定间隔”伪造时间。

## 输入与方法版本

| 项目 | 当前方法/规则 |
| --- | --- |
| 粗定位 | `luna-coarse/1` |
| 端点复核 | `luna-edge-review/1` |
| 粗定位提示词 | `luna-coarse-prompt/1` |
| 端点提示词 | `luna-edge-prompt/3` |
| 采样 | `luna-boundary-sampling/1` |
| 运动估计 | `luna-motion-block-ransac-partial-affine/1` |
| 解析 | `luna-boundary-parser/4` |
| 阶段缓存身份 | `luna-stage-cache/1` |

粗定位以 4 fps 覆盖全片，长边最长 960。端点窗口为“候选点前后各 1.5 秒”与“原片前或后 3 秒”的并集，按 0.1 秒网格向外取整并合并重叠区间；窗口内按 10 fps 选择真实帧。另从粗定位帧中取约 33%、50%、67% 的 `contextOnly` 参照图，与密集帧时间重叠时去掉。

两端分别请求。复核请求不包含粗定位答案、另一端答案或人工范围；窗口只通过图片选择产生，不把候选结论写进提示词。已有 ASR 文本始终标注为“文本参考、没有听到音频”。

## 运动证据

运动依赖已生产化为纯 Node/TypeScript 实现，使用 Sharp 解码和缩放图片，不依赖开发机的 Python 或 OpenCV：

1. 灰度特征点筛选；
2. 局部块匹配得到连续帧光流；
3. RANSAC 拟合部分仿射；
4. 输出中心平移、旋转、缩放、跟踪点、内点率、残差和可靠性。

估计不可用、相邻密集窗口断开或首个密集帧没有前帧时，事实写入 `reliable=false` 和具体 `missingReason`，数值保持 `null`。运动值只进入提示词和证据，不参与程序裁切阈值。

## 输入预算

当前供应商能力探测没有返回可信的图片数上限，模型元数据中的 `max_input_tokens` 为 `null`。因此不能把未知容量当作无限：

- 图片数沿用应用现有 60 张上限（原 50 张，2026-11-17 因 12–13 秒素材需要 52 张而上调）。
- 4 fps 下，60 张最多覆盖 15 秒。更长素材必须显式报 `capacity_exceeded`；不抽掉后半段、不降低帧率、不把未覆盖结果标成完整粗定位。
- 编码图片总量采用 20 MiB 保守预检。它不是供应商承诺值；超过时在调用模型前失败。
- 阶段事实同时记录图片数、编码字节、base64 估算、请求 JSON 估算和容量来源。实际提供方若声明容量，以声明值参与缓存身份和预检。

长视频分段策略不在 ticket 02 内。

## 解析和失败

解析检查时间范围、端点顺序、复核窗口、证据帧归属、`contextOnly` 唯一证据、不确定区间和标签一致性。`keep_edge` 与向内数值矛盾且数值/证据合法时，改成显式 `trim` 并保留原始响应与纠正记录；其余矛盾进入 `uncertain` 或 `failed`，不回退整段。

`range.status="uncertain"` 但 `inSec/outSec`、端点不确定区间和证据帧都合法时，解析器保留该范围作为“临时候选”，状态仍是 `uncertain`。临时候选只用于选择入点/出点复核的候选时间，不成为最终边界；`no_usable`、非法范围或缺端点证据仍不生成候选。成功的临时候选可进入内容级阶段缓存，重试无需再次调用粗定位；最终事实继续保留 `rangeStatus=uncertain` 和警告。

端点复核 `decision="uncertain"` 时，若观察严格形成“出点 `formal → uncertain → release`”或“入点 `setup → uncertain → formal`”，且不确定区间、观察顺序、相邻边界、密集证据和复核窗口都一致，解析器会把状态提升为 `complete`，分别保守取不确定区间起点（出点）或终点（入点）。端点只来自观察时间，不使用 `boundary.timeSec` 或中点；原始响应、不确定区间、warning/correction 与 `resolution="bounded_uncertainty"` 保留。任一相邻状态缺失、区间反向、观察重叠、证据不足或区间覆盖整个窗口时仍是 `uncertain`/`failed`，不生成默认端点。

端点提示词补充了通用判据：构图和主体已经清楚建立后，小幅或普通的方向／速度变化本身不是调机位或测试拍摄的证据；仍需实际等待、构图不完整、遮挡、反复调平或明确预卷等正面事实。该规则是提示词补充，不替代确定性的一秒内缩与临时候选规则。

`completeJson()` 新增了响应身份回调。阶段服务要求响应模型与固定的配置模型一致；模型缺失、配置漂移、响应模型漂移或不支持图片输入都报告失败，不换提供方或模型。原始响应保留，成功缓存身份包含提供方、模型、运行方式、提示词、采样、运动、解析、视频流时间、帧哈希和 ASR 证据哈希。

所有阶段使用调用方传入的 `AbortSignal`。取消后即使上游迟到返回，阶段也不返回事实；本阶段不承担运行级缓存提交。

## 打包

本服务没有新增 Python、OpenCV 或原生 sidecar。它使用的 `ffmpeg-static`、`@ffprobe-installer/ffprobe`、`sharp` 与 `@img` 已由现有 standalone 打包复制逻辑包含。隔离数据根烟测实际完成抽帧、JPEG 解码、运动估计，并核验原片大小和修改时间未变化。

## 验证入口

```powershell
node scripts/live-mixcut-port/run-tests.mjs `
  scripts/live-mixcut-luna-boundary-sampling.test.ts `
  scripts/live-mixcut-luna-boundary-media.test.ts `
  scripts/live-mixcut-luna-boundary-motion.test.ts `
  scripts/live-mixcut-luna-boundary-contract.test.ts `
  scripts/live-mixcut-luna-boundary-service.test.ts `
  scripts/live-mixcut-luna-boundary-packaging.test.ts `
  scripts/live-mixcut-luna-boundary-provider-meta.test.ts
```

模型实际剪辑效果不在本 ticket 内，由 ticket 08 用真实素材和独立人工参考验收。
