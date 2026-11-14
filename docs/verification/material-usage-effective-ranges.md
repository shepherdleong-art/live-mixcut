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
| `live-mixcut-original-speech-reference.test.ts` | `18 !== 17` | 集成分支基线失败：票 01 已追加 v18，但这个旧测试仍断言最新迁移为 v17；属于跨票测试未同步，票 06 未改它 |
| `live-mixcut-media-lifecycle.test.ts` | `audio probe child was not registered` | 集成分支基线失败：测试依赖 Unix shell 包装脚本，在当前 Windows 环境无法登记子进程；不是本次新增失败 |

静态检查：

```sh
npm run typecheck          # 通过
npm run lint               # 0 error，15 条既有 warning
npm run build:desktop      # 通过
```

## 真实模型评估（未执行，等待授权）

以下项目保持未勾选：

- 真实收费模型小样本；
- M1 类正常产品展示、M8 类开头遮挡、M56 类持续人物状态、离散动作、正片后喊 cut／好并撤镜的逐条入出点记录；
- 用户对样本边界的确认；
- 真实模型误判、漏判、全片有效比例和人工修正统计。

建议样本清单（执行前需要用户明确授权并提供代表性实拍素材）：

1. M1 类：整段都是正式产品展示，用于确认允许整段有效。
2. M8 类：推镜从 0 秒开始但前段门框／手部遮挡，用于确认起点后移且动作打点仍保留。
3. M56 类：人物持续坐着看手机，全程正式内容，用于确认不强制裁短。
4. 离散动作：关键动作前有走来、等待、倒数，用于确认旧取段规则不回流。
5. 正片完成后退场：喊 cut／好、演员松懈、看向场外、撤镜、抖动，用于确认终点不越过正片。
6. 无音轨或未配置 ASR 的素材，用于确认视觉边界照常完成且 `usedAudioEvidence=false`。

真实模型调用必须另行取得明确授权；样本边界经用户确认前，不整批重跑现有 121 条素材，不宣称真实识别质量通过。

## 人工观感与原生 GUI（未验证）

- **未验证**：真实桌面 GUI 中原生选择器、「选择视频」「选择文件夹」、逐条导入进度和重新定位入口的点击流程。本记录只验证了桌面密钥路由、桥接契约、桌面编译和真实文件登记。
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
