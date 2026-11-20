# 脚本与口播 A 版：就绪判断、人工选段、纯文字审稿与生成选择

日期：2026-11-18。规格 `.scratch/脚本与口播布局/spec.md`，工单 03–10。

## 实现范围

| 区域 | 代码 |
| --- | --- |
| 整批素材就绪、最近一次分析、缺口清单 | `lib/live-mixcut/formula/material-readiness.ts`、`GET /formula/material-readiness`、`FormulaMaterialReadinessPanel` |
| 时间轴缩略图与按住拖动看画面 | `lib/live-mixcut/project-asset-media.ts`（`materializeProjectAssetFrame`）、`GET /assets/[assetId]/frame`、`MaterialRangeEditor` |
| 三页签、共享勾选、纯文字审稿 | `lib/live-mixcut/formula/script-review.ts`、`GET/PUT /formula/script-review`、`FormulaScriptReviewPanel`、`FormulaImportPanel` |
| 逐条脚本可生成与「只选可生成的 N 条」 | `lib/live-mixcut/formula/script-readiness.ts`、`GET/POST /formula/script-readiness`、`FormulaGenerationSettings` |
| 全文改稿与镜头跟随 | `lib/live-mixcut/formula/script-line-align.ts`、`script-rewrite.ts`、`GET/POST /formula/script-rewrite`、迁移 v21 `live_mixcut_formula_script_line_maps` |
| 新句配镜与重试 | `lib/live-mixcut/formula/script-line-shots.ts`、`POST /formula/script-line-shots` |
| 从生成设置回到素材再回来 | 两步共用同一 `FormulaImportPanel` 实例；`pendingReturn` 与 `openAssetRequest` |
| 检查成片核对新旧两版 | `lib/live-mixcut/formula/output-versions.ts`、`GET /formula/output-versions`、`BatchReviewInspectorDock` |

文档同步：`GLOSSARY.md` 的「审脚本表」、`docs/adr/0003`（审稿与看画面的位置）、`docs/adr/0007`（时间码只读、拖动为主入口）。

## 自动化结果

`npm run typecheck`、`npm run build` 通过。

`node scripts/live-mixcut-port/run-tests.mjs --all`：136/138 通过。两项失败为既有平台限制，未改动：

- `live-mixcut-data-root-guard.test.ts`：Windows 普通账户无 symlink 权限（EPERM）。
- `live-mixcut-media-lifecycle.test.ts`：夹具用 `#!/bin/sh` 包装脚本，Windows 无法执行。

新增测试（全部通过）：

- `live-mixcut-material-readiness.test.ts`：按绑定分类、人工片段优先、停用单列、同编号多来源、按编号收窄、运行记录不改整批计数。
- `live-mixcut-material-frame.test.ts`：帧图按内容与时间缓存、不同时间不同画面、越界收在片内。
- `live-mixcut-script-review.test.ts`：默认全选、已存选择恢复、跨镜一句连读、换行原样、保存不创建制作请求、修订过期。
- `live-mixcut-script-readiness.test.ts`：逐条缺口、缺口去重、只选可生成保留份数、请求数为 0、全缺时不缩小。
- `live-mixcut-script-line-align.test.ts`：T5 顺序、删句、移动、重复句、跨镜句、旧批次还原。
- `live-mixcut-script-rewrite.test.ts`：草稿保存回读、重复保存、旧版本保存被拒、确认后新旧两版都可读。
- `live-mixcut-script-line-shots.test.ts`：新句取实际素材、其余镜头不动、重试幂等、无候选/失败保留稿、旧修订迟到被拒。
- `live-mixcut-output-versions.test.ts`：两版列出、各自镜头/文案/依据、旧版可读、单版不回退、跨任务隔离。
- `live-mixcut-output-two-versions.test.ts`：两次生成各冻结输入版本、历次生成顺序、重试不新增版本、旧版可读。

## 浏览器验收

生产构建 + 隔离数据根 + 真实 SQLite/媒体，只走公开页面与 API。

| 测试 | 覆盖 | 证据 |
| --- | --- | --- |
| `scripts/live-mixcut-material-range.playwright.test.mjs` | 整批状态与最近一次分析同屏；胶片条；按住两侧把手的实际画面；1.52–2.52 选段播放停在 2.48；保存后重开回读 | `outputs/verification/13-material-range/` |
| `scripts/live-mixcut-script-review.playwright.test.mjs` | 三页签；审稿页无图/视频/贴合分；搜索、下一条、勾选；共享选择；生成设置无第二份全文；窄窗口主操作可达 | `outputs/verification/12-script-review/` |
| `scripts/live-mixcut-gap-roundtrip.playwright.test.mjs` | 缺口清单；只选可生成的 1 条（请求数仍为 0）；跳到实际绑定素材；保存后返回保留勾选与未保存设置；脚本就绪更新；未引用素材不影响所选计数 | `outputs/verification/14-gap-roundtrip/` |
| `scripts/live-mixcut-material-details.playwright.test.mjs` | 拖动/逐帧/选段播放/窄屏/取消、保存后回读、失败重试、撤销、跨窗口冲突、Luna 版本化事实回读（已按只读时间码更新） | `outputs/verification/09-material-details/` |
| `scripts/pukin-batch3-e2e-generate.playwright.test.mjs` | 批次 3 真实数据副本：全选 10 条 → 只选可生成的 1 条（只剩 04）→ 另点生成只开工 4#1。配音/识别指向本机 HTTPS 替身，不出网 | `outputs/verification/15-batch3-generate/` |

## 真实数据核对（批次 3）

2026-11-18，在用户本机数据根 `I:\LiveMixcutData\data` 的**只读快照副本**上核对
`70184a87-fc95-4f67-b660-bc220f02f799`「批次 3」（任务 `8c77d886-e71a-4fc7-aa84-455d17fd3752`
「20261116-B店-1111-实拍混剪-222」）。命令：

```bash
node scripts/pukin-batch3-readiness-check.mjs "<快照目录>"
```

| 项 | 实测 | 规格 |
| --- | --- | --- |
| 整批 | 128 段 | 128 |
| 片段就绪 | 109 段 | 109 |
| 待处理 | 18 段 | 18 |
| 已停用 | 1 段（M115） | 1 |
| 最近一次分析 | completed · 1/1 · 仅 M98 | 1/1 |
| 全选 10 条脚本 | 可生成 1 条（脚本 4）· 9 条有缺口 · 11 段缺口 · 影响 9 条 | 同左 |

待处理按原因：`coarse_pending` 14、`needs_evidence` 2、`needs_manual` 2。
唯一有人工片段的 M86（2.56–6.08 秒）按人工优先判为就绪。

### 核对中修复的一处不一致

首次跑出 108/19：M98 被判「需人工设置片段」。边界事实的解析端允许模型秒数有
5 毫秒取整余量（`luna-boundary/parsing.ts` 的 `timeUs`），回读校验端却是零容差
（`effective-boundary-policy.ts` 的 `uncertaintyRangeIssue`）。M98 的
`endReview.uncertaintyUs.endUs` 比真实时长多 333 微秒，于是「解析能过、回读判非法」，
整段被卡成待处理。

修复为同一个 `BOUNDARY_TIME_TOLERANCE_US = 5_000`。它只作用于边界位置和不确定区间；
成片取用范围仍由 `renderRangeUs` 向内对齐，不受余量影响。反证：在快照副本上只把这
333 微秒夹回真实时长，计数即变 109/18；改代码后跑真实数据同样是 109/18。
`live-mixcut-boundary-facts-contract.test.ts` 新增两侧断言（+5,000 与 +333 通过、
+5,001 仍拒绝）。

## 尚未在真实数据上复看

- 检查成片里逐句核对前后两版的实际解码帧；导入表历史成片与导出包回读（T8）。

## 端到端生成（批次 3 副本）

2026-11-18，`scripts/pukin-batch3-e2e-generate.playwright.test.mjs` 在真实数据的副本上
跑完整界面流程：全选 10 条 → 「只选可生成的 1 条」只剩脚本 04（请求数 0）→
另点「生成」→ `生成请求 = 1`、`成片 = 4#1`，刷新后不变。配音/识别指向本机 HTTPS
替身，不使用真实 Key、不出网。

这次跑出并修掉两个真实缺陷：

1. 「生成」只看已保存设置里的音色：界面刚选、尚未保存时被误判成「音色未选择」而禁用。
   改为按界面当前选择判断（`/formula/script-readiness?voice=1`）。
2. 首次保存勾选只写默认声音设置，把 `tts` 置空。改为取第一个已配置供应商的默认音色；
   已有音色则原样保留。

### 真实供应商复跑

`scripts/pukin-batch3-e2e-real.playwright.test.mjs`（用户授权使用真实 Key）：副本沿用真实
配音（豆包 Seed TTS 2.0 · Vivi 2.0）与本机公司网关（LiteLLM，4001），全选 10 条 →
「只选可生成的 1 条」只剩脚本 04 → 另点「生成」→ **1 个请求、1 条成片 4#1**，
真实制作已推进到选片 / AI 判断 / 定声音 / 配音（3 个阶段成功）。
证据：`outputs/verification/16-batch3-generate-real/`。

首次复跑时 AI 判断报「尚未配置公司供应商」，因为副本缺 `config.yaml` 和
`storage/run/stack.json`；补齐后通过。真实环境需要本机 LiteLLM 正在运行。
