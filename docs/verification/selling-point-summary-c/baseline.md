# 方案 C · 工单 02 改前基线

记录时间：2026-12-18（Asia/Singapore，UTC 03:09 左右）。
这份基线在**任何生产代码改动之前**采集；02 只先提交了工单领取状态，随后单独提交本目录。12 用同一输入逐项复测 `editor-regression.md` 时以本页为改前对照。

- 分支：`summary-c/t02`
- 基线提交：`4e504a184fb5bb3c40a1835ec3c0327647a9a135`（`chore(issue-02): claim summary-c ticket 02 implementation`）
- 起点/集成分支：`integration/selling-point-summary-c` = `a52d823bc3515ab6ef06c92358e49ce5fbd35b0b`（`git merge-base --is-ancestor` 退出 0）
- 工作树：`I:\实拍混剪工作台-PUIKIN\.worktrees\summary-c-t02`
- 生产代码改动：无（`git status --short --branch` 在采集前仅显示新建的未跟踪目录 `docs/verification/selling-point-summary-c/`；三个被忽略的目录联接见下）
- 仓库规则：已读 `AGENTS.md`、`GLOSSARY.md`、`docs/agents/{issue-tracker,domain,triage-labels}.md`、ADR 0003/0005/0006/0007/0009/0010/0011/0012、`.scratch/selling-point-summary-c/{spec,全流程说明,prototype,xc2a,editor-regression}.md` 与全部 12 张工单。已加载 `tdd` skill。

## 环境

| 项 | 值 / 证据 |
| --- | --- |
| 操作系统 | Microsoft Windows NT 10.0.19045.0（Windows 10，x64） |
| 终端 | Windows PowerShell 5.1.19041.6456 |
| Node / npm / git | Node v22.22.3；npm 10.9.8；git 2.53.0.windows.1 |
| 依赖 | 主仓库 `I:\实拍混剪工作台-PUIKIN\node_modules`（403 个顶层目录）；worktree 原无 `node_modules`，用 gitignore 的目录联接补齐 |
| 打包运行资源 | 主仓库 `packaging/node_modules`（24 个顶层目录）与 `packaging/runtime`；worktree 用 gitignore 的目录联接补齐 |
| 权限 | 当前会话对工作树、临时目录与磁盘有完整读写权限（DSH file policy: danger-full-access；approval prompts disabled），`node`/`npm`/`git` 可执行；未请求审批、未提权 |
| 环境变量 | 会话带有 `LIVE_MIXCUT_DATA_ROOT=I:\LiveMixcutData`（未在基线中打开、读写或列出该目录） |
| 隔离数据根 | 单测运行器为每个文件 `fs.mkdtempSync(os.tmpdir()/live-mixcut-test-*)`，删除 `LIVE_MIXCUT_DATA_ROOT` 并设置 `CREATIVE_STUDIO_DATA_ROOT=<临时目录>`；Playwright 脚本自建 `os.tmpdir()/viral-selling-points-ui-*` 并把 `LIVE_MIXCUT_DATA_ROOT`、`CREATIVE_STUDIO_DATA_ROOT` 指向它 |
| 合成夹具 | 真实 SQLite（精简 v1 建表）+ `sharp` 生成的纯色详情页切片；真实文件系统；真实 Chromium 与 standalone 服务 |
| 固定模型响应 | 单测注入进程内假 `ViralSellingPointVisionModel`；Playwright 启动 `127.0.0.1` 假 OpenAI 兼容服务，对 `extract_detail_page_selling_points`、`visual_evidence_closed_question`、`organize_product_selling_points` 返回固定答案。全程未调用收费模型、未使用真实用户素材、未访问真实生产库 |

采集文件见同目录 `environment.txt`、`typecheck.txt`、`lint.txt`、`viral-selling-points.test.txt`、`downstream-unit-tests.txt`、`schema-tests.txt`、`build.txt`、`build-desktop.txt`、`viral-selling-points.playwright.txt`。

## 运行过的命令与真实结果

| 命令 | 结果 | 证据 |
| --- | --- | --- |
| `node scripts/fixtures/legacy-schema/build-lean-schema-sql.ts --check` | 退出 0，输出「精简结构已是最新」 | 工具输出（采集前） |
| `npm run typecheck` | 退出 0（`tsc --noEmit` 无输出） | `baseline/typecheck.txt` |
| `npm run lint` | **退出 1**：76 problems（32 errors，44 warnings）——既有失败，见下 | `baseline/lint.txt` |
| `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-selling-points.test.ts` | PASS，19.4 s，1/1 通过（隔离临时数据根 + 假模型） | `baseline/viral-selling-points.test.txt` |
| `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-comparisons.test.ts scripts/viral-copy-plan.test.ts scripts/viral-copy-run.test.ts` | PASS 3/3（comparisons 8 s、copy-plan 1 s、copy-run 17 s） | `baseline/downstream-unit-tests.txt` |
| `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-schema-compaction.test.ts scripts/live-mixcut-schema-backup.test.ts` | PASS 2/2（6 s、1 s） | `baseline/schema-tests.txt` |
| `npm run build:desktop` | 退出 0（`tsc -p desktop/tsconfig.json` 无输出） | `baseline/build-desktop.txt` |
| `npm run build`（首次，worktree 无 `node_modules`） | 退出 1：`ENOENT: no such file or directory, lstat '...\summary-c-t02\node_modules'`（环境缺失，不是代码失败） | 已由最终 `baseline/build.txt` 覆盖说明，见下 |
| `npm run build`（第二次，已联接 `node_modules`） | Next 编译到路由表完成后失败：`包装运行资源缺失：node_modules，请先运行 npm run setup:packaging`（缺被忽略的 `packaging/node_modules`；同因 `packaging/runtime` 也缺，同样用主仓库目录联接补齐，未运行会联网下载的 setup） | 最终 `baseline/build.txt` |
| `npm run build`（第三次，补齐两个 packaging 联接后） | **退出 0**，92.9 s；standalone 静态资源同步完成 | `baseline/build.txt` |
| `node scripts/viral-selling-points.playwright.test.mjs`（基于上面刚构建的 standalone、独立临时数据根与回环假模型） | **退出 1**，20.3 s——既有失败，停在脚本第 342 行 `expect(generate).toBeInViewport({ ratio: 1 })`，见下 | `baseline/viral-selling-points.playwright.txt`、`baseline/viral-selling-points-playwright-failure.txt`、`baseline/viral-selling-points-playwright-failure.png`、`baseline/viral-selling-points-playwright-02-selling-points.png` |

### 环境补齐说明（不进入提交）

1. worktree 根目录 `node_modules` → `I:\实拍混剪工作台-PUIKIN\node_modules`（目录联接；`.gitignore` 已忽略 `/node_modules/`）。
2. `packaging/node_modules` → 主仓库 `packaging/node_modules`，`packaging/runtime` → 主仓库 `packaging/runtime`（目录联接；`.gitignore` 已忽略 `/packaging/node_modules/`、`/packaging/runtime/`）。
3. 以上只补齐独立工作树缺失的 gitignored 依赖/运行资源，不改任何受版本管理的文件；`git status` 仍干净（除本基线目录）。

## 既有失败与复现条件

### 1. `npm run lint` 既有 32 errors / 44 warnings

- 复现：在工作树根目录执行 `npm run lint`，退出 1；完整输出在 `baseline/lint.txt`。
- 与本工单无关的既有分布（按文件）：
  - `components/live-mixcut/review/BatchUnifiedReviewWorkspace.tsx`：1 error（516:5，`Calling setState synchronously within an effect can trigger cascading renders`）
  - `experiments/proxy-10bit-benchmark/player.tsx`：3 errors（`no-explicit-any`、组件外变量重赋值）
  - `scripts/live-mixcut-line-matching.test.ts`：6 errors（`no-explicit-any`）
  - `scripts/viral-copy-run.test.ts`：1 error（`no-explicit-any`）
  - `scripts/viral-copy-single-pass.test.ts`：9 errors（`no-explicit-any`）
  - `scripts/viral-recheck-batching.test.ts`：12 errors（`no-explicit-any`）
- 其余 44 条 warning 包含 `@next/next/no-img-element`、未使用变量等。
- 02 不改这些既有错误；新增代码须不增加 lint 问题。

### 2. `viral-selling-points.playwright.test.mjs` 既有失败（非本工单改动引起）

- 复现：先按上表完成 `npm run build`，再执行 `node scripts/viral-selling-points.playwright.test.mjs`；脚本自建临时数据根、回环假模型服务（固定 `extract_detail_page_selling_points` / `visual_evidence_closed_question` / `organize_product_selling_points` 响应）、Chrome/Chromium 与 1894×940 视口，第 334 行切到 1426×900。
- 结果：前面的导入/提取/勾选/换批次/追加第二页/重新提取到 revision 2 均走通；第 342 行失败：
  - 期望：`getByRole('button', { name: '生成脚本', exact: true })` 完全在视口内（`ratio: 1`）
  - 实际：`viewport ratio 0.5625`（按钮 `disabled`，多次重试 5 s 超时）
  - 原始报错与截图：`baseline/viral-selling-points-playwright-failure.txt`、`baseline/viral-selling-points-playwright-failure.png`
- 该失败发生在 `scripts/viral-selling-points.playwright.test.mjs:342`，属于改前已存在的准备脚本布局/视口断言问题；02 不改这个页面与测试行为，只如实登记。后续若该套件仍失败，不得把它算作 02 引入。

## 正式编辑/导出入口核对（结构存在性）

已确认以下正式入口文件存在（未改动）：

- `components/live-mixcut/LiveMixcutTaskPanel.tsx`
- `components/live-mixcut/BatchStepReview.tsx`
- `components/live-mixcut/review/BatchUnifiedReviewWorkspace.tsx`
- `components/live-mixcut/review/BatchReviewPoolDock.tsx`
- `components/live-mixcut/review/BatchReviewPreviewDock.tsx`
- `components/live-mixcut/review/BatchReviewInspectorDock.tsx`
- `components/live-mixcut/review/BatchReviewTimelineDock.tsx`
- `components/live-mixcut/review/BatchShotGapFillDock.tsx`
- `components/live-mixcut/BatchStepExport.tsx`

## R01～R15 改前状态

说明：本轮 02 基线只运行了上表列出的卖点相关/下游单测、schema 单测、构建与一套准备页 Playwright。**没有**执行编辑器/导出的真实交互；除明确列出的证据外，每项标为「未验证」，不把组件存在或历史文档当作改前实测通过。每行均留给 12 用同一输入复测。

| 编号 | 改前状态 | 证据 / 说明 |
| --- | --- | --- |
| R01 布局 | 未验证 | 已确认 `LiveMixcutTaskPanel`、`BatchStepReview`、`BatchUnifiedReviewWorkspace` 与四个 Dock 组件存在；未做 1280×720 与 1440×900 的四区布局、可调分区实测。附注：现有 `viral-selling-points.playwright.test.mjs` 在 1426×900 的准备页「生成脚本」视口断言失败（见既有失败 2），不属于编辑器布局证据 |
| R02 素材池 | 未验证 | 未执行搜索/筛选/多选/添加/定位/拖入时间轴与退出推荐返回；现有入口在正式编辑器内，未改动 |
| R03 播放 | 未验证 | 未执行播放、暂停、时间码、逐帧、切镜、代理偏好、原声/人声/配乐试听 |
| R04 多轨 | 未验证 | 未操作视频/音频/字幕/贴纸/包装轨道与显隐、波形、选中、区间重复检查 |
| R05 剪辑 | 未验证 | 未执行拖移、入出点、裁切、分割、删除、缩放、磁吸等取段与回读；仓库已有 `scripts/independent-review-editing.playwright.test.mjs` 等入口但本轮未跑 |
| R06 快捷键 | 未验证 | 未实按空格、V、B、Ctrl/Cmd+B、N、Alt、逐帧、Shift+方向、缩放、删除、撤销重做，也未核对焦点保护 |
| R07 换镜 | 未验证 | 未执行预演取走/放入、取消、采用、撤销重做与刷新 |
| R08 补镜 | 未验证 | 未执行待补镜草稿、缺镜句定位、拖入素材、调范围、保存续做；仓库已有 `BatchShotGapFillDock` 等入口未实操 |
| R09 属性 | 未验证 | 未遍历字幕文字/样式、配音/BGM、包装/贴纸、封面/标题、画面/LUT 属性页签 |
| R10 保存与版本 | 未验证 | 未模拟手改回读、双窗口提交/撤销冲突、准备进度更新时继续编辑 |
| R11 审核 | 未验证 | 未查看红黄灰自检、逐条/批量审核与修改已通过作品 |
| R12 导出 | 未验证 | 未检查未通过拦截、缺产品名、原片离线、多选、正式渲染、失败重试、发布、文件/封面播放下载；未调用任何真实导出 |
| R13 返修 | 未验证 | 未执行导出后修改、再审核、再次导出与失败/成功版本保留 |
| R14 兼容 | 未验证（仅局部单测证据） | 已通过：`live-mixcut-schema-compaction.test.ts`、`live-mixcut-schema-backup.test.ts` 2/2（v1–v24 收敛与单文件备份，隔离临时库）；`viral-selling-points.test.ts` 含版本/勾选/续提用例通过。未做旧任务、原路径登记、历史托管副本、桌面重启与备份还原的端到端实测 |
| R15 新旧交接 | 未验证 | 未走方案 C、无详情页手动稿、脚本表三条路径与首条先审/重试。方案 C 的 `viral-selling-points.playwright.test.mjs` 本轮基线在 342 行既有失败处中断，未进入交接段 |

## 备注

- 历史验收文档（如 `docs/verification/07-review-editing.md`、`09-export-versioning.md`、`10-delivery.md`）是此前阶段的记录，**不是**本轮改前在 `summary-c/t02` 上重跑的证据，不用于勾选本表。
- 本基线提交仅新增 `docs/verification/selling-point-summary-c/`（基线文档与原始日志/截图），未改生产代码或测试。
