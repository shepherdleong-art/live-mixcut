# 真实素材对照实验台（工单 01）

离线语音识别横评（离线模型 A 含字级对齐 vs FireRedASR2 vs 现行在线识别）+ 本机有效片段检测横评。

**这是一套独立的测量脚本，不替换任何生产行为。** 它不改 `lib/`、`app/`、`components/` 里的业务逻辑，
不改 ADR-0009，不改默认语音识别配置，也不写生产数据根。原片目录全程只读。

- 工单：[`.scratch/workbench-lean-and-100x/issues/01-offline-asr-and-local-boundary-benchmark.md`](../../.scratch/workbench-lean-and-100x/issues/01-offline-asr-and-local-boundary-benchmark.md)
- 总规格：`.scratch/workbench-lean-and-100x/spec.md` 第 5 节、Testing Decisions 第 5 条
- 现行事实标准：[ADR-0009](../../docs/adr/0009-有效片段按人工-口播-口令与Luna复核事实.md)（只读）

## 1. 依赖

全部使用仓库已有依赖，**不需要 `npm install`，不新增任何 npm 包**：

| 用途 | 来源 |
| --- | --- |
| 抽帧 / 抽音频 / 探针 | `ffmpeg-static`、`ffprobe-static`（`lib/media.mjs`） |
| 在线语音识别 | 生产适配器 `lib/media-core/adapters/volc-asr.ts` |
| 现场口令词表 | 生产实现 `lib/media-core/effective-boundary-policy.ts` 的 `readBoundaryFilmingCommands` |
| 文本归一 | 生产实现 `lib/media-core/adapters/alignment.ts` 的 `speechContent` |
| 现行 AI 边界基线 | 生产适配器 `lib/media-core/adapters/video-analysis.ts`（只读复用） |
| 离线 ASR | `experiments/offline-benchmark/offline/run_asr.py`（由并行子代理实现，本目录**不写不改**） |
| 离线解释器 | 默认 `I:\asr-bench-venv\Scripts\python.exe`，可用 `--offline-python` 或 `OFFLINE_BENCHMARK_PYTHON` 覆盖 |

仓库外路径都遵循「环境变量优先，默认值不变」：

| 环境变量 | 作用 | 默认值 |
| --- | --- | --- |
| `OFFLINE_BENCHMARK_SHARED_DIR` | 离线模型实现方写入的共享结果目录（自动发现引擎） | `I:\offline-benchmark-results\raw\offline` |
| `OFFLINE_BENCHMARK_PYTHON` | 离线 ASR 解释器 | `I:\asr-bench-venv\Scripts\python.exe` |
| `ASR_BENCH_RESULT_ROOT` | `offline/run_batch.py` 的结果根 | `I:\offline-benchmark-results` |
| `FFMPEG_BIN` | `offline/run_batch.py` 抽音频用的 ffmpeg | 仓库内 `ffmpeg-static` |

> 优先级：命令行 `--offline-python` > 环境变量 > 默认值。换盘或换机时只设环境变量即可，不用改代码。

密钥只从 `%APPDATA%\LiveMixcut\.env.local` **只读**加载，绝不写进任何提交物、日志或报告。

### 离线引擎与结果复用

| 逻辑键 | 真实引擎目录 | 模型 | 字级时间 |
| --- | --- | --- | --- |
| `engine-a` | `qwen3-asr` | `qwen3-asr-0.6B` + `qwen3-forcedaligner-0.6B`（bf16） | 24/24 有 |
| `fireredasr2` | `fireredasr2` | `FireRedASR2-AED`（fp32，CTC `forced_align`） | 21/24 有（G01/G02/P08 无语音输出） |

- 逻辑键固定为 `engine-a` / `fireredasr2`；真实目录名从共享目录
  `I:\offline-benchmark-results\raw\offline\` **自动发现**（跳过 `_logs` 之类非引擎目录），
  因此换模型名不用改代码，改目录名即可。
- 结果复用顺序：**自己的** `outputs/.../raw/offline/<engine>/<编号>.json` 优先，
  缺失才读共享目录。加 `--force-offline` 才会重跑模型。
- 引擎级事实（模型变体、冷启动口径、RTF、显存峰值、模型体积）取自共享目录的
  `_summary.json`；逐条耗时来自每条样本的 JSON。
- 本轮只跑 **0.6B** 变体，**1.7B 未测**；FireRedASR2 只做 AED 解码、**不做标点恢复**，
  这会系统性压低「孤立成句」的口令命中率 —— 报告第 5 节有专门说明。

## 2. 快速开始

```powershell
# 0) 纯逻辑测试（不需要任何素材）
node scripts/live-mixcut-port/run-tests.mjs scripts/offline-benchmark-text.test.ts scripts/offline-benchmark-boundary.test.ts

# 1) 生成样本清单（ffprobe 实测时长/分辨率/帧率/编码/音轨 + 内容指纹）
node experiments/offline-benchmark/manifest.mjs

# 2) 预热 64×64 / 10 fps 帧统计缓存（4K 解码较慢，可复用）
node experiments/offline-benchmark/local-boundary/warm.mjs

# 3) 端到端跑一遍（草案标注，非人工冻结）
node experiments/offline-benchmark/run-benchmark.mjs --provisional

# 4) 剪辑师听写 + 看片标注后冻结（只能由人执行）
node experiments/offline-benchmark/freeze.mjs --check
node experiments/offline-benchmark/freeze.mjs --confirm-human --reviewer "<姓名>"

# 5) 用冻结标注重跑评分与报告
node experiments/offline-benchmark/run-benchmark.mjs
```

常用参数：

| 参数 | 作用 |
| --- | --- |
| `--provisional` | 没有 `frozen.json` 时允许降级出报告（首行印草案警告） |
| `--force` | 所有阶段重跑 |
| `--force-online` / `--force-offline` / `--force-local` / `--force-ai` | 只强制某一阶段重跑 |
| `--skip-online` / `--skip-offline` / `--skip-local` / `--skip-ai` | 跳过某阶段（记缺测） |
| `--only G01,V01` | 只跑指定样本 |
| `--offline-python <path>` | 覆盖离线解释器 |
| `--ai-timebox-ms 240000` | 单条 AI 基线时间盒 |

## 3. 目录

```
experiments/offline-benchmark/
  README.md                  本文件
  manifest.mjs               扫描 24 条样本 → manifest.json
  freeze.mjs                 标注冻结（只能由人执行）
  run-benchmark.mjs          编排：清单 → 抽音频 → 在线/离线 ASR → 本机边界 → AI 基线 → 评分 → SRT → 报告
  annotations/
    schema.md                标注文件格式（人工听写、整句头尾、口令时间、逐端有效片段）
    thresholds.json          数值门槛（preset 预设值 + status: frozen/pending）
  lib/
    paths.mjs                路径与外部工具位置
    guard.mjs                只读素材目录守卫
    samples.mjs              24 条固定样本集 + 专词表
    media.mjs                ffmpeg/ffprobe 封装（探针、抽 wav、抽帧、灰度帧序列）
    normalize.mjs            文本归一、token 化、专词/数字差错
    cer.mjs                  字错率与编辑操作对齐
    commands.mjs             现场口令定位与命中统计（复用生产词表）
    boundary.mjs             边界有方向偏差、绝对误差分布、直出/复核/错误直出分类
    thresholds.mjs           门槛机械判定与汇总
    annotation-schema.mjs    标注结构校验
    report.mjs               中文报告渲染
    srt.mjs                  SRT 生成
    online-asr.mjs           现行在线识别（只读 .env.local）
    offline-asr.mjs          离线 ASR 契约调用（自己 outputs 优先，缺失读共享目录）
    ai-baseline.mjs          现行 AI 边界基线编排
    ai-baseline-probe.mjs    现行 AI 边界基线子进程（只读复用生产代码）
    alias-hook.mjs           给裸 node 补上 `@/` 与无扩展名解析（只用于实验）
    production-env.mjs       只读注入 .env.local 的键名白名单
  local-boundary/
    metrics.mjs              逐帧/逐对统计（亮度、黑场、拉普拉斯方差、8×8 块变化）
    detect.mjs               稳态/清晰度/遮挡突变 + 口令 → 连续有效片段
    index.mjs                单条素材入口
    cache.mjs                帧统计缓存
    warm.mjs                 统计缓存预热 CLI
  report/
    template.md              报告模板（中文、逐条可核对）

outputs/verification/01-offline-benchmark/      ← 被 .gitignore 忽略，不进版本库
  manifest.json                                  24 条实测清单
  raw/online/<编号>.json                          在线识别原始结果
  raw/offline/<engine>/<编号>.json                离线识别原始结果
  raw/local-boundary/<编号>.json                  本机边界原始结果
  raw/ai-boundary/<编号>.json                     现行 AI 边界基线原始结果
  annotations/draft.json                          自动生成的草稿
  annotations/frozen.json                         人工冻结结果（只能由 freeze.mjs 写出）
  srt/<engine>-<编号>.srt                          V01–V06 挂片核对字幕
  report.md                                       中文报告
  run-log.md                                      运行日志
  scoring.json                                    全部原始评分数字
  work/                                           抽出的 wav、帧统计缓存、AI 隔离数据根（中间产物）
```

## 4. 计分口径

### 4.1 字错率

**字错率 =（插入 + 删除 + 替换）÷ 参考字数**，全流程按 `lib/normalize.mjs` 的 token 口径计数：

- 归一化直接复用生产 `speechContent`：NFKC 全半角统一、去表情、去句读与空白、字母小写，
  数字之间的小数点/正负号/百分号保留含义（`1,234` 不会被拆成两个数字）。
- token：**汉字逐字**；**拉丁字母串、数字串各算 1 个**（`OK` 是 1 个 token，不是 2 个；`1.8m` 是 2 个）。
- 无正式口播的样本字错率记**不适用**，单列「误识别字数」。方案不可用（缺测 / 无人声）时也记
  **不适用**而不是 100% —— 没有输出不等于全错。
- **专词差错**与**数字差错**另列，按出现顺序做最长公共子序列匹配。
- 数字口径：阿拉伯数字规范化数值（`1,234` → `1234`）；纯单字中文数字逐字映射成阿拉伯数字
  （`一米五` = `1`+`5`），所以「计划写 1米5、识别输出 一米五」**不算**数字差错；含量词单位的
  概数（`七八千`）保留字面，不猜成 78000；紧跟「别 / 不」的量词串（`千万别`）是副词，不算数字片段。

参考文本在草案模式下用工单表列的**计划口播台词**（拍摄资料），不是剪辑师听写。
报告里明确标注这一点：字错率是「相对计划台词」的偏差，包含「实际拍摄改了词」的可能。

### 4.2 口播整句头尾

只取**整句正式开口**与**整句说完**两个头尾时间点（V01–V06），算绝对误差 MAE；
句中单字不卡毫秒，改为跑完模型后把字幕挂回视频肉眼核对嘴型。

### 4.3 口令

复用生产 `readBoundaryFilmingCommands`（含「三二一开」「三二一来」「三二一走」「三秒走」
「OK」「卡」，以及同一条素材多次开拍时取最后一次开拍、配对之后第一条停拍）。

- 开拍命中：检测到的开拍口令结束处（= 入点基准）与人工口令结束处之差 ≤ 0.5 秒。
- 停拍命中：检测到的停拍口令开始处（= 出点基准）与人工口令开始处之差 ≤ 0.5 秒。
- 无口令端误报：人工记录该端没有口令，但检测出该端口令。

### 4.4 有效片段边界

- 有方向偏差 = 预测端点 − 人工端点；正数晚、负数早。
- 绝对误差分布分桶：≤0.10 秒 / 0.10–0.25 / 0.25–0.50 / 0.50–1.00 / >1.00 秒。
- **高置信度直出**：本机置信度分级为 `high`，不会再送复核。
- **转交复核**：分级为 `review`，需要辅助 AI 或人工兜底。
- **错误直出**：直出但该端绝对误差超出容差 —— 最严重的一类。
- 人工端点未定的样本单列计数，不混进误差分布。

## 5. 本机有效片段检测：算法与盲区

算法版本 `local-steady-visual/1`。用 ffmpeg 抽 **64×64 / 10 fps 灰度帧序列**（不落盘），计算：

- 逐帧**亮度**与**黑场比例**（遮挡 / 黑场 / 撤镜突变）；
- 逐帧**拉普拉斯方差**（清晰度；失焦/虚化整体下降）；
- 逐帧对的 **8×8 块平均绝对差**与**块变化占比**。
  这是区分**机位运动**与**主体运动**的关键：横移/摇镜/调机位让多数块同时变化，
  而三脚架固定机位里的主体大幅动作只改变少数局部块。仅用逐帧平均差会把
  P01「床上蹦跳」误判成运镜。

端点判定纪律：只有「与整段背景明显分离」的扰动段才允许切段，三条同时成立 ——
块变化占比 `p90 − p10 ≥ 0.25`、该段平均块变化占比 `≥ 整段中位数 + 0.20`、该段至少 2 帧。
不成立时按「整段可用」处理，并写进 `limitations`：**检测不到可靠扰动不等于已经确认整段可用，
只是没有画面证据支持裁切。**

分支优先级（与 ADR-0009 一致）：

1. **口播**（`speech_asr`）：首个正式词前 0.5 秒、末个正式词后 0.2 秒。
2. **现场口令**（`non_speech_commands` / `non_speech_mixed_commands`）：开拍口令结束处为入点、
   停拍口令开始处为出点，该端偏移为零。
3. **稳态视觉**（`non_speech_visual_inset`）：出点一律减 1 秒；入点仅当复核落到素材 0 秒边沿时加 1 秒。

**它只测量，不替换 ADR-0009。** 报告同时给出未内缩的 `rawRangeUs` 与可交付的 `finalRangeUs`。

已知盲区（报告里逐条列出，不藏）：

- 64×64 灰度 + 10 fps 无法区分「主体大幅动作」与「机位运动」；主体几乎占满画面的三脚架人像镜头
  仍可能被判为运镜（P01 / P05 是明确的检验样本）。
- 失焦只按拉普拉斯方差的**相对下降**判定，浅景深（背景虚化）会被算成低清晰度。
- 没有色调/曝光曲线信息，纯白过曝与纯黑遮挡只按亮度阈值区分。
- 手持长镜头整段都在动时，本算法给不出端点，只能交复核。

## 6. 现行辅助 AI 边界基线怎么跑

生产链路（`lib/media-core/adapters/video-analysis.ts`，方法 `boundary-frames/5` +
`material-visual-boundary/1`）访问公司供应商时经过 `@/lib/db`（SQLite）与无扩展名相对导入，
并要求「受控媒体传输」（COS）已配置。因此：

1. 用 SQLite 官方一致的 `VACUUM INTO` 把生产库快照到**隔离数据根** `outputs/.../work/ai-baseline-root/data/workbench.db`（源只读；**不复制** `-wal`/`-shm`）；
2. 用 `lib/alias-hook.mjs`（`module.registerHooks`）补上 `@/` 与无扩展名解析；
3. 注入 `.env.local` 的键名白名单（不打印任何值）；
4. 每条样本起一个子进程，带时间盒；失败只记缺测，不中断整批。
5. AI 基线的所有子进程都**同时**设置 `LIVE_MIXCUT_DATA_ROOT` 与 `CREATIVE_STUDIO_DATA_ROOT` 指向隔离数据根：生产 `lib/data-root.ts` 优先读前者，只设后者时父环境一旦带有前者就会解析回真实数据根。报告「运行环境」小节会打印生产代码实际解析到的目录，供复核。

**不改生产代码。** 跑不通时的后果写进报告：无法判断本机方法与现行 AI 的相对表现，
`localBoundary.relativeMaeVsAiUs` 判「证据不足」，即便绝对门槛全部通过也**不得**解锁工单 07。

## 7. 草案 vs 冻结

工单要求「跑模型前先定答案」。由于「剪辑师听音频」这一步只能由人完成，本实验台：

- `run-benchmark.mjs --provisional` 用在线 ASR + 计划台词生成 `draft.json`，
  每条带 `"source": "draft"` 与 `"needsHumanReview": true`；
- `freeze.mjs` 是**唯一**的冻结入口，`--confirm-human --reviewer <姓名>` 才会写 `frozen.json`
  （含两份源文件的 sha256）；任何必填项没填完都拒绝冻结；
- 评分脚本在没有 `frozen.json` 时**默认拒绝运行**，只有 `--provisional` 才降级，
  且报告首行印「草案标注，非人工冻结，结论不可用于上线判定」。

**最终结论区永远写「待人工验收」，脚本不替剪辑师签字。**

## 8. 测试

```powershell
node scripts/live-mixcut-port/run-tests.mjs scripts/offline-benchmark-text.test.ts scripts/offline-benchmark-boundary.test.ts
```

- `scripts/offline-benchmark-text.test.ts`：归一化、token 化、字错率、专词/数字差错、口令命中、SRT。
- `scripts/offline-benchmark-boundary.test.ts`：边界误差分布、直出/复核/错误直出分类、门槛判定、
  标注冻结校验、报告渲染、本机有效片段检测（合成帧统计）。

两个测试都不碰 ffmpeg、不碰网络、不碰真实素材。
