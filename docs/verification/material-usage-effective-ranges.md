# 素材用途、有效片段与桌面原路径导入：完整流程与升级验收

验收日期：2026-11-14，Windows 10 Pro 10.0.19045，Node v22.22.3。

分支 `spec/06-integration-acceptance`，从集成分支 `spec/material-usage-effective-ranges` 的 tip `92f80b7` 创建；票 01（八类用途）、02（正片边界）、03（首尾复核）、04（桌面原路径登记）、05（核验缓存与代理）均已合并。

本文把三类证据分开记录：

1. **可控服务测试**：证明系统契约、落库、消费关系和失败边界，不证明真实模型识别质量。
2. **真实模型评估**：**未执行**，等待用户明确授权和代表性实拍素材。
3. **人工观感验收**：**未执行**，需要用户逐条核对真实入出点与成片效果。

## 可控服务完整主线

新增 `scripts/live-mixcut-material-flow-acceptance.test.ts`。使用真实临时数据根、真实 SQLite、真实 FFmpeg／FFprobe 媒体、真实 Web 与桌面回环路由；画面、文本归类和原声识别使用可控替身并记录调用次数。没有调用真实收费模型，没有使用 TDY236、PS866 或其他正式任务数据。

```sh
node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-flow-acceptance.test.ts
```

结果：

```text
PASS live-mixcut-material-flow-acceptance.test.ts 19s
1/1 通过
```

### 实际跑过的主线

| 环节 | 实际执行与断言 |
| --- | --- |
| 桌面原路径登记 | 桌面密钥路由登记真实可解码 `>256 MiB` H.264 视频；取得稳定素材身份、软件编号 `M1` 和批次绑定；回执不含绝对路径 |
| 原片不变 | 登记前后源文件 SHA-256 相同，`size`／`mtimeMs` 相同，源目录逐文件清单相同；数据根下没有生成托管副本 |
| 同内容多来源 | 备份目录中的同内容副本复用同一素材身份并追加来源 |
| 同名不同内容 | 不同目录下同名但内容不同的文件分别保留素材身份，共用旧编号 `G8` |
| 显式分析 | 七条素材各调用一次可控画面模型；八类用途（含 `atmosphere_opening`）与正片边界落库 |
| 首尾复核 | 初判整段的大文件与首尾有原声口令的素材各触发一次可控复核；复核前后边界和依据保存 |
| 原声引用 | 带 AAC 音轨的口播素材调用一次可控原声替身；原声引用按实际说话前后各 0.2 秒落库 |
| 缓存补归类 | 把一条归类降为 `folders/1` 后显式分析只调用一次文字归类替身，不重新抽帧、不重复看画面 |
| 八类浏览 | 八个文件夹逐一通过真实路由读取；`all` 按素材身份去重计数，跨文件夹素材只算一次 |
| 人工纠错 | 真实 PATCH 路由改用途、人工清空并进入未分类；人工来源为 `manual` |
| 写文案／配镜输入 | `readViralMaterialCatalog` 和写文案快照都能读到 `atmosphere_opening`，同素材多用途不拆成多个候选 |
| 人工优先 | 人工用途、人工说明、人工有效片段在删除分析后重新分析仍保持不变 |
| 零隐式调用 | 升级检查、刷新索引、浏览文件夹、读取资料视图、修改分类、预览均不调用画面／文本／原声模型 |
| 缺口补跑 | 无缺口时显式分析为 0 次调用；只有缺口素材才调用 |
| 停止续跑 | 取消运行中的分析后，迟到结果不落库；续跑只补被停止的那一条 |
| 直放与代理 | 可直放 MP4 返回 `206` 和 `X-Preview-Source: original`；`.mov` 原片生成受控代理并返回 `206`／`proxy` |
| 受控缓存 | 代理文件位于 `<dataRoot>/storage/live-mixcut/cache/previews/...`，原片目录清单不变，原片哈希不变 |
| 正式来源 | 素材来源表只有 `linked`，代理不进入来源表；正式候选核验返回 `linked` 原片 |
| 离线与重新定位 | 原片移走后资料视图明确 `offline`；同内容重新定位恢复健康；不同内容返回 `409` |
| 生成快照 | 快照冻结人工有效片段；排时间素材只取有效片段 |
| 排时间边界 | 公式镜头、缺号替代、配音溢出补镜、片尾镜头全部落在各自有效片段内；动作完成 `+0.5` 秒被夹在正片终点内 |
| 重启回读 | 关闭并重新打开数据库后，编号、同内容多来源、用途、人工说明、人工区间、复核边界和原声引用仍可读 |

### 大文件与源文件证据

测试在运行时生成一条 1280×720、30 fps、8 秒、`-qp 0` 带噪声的真实 H.264 MP4，并断言文件大小严格大于 `256 MiB`。本次实际生成：

```text
大文件 388.7 MiB
sha256=b30ccbe168dec60314c554c8e17c2a207c342d8ccbb9c3f58ce9c1069363653f
```

测试记录并使用：

- 原片 SHA-256（登记前后相同）；
- `lstat` 的 `size` 与 `mtimeMs`（登记前后相同）；
- 源目录递归文件清单与大小（登记前后相同，目录内只有这一条原片）；
- 数据根 `storage/live-mixcut/media/<projectId>` 不存在，证明没有托管复制。

### Range、核验与代理证据

- 可直放 MP4：`bytes=0-99` 返回 `206`、`Content-Range: bytes 0-99/<size>`、`Content-Length: 100`、`X-Preview-Source: original`。
- 需要代理的 `.mov`：预览返回 `200`／`proxy`／`ready`；验证生成的代理可 `Range` 返回 `206`。本次实际缓存路径：

```text
storage/live-mixcut/cache/previews/6f8991be199c8f9f/
  58f1452e794a3522ef6bb90c0d792bdf53181969d4b4f5049ce97a040d180e5c-asset-preview-h264-720p-v1.mp4
```

- 本轮实际观察：直放 `Range=206/original`，代理 `Range=206/proxy`。
- 代理路径经 `previewProxyAbsolutePath` 反查，确认在数据根受控缓存内，且 `path.relative(mediaRoot, proxyPath)` 指向原片目录之外。
- 代理生成前后原片 SHA-256、原片目录清单不变。
- `listAssetSources` 中只有 `linked` 来源，没有 `cache/previews` 路径；`verifyFormulaCandidate` 从健康 `linked` 原片返回候选。

### 重启回读

测试在主线末尾执行 `closeDb()` 并用同一数据根重新打开数据库，断言：

- 原路径素材编号仍为 `G1`；
- 同内容多来源候选仍为 2 个来源；
- 人工用途仍为 `atmosphere_opening`；
- 人工说明仍为「人工确认的氛围开头说明」；
- 人工有效片段仍为 `500000–2500000` 微秒；
- 大文件边界仍为 `reviewed_entire`；
- 口播原声引用文本仍为「这款真舒服」。

## 升级兼容（v17 → 当前）

同一测试在独立旧库上先写入 v17 数据，再通过生产 `checkBatchProductionReadiness` 升级到 v18：

- 旧用途：`atmosphere_ending` 原样保留，没有批量复制成 `atmosphere_opening`；
- 旧归类方法 `folders/1` 保留，显式分析时仍算缺口；
- 旧画面分析方法 `action-frames/1` 只作说明和缓存观察，`analysis.legacy === true`、有效片段 `0/0`，生成前缺口检查仍把它当作未完成；
- 旧人工说明、平台限制、人工有效片段、原声引用和运行记录完整可读；
- 旧冻结生成请求逐字回读，不合并今天的新用途或新边界；没有结构化快照时继续走旧兼容读法；
- 升级没有改写旧原片内容。

升级后 `readLiveMixcutAppliedVersions` 包含 v18；旧身份、绑定、编号、来源、运行记录和冻结快照均可读。

## 相关回归与静态检查

```sh
node scripts/live-mixcut-port/run-tests.mjs \
  scripts/live-mixcut-effective-boundary.test.ts \
  scripts/live-mixcut-boundary-review.test.ts \
  scripts/live-mixcut-material-analysis.test.ts \
  scripts/live-mixcut-material-atmosphere-opening.test.ts \
  scripts/live-mixcut-material-auto-classify.test.ts \
  scripts/live-mixcut-material-folders.test.ts \
  scripts/live-mixcut-material-view.test.ts \
  scripts/live-mixcut-material-details.test.ts \
  scripts/live-mixcut-material-bindings.test.ts \
  scripts/live-mixcut-material-drop.test.ts \
  scripts/live-mixcut-material-bulk-undo.test.ts \
  scripts/live-mixcut-script-handoff.test.ts \
  scripts/live-mixcut-source-speech.test.ts \
  scripts/live-mixcut-original-speech-reference.test.ts \
  scripts/live-mixcut-material-speech.test.ts \
  scripts/live-mixcut-scheduling.test.ts \
  scripts/live-mixcut-generation-material-snapshot.test.ts \
  scripts/live-mixcut-migration-compatibility.test.ts \
  scripts/live-mixcut-media-lifecycle.test.ts \
  scripts/live-mixcut-linked-preview-verification.test.ts \
  scripts/live-mixcut-desktop-linked-import.test.ts
```

结果：`19/21 通过`。

通过的实际文件：

```text
effective-boundary 16s
boundary-review 43s
material-analysis 23s
material-atmosphere-opening 4s
material-auto-classify 52s
material-folders 13s
material-view 7s
material-details 14s
material-bindings 5s
material-drop 0s
material-bulk-undo 9s
script-handoff 11s
source-speech 6s
material-speech 26s
scheduling 2s
generation-material-snapshot 24s
migration-compatibility 10s
linked-preview-verification 15s
desktop-linked-import 13s
```

另有 `original-filename-import` 通过（7s）。

三个失败与票 06 无关，并已在集成分支 tip `92f80b7` 原样复现；其中并发测试单独运行，未包含在上面的 21 项批次里：

| 测试 | 结果 | 判断 |
| --- | --- | --- |
| `live-mixcut-material-analysis-concurrency.test.ts` | `3 !== 4` | 已知基线失败：Windows 慢机并发模型调用重叠不足；放宽窗口会超过 240 秒上限，不为了变绿改弱断言 |
| `live-mixcut-original-speech-reference.test.ts` | 已通过 | 集成分支后续已同步 v18 迁移断言；本轮重跑通过 |
| `live-mixcut-media-lifecycle.test.ts` | `audio probe child was not registered` | 集成分支基线失败：测试依赖 Unix shell 包装脚本，在当前 Windows 环境无法登记子进程；不是本次新增失败 |

静态检查：

```sh
npm run typecheck          # 通过
npm run lint               # 0 error，15 条既有 warning
npm run build:desktop      # 通过
```

## 双轴审查修正（2026-11-14）

本轮在 `spec/review-fixes` 上修正双轴代码审查发现的问题，不改变已确认的规格方向。

### 修正内容

- **声音证据**：首尾复核只有模型明确返回 `audioUsed: true` 时才记 `usedAudioEvidence=true`；字段缺失或非 `true` 一律为 `false`，不再默认使用声音证据。
- **复核触发**：首尾出现正常台词不再触发复核；只有口令/打板类词（如 cut、好、停、OK、开始、结束、再来、卡了）或 `cleanSourceSpeech` 的 `removedHead`／`removedTail` 出现时才触发。首尾可疑正则补充「走出画面、离开画面、镜头下移、摇镜、曝光、虚焦、遮挡、调整、等待、撤离」。初判整段、边界缺失/非法和抽帧过疏仍触发。
- **复核窗口**：初判是合法部分区间（含 `reviewed_partial`）时，开头窗口围绕初判 `startUs`、结尾窗口围绕初判 `endUs`，各最长 5 秒、各 12 张、不重叠并夹在文件内；初判整段/未完成/缺失时才看文件首尾。提示词仍使用「开头/结尾候选窗口」标签，并说明窗口围绕初判起止。
- **分析核验缓存**：`verifyFormulaCandidate` 新增默认严格的 `fast` 选项。分析画面和原声识别在来源 `health='healthy'` 且当前 stat 与 `lastVerifiedIdentityJson` 完全一致时跳过整文件 Hash，仍做 ffprobe 和最终文件身份复核；身份缺失/不一致/非 healthy 自动回退严格路径。正式生成、人工区间、素材详情、手动台词仍走严格路径。fast 与 strict 的缓存键分开，严格调用不会复用快速结论。
- **代理状态**：`PreviewProxyStatus` 新增 `pending`；需要代理、尚未生成、无失败、无活动租约、无在飞任务时如实返回 `pending`，不再伪装成 `generating`。内部 `publishStatus` 改名为 `clearProxyFailure`，行为不变。
- **桌面导入超时/取消**：桌面主进程为每次导入保存 `AbortController`，逐条登记默认 10 分钟超时，`fetch` 传入 `signal`。新增 `cancelLinkedImport(requestId)` 桥接/IPC；渲染进程导入中显示「停止本次导入」，取消后当前条和剩余条标记为「已停止」，已成功条目保留。请求超时/取消/失败都映射成安全中文回执，不含绝对路径。
- **回环路由复用**：`import-linked` 与 `relocate-linked` 共用 `readBoundedDesktopJson`、`parseDesktopAbsolutePath`、同源校验和 `safeLinkedDisplayName`，删除自造请求体读取、绝对路径解析和第三份 basename 清洗。
- **文档与注释**：ADR-0006 增加可追踪验收文档链接并标注 `.scratch` 为不随仓库提交；修正「可用区间」旧称和陈旧票号注释。

### 本轮测试

```sh
node scripts/live-mixcut-port/run-tests.mjs \
  scripts/live-mixcut-boundary-review.test.ts \
  scripts/live-mixcut-linked-preview-verification.test.ts \
  scripts/live-mixcut-desktop-linked-import.test.ts \
  scripts/live-mixcut-material-flow-acceptance.test.ts \
  scripts/live-mixcut-effective-boundary.test.ts \
  scripts/live-mixcut-material-analysis.test.ts \
  scripts/live-mixcut-material-view.test.ts \
  scripts/live-mixcut-scheduling.test.ts \
  scripts/live-mixcut-original-speech-reference.test.ts
```

结果：全部通过。

```text
boundary-review              PASS 55s
linked-preview-verification  PASS 30s
desktop-linked-import        PASS 38s
material-flow-acceptance     PASS 42s
effective-boundary           PASS 30s
material-analysis            PASS 44s
material-view                PASS 11s
scheduling                   PASS 11s
original-speech-reference    PASS 80s
```

新增/更新的断言覆盖：

- 正常台词「好舒服」不触发复核，口令和清洗事实中的口令会触发；
- 中段合法部分区间的复核窗口覆盖初判起止，而不是文件首尾；
- 模型缺失 `audioUsed` 时不记声音证据，显式 `true` 才记；
- 分析核验身份一致时 0 次整文件 Hash，身份缺失/变化/非健康时回退完整核验，strict 仍做完整 Hash；
- 未生成代理在无失败/租约/在飞任务时返回 `pending`；
- 桌面逐条登记的超时、取消当前条、取消后剩余条不再发起、已成功条目保留、回执不含绝对路径。

静态检查：

```sh
npm run typecheck          # 通过
npm run lint               # 0 error，15 条既有 warning
npm run build:desktop      # 通过
```

### 已知限制（本轮未改）

- **代理仍按需等待**：预览 GET 内仍会按需生成代理并在请求内等待，通过 `X-Preview-Source`／`X-Preview-Proxy-Status` 和失败 503 如实表达状态；本轮只修正状态查询的 `pending`，不新增后台任务队列。
- **浏览时刷新来源健康**：资料视图读取前仍会刷新来源健康，以便离线/变化提示；已使用 stat 快速路径，身份一致时不重复整文件 Hash。
- **文件回来后恢复健康**：`verifyAssetSources` 在身份一致时恢复 `healthy` 的行为保持不变。
- **v17 旧方法分析**：旧方法没有 `boundary`，显式重分析时仍会重新看画面补边界，无法只靠文字补齐。
- **口播纯画面缺口**：口播当纯画面使用且 `boundary` 为 `incomplete` 时，缺口提示仍不完整；记录为已知限制，未在本轮扩展。
- **真实模型/GUI/正式导出未验证**：真实收费模型小样本、真实桌面 GUI 的导入/停止/重新定位点击流程、正式渲染和导出仍需用户授权与代表性实拍素材，不能用本轮可控服务测试代替。

## 真实模型小样本评估（2026-11-14，用户已授权）

用户明确允许“用真实样本跑测试”后执行小样本评估；没有整批重跑 121 条素材，没有修改 TDY236 正式库或原片。

- **模型**：`GPT-5-6-Luna-Standard`（供应商 `gpt`，公司运行方式，经本机 LiteLLM `127.0.0.1:4001`，视觉图片经受控 COS 传输）。
- **素材**：TDY236 的 6 条真实原片，只读链接到临时资料集合（临时 SQLite 副本），正式数据根 `I:/LiveMixcutData` 未写入。
- **原声**：复用正式库里同一识别服务的词级缓存，没有新增原声识别调用；因此本次只评估视觉边界与口令作为辅助证据的消费方式。
- **调用量**：6 个样本各 1 次全片观察 + 1 次首尾复核，共 12 次视觉调用；M8 另有 1 次冒烟复跑（2 次）。没有调用文本归类或 ASR。
- **结果文件**：`docs/verification/material-usage-effective-ranges/real-model-results.json`（已去除本机绝对路径）。

| 样本 | 时长 | 旧方法（action-frames/1） | 本次边界 | 复核 / 依据 | 人工目视抽查 |
| --- | --- | --- | --- | --- | --- |
| M1 正常产品展示 | 7.29s | 0–7.29 整段 | `reviewed_entire` 0–7.29s | 首尾均为正式推近展示；`usedAudioEvidence=false` | 整段正式内容，符合 |
| M8 开头门框遮挡 | 9.43s | 0–9.43 整段（误判） | `reviewed_partial` **3.00–9.43s** | 图1–6 门框遮挡，图7 起正式构图建立；复核确认收紧 | 0.5s 左半幅门框遮挡，3.0s 起画面完整可用（见 `m8-0.5s-door-occlusion.jpg` / `m8-3.0s-formal-start.jpg`），**修复正确** |
| M56 持续人物状态 | 6.37s | 0–6.37 整段 | `reviewed_entire` 0–6.37s | 全程正式体验状态，尾部无离场/松懈 | 整段正式内容，符合 |
| M52 按压回弹离散动作 | 9.33s | 1.0–9.33 | `reviewed_partial` 0–**8.13s** | 图21 手指抬起、手部离画，正式演示退出 | 8.0s 手指仍按压，8.5s 手已离画（见 `m52-8.0s-action-end.jpg` / `m52-8.5s-hand-exit.jpg`），**尾部收紧正确** |
| M104 搬运摆放 | 8.84s | 离散动作 0–3.13 | `reviewed_entire` 0–8.84s | 模型认为离开后回来调整仍属正式产品展示 | 5.0s 人物已离开画面、只剩椅子（见 `m104-5.0s-actor-left.jpg`）；是否应在此结束**需人工确认**，属可能漏收紧 |
| M54 扶手体验 + 尾部口令 | 3.90s | 离散动作 1.0–3.90 | `reviewed_entire` 0–3.90s | 尾部原声为“卡，转下一节”（3.11–3.90s），但画面仍保持正式体验状态，模型未按单关键词裁切 | 3.0s 手臂仍在扶手上、画面正式（见 `m54-3.0s-tail-cue-still-valid.jpg`）；整段是否成立**需人工确认**，符合“口令只作辅助”的设计 |

补充观察：

- 用途：M1/M8/M56 得到 `atmosphere_opening`，M52 得到 `selling_process`，M104 得到 `selling_process + atmosphere_ending`，M54 得到 `selling_process + experience_process`；新词表在真实画面上生效。
- 声音证据：6 条全部 `usedAudioEvidence=false`；M54/M104 虽有首尾口令，模型没有在画面未退出正片时裁切，符合规格。没有虚构口令。
- 误判/漏判候选：M104 的“人物离画后仍整段有效”、M54 的“尾部口令但整段有效”需要剪辑师确认；M52 的 0 起点（手尚未按下，但坐垫已是正式展示画面）可接受。
- 旧方法 103 条整段有效的问题在 M8 上得到直接修复；M1/M56 证明没有把规则修成固定掐头去尾。M52 证明尾部收紧有效。
- **用户确认（2026-11-14）**：按当前结果接受六条边界；M104 的整段有效和 M54 的“口令但整段有效”不调整。人工修正 0 条。小样本整段有效比例 4/6（M1、M56、M104、M54），收紧 2/6（M8、M52）。
- **后续**：用户已授权新建 TDY236 补跑批次，对现有 121 条素材按新方法补跑，并在工作台逐条验收。补跑批次：`20261115-B店-TDY236-实拍混剪-PUIKIN-正片边界补跑`（batchId `be70418e-36a6-431e-a5b2-d262cba66b42`，121 条绑定，旧批次无人工覆盖可继承）。分析于 2026-11-15 启动并完成（21 分 07 秒）；运行状态和逐条结果以工作台为准。本记录不预设用户验收结论，也不宣称整批真实识别质量通过。

### 121 条补跑结果（2026-11-15）

- 运行：`completed`，121/121 成功，0 失败；全片观察 121、首尾复核 119、原声补识别 1、归类 121（空用途 1、词表外 0、失败 0）。
- 边界状态：`reviewed_entire` 92、`reviewed_partial` 27、`partial`（初判合法但未触发复核）2。
- 裁剪分布：只裁开头 9 条、只裁结尾 19 条、首尾都裁 1 条；其余 92 条整段有效。
- 用途分布：`atmosphere_opening` 102、`atmosphere_ending` 63、`selling_process` 56、`experience_process` 52；`hook_opening`／`pain_opening`／`speech_opening`／`promo_ending` 为 0。零用途 1 条（M46，`empty`，允许）。
- 声音证据：`usedAudioEvidence=true` 0 条；本批边界全部由画面证据成立。首尾口令作为上下文提供了，但模型没有在画面未退出正片时按关键词裁切。
- 未复核的 2 条：M88（8.19s，0–7.13s，结尾“镜头明显下移并偏离”）、M91（13.49s，0.60–12.15s，结尾“快速转向并明显模糊”）。两条均为合法 partial，触发词未被当前可疑正则命中，因此只保存初判依据、未做局部复核；工作台会显示“部分有效（未复核）”。
- 重点抽查建议：`atmosphere_opening` 102/121 偏多，请确认是否存在把普通产品展示/使用状态过度归入氛围开头；M23/M85 等尾部收紧 3 秒以上；M8 类开头遮挡；M106/M64 等开头后移；M46 零用途。
- 结果文件：`docs/verification/material-usage-effective-ranges/rerun-result.json`、`rerun-summary.json`（逐条边界、依据、用途、复核状态；已去除本机绝对路径）。

## 现场拍摄约定（2026-11-14 确认）

推荐的拍摄习惯，目的是让声音和画面同时给出正片边界，减少调机位、遮挡和收尾口令混入有效片段：

1. **开头**：先让机位和构图稳定，再说“3、2、1、开始／action”，说完留半拍再进入正式表演或正式运镜。不要一边说开始一边还在找构图或挡门框——这些前段仍会被排除（M8：0.5 秒门框遮挡，3.0 秒起画面可用）。
2. **结尾**：说完“cut／好”后不要立刻停录；让演员明显松懈、看场外或离画，镜头再停／撤约 0.5～1 秒。口令 + 画面退出同时出现，边界最干净。
3. **不要只喊口令不改变画面**：M54 尾部说了“卡，转下一节”，但画面仍保持正式体验姿势，系统保留了整段——单个关键词不能替代画面判断，否则正常台词里的“好舒服”也会被误剪。
4. **不要在正片中间喊口令**：口令只在首尾候选窗口里参考，中间的“好”“可以”不作为裁切依据。
5. **没有 ASR 也能用**：系统会记 `usedAudioEvidence=false`，只按画面完成可确定的边界；口令是加分项，不是必需项。

一句话：**“321 开始 → 稳定入正片 → 表演／运镜 → 说 cut → 明显松懈／离画 → 再停录”** 是最省事的拍法；系统仍以正式拍摄画面为准，不机械按关键词裁切。

原始帧证据在 `docs/verification/material-usage-effective-ranges/`：`m8-0.5s-door-occlusion.jpg`、`m8-3.0s-formal-start.jpg`、`m52-8.0s-action-end.jpg`、`m52-8.5s-hand-exit.jpg`、`m104-5.0s-actor-left.jpg`、`m54-3.0s-tail-cue-still-valid.jpg`。

## 人工观感与原生 GUI（未验证）

- **未验证**：真实桌面 GUI 中原生选择器、「选择视频」「选择文件夹」、逐条导入进度、导入中的「停止本次导入」和重新定位入口的点击流程。本记录只验证了桌面密钥路由、桥接契约、桌面编译、真实文件登记，以及逐条超时/取消的纯契约执行层。
- **未验证**：真实浏览器播放 HEVC／10bit 原片；本记录使用可直放 MP4 和需要代理的 `.mov` 合成媒体。
- **未验证**：数 GiB 相机原片；本记录使用真实可解码的 `>256 MiB` 文件。
- **未验证**：真实正式渲染／导出使用原片。本记录验证了生成快照、排时间取段和正式候选来源解析均为 `linked` 原片，没有执行真实出片。
- **未验证**：macOS、Linux 等其他平台。
- **未验证**：正式任务补跑、正式导出和部署。默认验收没有停止用户正在运行的桌面应用。

## 生产构建

```sh
npm run setup:packaging
# 包装运行时已安装（HyperFrames 0.8.134 / Chrome 152.0.7977.30）

npm run build
# ✓ Compiled successfully in 10.5s
# ✓ Finished TypeScript in 23.2s
# ✓ Generating static pages (18/18)
# Standalone static assets synced.
# EXIT: 0
```

最终状态：完整生产构建通过，`.next/standalone/server.js` 与 standalone 静态资源均已生成。构建过程中 Turbopack 报告 1 条既有 NFT 追踪 warning（`./next.config.ts` ← `lib/live-mixcut/media-catalog.ts` ← 桌面导入路由），不影响编译或产物发布；它不是本票新增。

本验收没有执行正式导出、部署或停止用户正在运行的桌面应用。
