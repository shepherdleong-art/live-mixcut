# 工单 03 实验台：24 条双模型实拍对照验收

本目录是工单 03（`.scratch/workbench-phase2-recognition-lean-gpu/issues/03-dual-model-benchmark-and-grid-default-rollout.md`）
的可复跑实测代码。**只读复用生产代码**（`lib/…`），不修改任何生产文件；所有产物写在仓库外（`I:\t03-runs`）或被
`.gitignore` 忽略的路径，唯一进版本库的是 `docs/verification/t03-dual-model-benchmark/` 下的冻结物与报告。

## 为什么需要单独的实验台

1. 生产工作台一次只跑一个项目的素材分析；工单要的是「两模型 × 旧分图/新宫格 = 四组 × 24 条」的同场对照；
2. 素材分析缓存的主键是 `(projectId, contentFingerprint)`，并且会用后写结果**整体覆盖** `providerId/model/analysisJson`。
   四组共用项目时，第二组会直接命中第一组的缓存、一次模型都不调 —— 那样测出来的耗时和调用次数就是假的；
3. 分段计时（本机准备 / 首轮 / 端点复核 / 快动作补测）在生产代码里没有内建埋点，只能外部观测，
   而并发是 4–12 路，必须按异步上下文归属到具体样本，不能按时间窗猜。

## 结构

| 文件 | 作用 |
|---|---|
| `freeze.mjs` | S0 冻结：24 条原片全文件 SHA-256、23 条人工端点 + G10 废片、口播/用途参考、24 条原声缓存、详情页 + 21 条卖点清单、方法版本；把预登记判据复制成审计副本 |
| `prepare.mjs` | 隔离数据根（`VACUUM INTO` 生产库，生产库只读）+ 写 `stack.json` 让公司供应商门禁认本次专用 LiteLLM + 播种 `gpt`/`deepseek` + 建四个项目/批次 + 登记 24 条 linked 原片 + 灌原声缓存；断言四个项目「分析行 0、卖点库 0」 |
| `warmup-speech.mjs` | 生产库里 G05–G10 没有可冻结的原声缓存：**只识别一次**，再把结果照抄进四个组项目，保证四组 ASR 调用都是 0 |
| `run.mjs` | 四组串行编排（同 provider 最多 2 个 running 批 + 四组共库，串行既满足约束也让「整批实际等待」口径干净） |
| `run-group.mjs` | 单组子进程：一次显式「分析素材」，记录运输层请求、按样本计时、落库结果；`--samples`/`--suffix` 用于失败项重试 |
| `compare.mjs` | 分析完成后才灌冻结详情页 + 冻结卖点清单，再跑一次「卖点对照素材」（固定文本模型） |
| `score.mjs` | 评分表 + 判据判定（只读聚合值，阈值不许改） |
| `tools/sheet.mjs` | 抽帧联系表，用于回看画面证据（G06/P02/P08/G09 与 G 组用途恢复） |
| `tools/probe-failure.mjs` | 诊断探针：直接调生产 `analyzeVideoWithVision`，抓 400 原始回包 |
| `lib/*.mjs` | 路径/环境/隔离根/建组/运输层观测/抽帧等共用模块 |

## 复现顺序

```powershell
# 0) 本机 LiteLLM 第二个实例（带 DeepSeek 路由，不动生产 4001）：见报告「模型接入」
# 1) 冻结（0 次模型调用）
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/freeze.mjs
# 2) 隔离数据根 + 四组副本
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/prepare.mjs
# 3) 原声缓存补齐（仅首次）
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/warmup-speech.mjs
# 4) 四组跑批（每组一个子进程）
node experiments/t03-dual-model-benchmark/run.mjs
# 5) 卖点对照
node --import ./experiments/offline-benchmark/lib/alias-hook.mjs experiments/t03-dual-model-benchmark/compare.mjs
# 6) 评分与判据
node experiments/t03-dual-model-benchmark/score.mjs
```

## 纪律

- **真数据**：所有数字来自本次真实调用；缺测、失败、重试逐条记录，不用 100% 或估算值代替。
- **不打印密钥**：`.env.local` 只注入不输出；报告只写「已配置/未配置」与布尔结果。
- **不改默认值**：本实验台不改 `components/…FormulaVideoImportPanel.tsx`、不改服务端 `dynamicGrid` 默认、不改 ADR-0009。
  转正需要用户明确拍板，报告里只给「要改哪一行」。
- **原片只读**：`G:\…`、`P:\…` 下的素材只被读取（抽帧、ffprobe、SHA-256）。
