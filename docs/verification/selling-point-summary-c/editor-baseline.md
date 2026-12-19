# 方案 C · 工单 02 改前完整剪辑/导出基线（补充实测）

记录日期：2026-12-18（Asia/Singapore）。本页是工单 02 改前基线的**剪辑、审核、导出、交互**补充：
同级 t02 基线（`summary-c/t02` 提交 `9a547c5`，`git show summary-c/t02:docs/verification/selling-point-summary-c/baseline.md`）已记录类型检查、lint 既有失败、schema 与卖点单测、
`viral-selling-points.playwright.test.mjs` 既有失败等；本页**不修改也不替代**该文件，补充 t02 未实际执行的
真实编辑器/正式导出测试证据，供工单 12 用同一 HEAD 逐项复测。

本轮**只新增**本文件与 `docs/verification/selling-point-summary-c/editor-baseline/` 下的原始日志和 4 张合成夹具截图。
**未改任何生产代码、测试断言或测试夹具**；未推送远程、未建 PR、未部署；未触碰 `I:\LiveMixcutData` 或主工作区的数据。
`outputs/` 中测试自身写出的视频/大截图已清理，未提交；证据目录内无视频、数据库、密钥或签名链接。

## 分支、提交与工作树

- 分支：`summary-c/baseline`
- 证据采集时 HEAD（改前代码）：`a52d823bc3515ab6ef06c92358e49ce5fbd35b0b`（`docs(prototype): 扩展卖点总结全流程原型与实施工单`）
- 起点/集成分支：`integration/selling-point-summary-c`（采集时同为 `a52d823`）
- 合并记录：证据提交 `adc63f4`（仅新增本页与 `editor-baseline/`）后，按指示合并 `integration/selling-point-summary-c` 最新 tip `de75a55`（含工单 02 实现提交 `7bebd94`、验收文档 `f528069` 等）得到合并提交 `3151959`；随后仅对本文档补充合并说明，不改代码/测试。**以上全部实测数据都在改前的 `a52d823` 上采集**；合并引入的生产代码不属于本基线验证范围，工单 12 应以合并后的集成分支复测。
- 工作树：`I:\实拍混剪工作台-PUIKIN\.worktrees\summary-c-baseline`
- 开始前 `git status --short --branch`：仅 `## summary-c/baseline`，干净。环境记录见
  [`editor-baseline/environment.txt`](editor-baseline/environment.txt)。
- 工作树依赖联接（均被 `.gitignore` 忽略）：`node_modules` → 主仓库 `node_modules`；
  `packaging/node_modules`、`packaging/runtime` → 主仓库对应目录。未重跑会联网的 `npm run setup:packaging`。

## 环境

| 项 | 值 |
| --- | --- |
| OS / 终端 | Windows 10（NT 10.0.19045，x64）；Windows PowerShell 5.1.19041.6456 |
| Node / npm / git | Node v22.22.3；npm 10.9.8；git 2.53.0.windows.1 |
| 浏览器/编码 | `packaging/runtime/chrome-headless-shell`；ffmpeg 6.1.1（`ffmpeg-static`，含 NVENC 编码器） |
| 生产构建 | 在本工作树执行，产物位于本工作树 `.next`（`standalone/server.js` 存在），见下 |
| 数据隔离 | 每套 Playwright（含 `live-mixcut-production-fixture.mjs`）用 `fs.mkdtempSync(os.tmpdir(), …)` 自建独立数据根，并设置/重写 `LIVE_MIXCUT_DATA_ROOT`、`CREATIVE_STUDIO_DATA_ROOT` 为该临时根；单测由 `scripts/live-mixcut-port/run-tests.mjs` 为**每个文件**新建 `mkdtemp` 数据根、删除继承的 `LIVE_MIXCUT_DATA_ROOT` 并只设 `CREATIVE_STUDIO_DATA_ROOT`，跑完删除。会话本身带有 `LIVE_MIXCUT_DATA_ROOT` 环境变量，本轮未读取或使用其指向内容。 |
| 模型/上游 | 全部用合成小视频/音频/纯色详情图；模型调用由进程内假实现或 `127.0.0.1` 回环 HTTPS/HTTP 替身返回固定响应；未调用收费模型、未访问真实生产数据库、未使用真实用户素材。`live-mixcut-export-progress` 是唯一例外说明：它不启服务/数据库，用真实组件源码 + `page.route` 固定响应，**只证明组件 UI 行为**。 |

### 本机特有环境条件（不是产品代码改动，但影响复现）

本机从 `.next/standalone` 启动的服务解析到 `.next/standalone/node_modules/ffmpeg-static/ffmpeg.exe`
（与根 `node_modules` 中二进制同大小同 SHA-256）。该位置的二进制在本机只能写**工作树内**路径：
写默认 `C:\Users\<user>\AppData\Local\Temp` 或工作树外目录会以 exit `4294967283`（-13，Permission denied）/
`4294967291`（-5）失败；把同一二进制复制到工作树外再运行即可写，根 `node_modules` 二进制也可写。未查清具体主机策略，
未通过改代码/改测试绕过。

- **采用的环境绕过**：在调用测试的 PowerShell 进程里把 `TEMP`、`TMP` 指向工作树内隔离目录后再运行 Playwright。
  早期用 `…\summary-c-baseline\.tmp-baseline-tests`，后续统一用更短的 `…\summary-c-baseline\t`；测试结束已删除。
  这不属于仓库改动；不带该环境设置的原始失败日志仍保留（见下“环境性失败”）。
- **MAX_PATH 陷阱**：`…\summary-c-baseline\.tmp-baseline-tests\live-mixcut-production-XXXXXX\storage\live-mixcut\renders\<uuid-id>-<uuid>\.cover-packaged-<uuid>.jpg.tmp` 长度恰为 260，
  超过 Windows 路径上限，导致正式导出包装阶段 sharp 报 `Input file is missing`，导出套件等 10 分钟超时。
  改用 `…\summary-c-baseline\t` 后同路径 242 字符，**同一套件同一输入 PASS**。`lib/media-core/packaging-render.ts`
  的注释本身也记录了 Windows MAX_PATH 对 sharp 临时文件的影响。工单 12 在本机复跑导出套件时请保持 TEMP 在工作树内且足够短。

## 构建

| 命令 | 退出码 | 耗时 | 结果 / 证据 |
| --- | --- | --- | --- |
| `npm run build` | 0 | 78.4 s | Next 16.2.7 构建完成、路由表输出、`Standalone static assets synced.`；产物 `I:\实拍混剪工作台-PUIKIN\.worktrees\summary-c-baseline\.next`，`standalone/server.js` 存在。原始日志 [`editor-baseline/build.txt`](editor-baseline/build.txt)，摘要 [`editor-baseline/build.result.txt`](editor-baseline/build.result.txt)。 |

本轮**未重跑** `npm run typecheck`、`npm run lint`、`npm run build:desktop`、全量 `npm test` / `npm run test:built`；
这些在同级 t02 基线有记录（typecheck 0 输出、lint 退出 1 的既有 76 problems、build:desktop 0），本页不重复宣称其结果。

## 运行过的测试与真实结果

统一环境：除非另注，Playwright 均在工作树根目录以 `$env:TEMP = $env:TMP = 'I:\实拍混剪工作台-PUIKIN\.worktrees\summary-c-baseline\t'`
执行 `node scripts/<suite>`；单测均以同一 env 执行 `node scripts/live-mixcut-port/run-tests.mjs scripts/<suite>`。
完整逐行清单见 [`editor-baseline/run-summary.txt`](editor-baseline/run-summary.txt)；每套件原始日志见下表和
`editor-baseline/` 目录。

### Playwright / 浏览器套件

| 套件 | 退出码 | 耗时 | 真实结果摘要 | 原始日志 |
| --- | --- | --- | --- | --- |
| `scripts/independent-review-editing.playwright.test.mjs` | 0 | 44.6 s | **PASS**：真实独立数据根、SQLite、production UI/API、真实 `renderBatchOutputVersion` 与解码；最终成功那次使用 `…\.tmp-baseline-tests` 作为 TEMP。前两次（默认 C: TEMP）失败为环境问题，见下。 | [`independent-review-editing.playwright.txt`](editor-baseline/independent-review-editing.playwright.txt)（失败原样：[`attempt1`](editor-baseline/independent-review-editing.playwright.attempt1.txt)） |
| `scripts/independent-review-recheck.playwright.test.mjs` | 0 | 24.6 s | **PASS**：单条重试、原片监视器等长移动、局部批次复检、批准与照片恢复。 | [`independent-review-recheck.playwright.txt`](editor-baseline/independent-review-recheck.playwright.txt) |
| `scripts/independent-export-versioning.playwright.test.mjs` | 0 | 62.6 s | **PASS**：真实正式导出/版本/归档 7 项（见 R12/R13）。第 3 次运行；前两次失败为环境/MAX_PATH，见下。 | [`independent-export-versioning.playwright.txt`](editor-baseline/independent-export-versioning.playwright.txt)（环境失败：[`failure-longpath.txt`](editor-baseline/independent-export-versioning.playwright.failure-longpath.txt)、[`failure-outside-workspace.txt`](editor-baseline/independent-export-versioning.playwright.failure-outside-workspace.txt)） |
| `scripts/live-mixcut-export-progress.playwright.test.mjs` | 0 | 6.4 s | **PASS**：轮询、进度、锁、瞬时 503 恢复、自动发布、失败重试控件（**DOM 组件夹具 + `page.route` mock**，不启动正式服务/数据库，不能当正式导出）。 | [`live-mixcut-export-progress.playwright.txt`](editor-baseline/live-mixcut-export-progress.playwright.txt) |
| `scripts/live-mixcut-script-handoff.playwright.test.mjs` | **1** | 16.9 s | **既有失败**：第 472 行 `assert(!calls.some(call => call.kind === 'ranking'), '生成开始前不请求排序模型')` 失败；见“既有失败 1”。 | [`live-mixcut-script-handoff.playwright.txt`](editor-baseline/live-mixcut-script-handoff.playwright.txt) |
| `scripts/live-mixcut-script-review-edit.playwright.test.mjs` | 0 | 9.1 s | **PASS**：独立标题、同名稿独立编辑、搜索、重开与页签保留未保存选择（未进入生成设置）。 | [`live-mixcut-script-review-edit.playwright.txt`](editor-baseline/live-mixcut-script-review-edit.playwright.txt) |
| `scripts/viral-review-confirm.playwright.test.mjs` | 0 | 12.3 s | **PASS**：已写好的脚本→审脚本表→配镜确认→第二步列出脚本；日志注明 generation handoff without ranking。 | [`viral-review-confirm.playwright.txt`](editor-baseline/viral-review-confirm.playwright.txt) |
| `scripts/viral-review-edit.playwright.test.mjs` | 0 | 17.5 s | **PASS**：审稿打开、取消、保存、刷新回读和进入生成设置，不触发配镜或真实模型；日志注明 without ranking。 | [`viral-review-edit.playwright.txt`](editor-baseline/viral-review-edit.playwright.txt) |
| `scripts/viral-selling-points.playwright.test.mjs` | **1** | 18.2 s | **既有失败（复现 t02 记录）**：第 342 行 `expect(generate).toBeInViewport({ ratio: 1 })`，实际 viewport ratio `0.5625`；见“既有失败 2”。 | [`viral-selling-points.playwright.txt`](editor-baseline/viral-selling-points.playwright.txt) |
| `scripts/live-mixcut-gap-preview.playwright.test.mjs` | **1** | 159.8 s | **既有失败**：第 40–51 行等待“缺口草稿与就绪成片同时存在”150 s 超时；日志 DEBUG 显示两条均 `ready`、`shotGapCount: 0`、无 `line_matching` 调用；见“既有失败 3”。 | [`live-mixcut-gap-preview.playwright.txt`](editor-baseline/live-mixcut-gap-preview.playwright.txt) |
| `scripts/live-mixcut-manual-shot-recovery.playwright.test.mjs` | 0 | 32.4 s | **PASS**：逐处补镜保存、自动聚焦下一处、补齐后续做、刷新读回；导入失败保留草稿；素材池拖入/撤销。 | [`live-mixcut-manual-shot-recovery.playwright.txt`](editor-baseline/live-mixcut-manual-shot-recovery.playwright.txt) |
| `scripts/independent-batch-status.playwright.test.mjs` | 0 | 54.3 s | **PASS**：生成进度→首条可审、确认→正式导出→自动发布；改后重新确认；真实文件系统渲染失败保留旧版、重试成功；部分/失败/停止/暂停/重试/新输入隔离/真重启。 | [`independent-batch-status.playwright.txt`](editor-baseline/independent-batch-status.playwright.txt) |
| `scripts/independent-packaging.playwright.test.mjs` | 0 | 68.9 s | **PASS**：生产 UI 包装设置、封面/字体草稿与应用、持久化、四个模板真实渲染 1080×1440/25fps/160 帧。 | [`independent-packaging.playwright.txt`](editor-baseline/independent-packaging.playwright.txt) |
| `scripts/live-mixcut-gap-roundtrip.playwright.test.mjs` | 0 | 14.0 s | **PASS**：生成设置缺口列表、跳到绑定原片、保存人工片段回来保留勾选/份数/设置、请求数不变。 | [`live-mixcut-gap-roundtrip.playwright.txt`](editor-baseline/live-mixcut-gap-roundtrip.playwright.txt) |
| `scripts/live-mixcut-preview-proxy.playwright.test.mjs` | 0 | 23.2 s | **PASS**：代理首次提示/跳过/开启、逐条状态、VFR 帧对齐、胶片条复用、原片离线仍用代理定点保存。 | [`live-mixcut-preview-proxy.playwright.txt`](editor-baseline/live-mixcut-preview-proxy.playwright.txt) |

### 单测 / 集成套件（每文件独立临时数据根，`run-tests.mjs`）

全部 `exit=0`，每个 runner 输出 `PASS <file> … / 1/1 通过`。

| 套件 | 耗时 | 覆盖摘要 | 日志 |
| --- | --- | --- | --- |
| `live-mixcut-generation.test.ts` | 5.4 s | 脚本导入/设置/生成请求/多份与平台复用/缺证据处理等 DB 层生成规则（真实 SQLite） | [`live-mixcut-generation.test.txt`](editor-baseline/live-mixcut-generation.test.txt) |
| `live-mixcut-material-flow-acceptance.test.ts` | 9.7 s | 原路径大文件登记与重定位、人工优先、停止续跑、代理不进正式来源、重启回读；v17 旧库收敛与备份可读（见 R14） | [`live-mixcut-material-flow-acceptance.test.txt`](editor-baseline/live-mixcut-material-flow-acceptance.test.txt) |
| `live-mixcut-review-ux.test.ts` | 0.4 s | 素材池搜索/推荐排序、A/B 过期/采用/预览临时替换逻辑、标记聚合/导航、快捷键焦点守卫（纯函数） | [`live-mixcut-review-ux.test.txt`](editor-baseline/live-mixcut-review-ux.test.txt) |
| `live-mixcut-preview-two-track.test.ts` | 2.4 s | 连续人声轨、内容哈希、单流预览音频时间线（真实 ffmpeg） | [`live-mixcut-preview-two-track.test.txt`](editor-baseline/live-mixcut-preview-two-track.test.txt) |
| `live-mixcut-export-identity.test.ts` | 18.4 s | 原脚本号/份次身份、多份乱序发布、错误身份拒绝与重试、旧候选/`-v2` 归档、任务清单、跨批次版本号 | [`live-mixcut-export-identity.test.txt`](editor-baseline/live-mixcut-export-identity.test.txt) |
| `live-mixcut-export-quality.test.ts` | 0.4 s | CPU 导出 CRF 20、响度 -16 LUFS 与 ±2 阈值、未测出/非法字段处理 | [`live-mixcut-export-quality.test.txt`](editor-baseline/live-mixcut-export-quality.test.txt) |
| `live-mixcut-output-edit.test.ts` | 4.3 s | 成片编辑接口联动、音频/音乐压低校验、旧设置兼容、错误不改变修订、字幕分组 | [`live-mixcut-output-edit.test.txt`](editor-baseline/live-mixcut-output-edit.test.txt) |
| `live-mixcut-output-versions.test.ts` | 1.6 s | 两版成片列表、每版镜头/文字/依据、旧版仍可读 | [`live-mixcut-output-versions.test.txt`](editor-baseline/live-mixcut-output-versions.test.txt) |
| `live-mixcut-output-self-check.test.ts` | 0.3 s | 成片红/黄/灰自检规则与只读计算 | [`live-mixcut-output-self-check.test.txt`](editor-baseline/live-mixcut-output-self-check.test.txt) |
| `live-mixcut-review-guidance.test.ts` | 6.0 s | 配镜指导纯模型 + 隔离 DB 集成：预演/采用、编辑推进 revisionKey、retry 旧版 unavailable、拆分/换片/裁切/删除/插入/补缺口/移序 | [`live-mixcut-review-guidance.test.txt`](editor-baseline/live-mixcut-review-guidance.test.txt) |
| `live-mixcut-script-handoff.test.ts` | 6.1 s | 默认素材池接通写文案与配镜、M 编号公式、计划台词/实际原声、平台限制、冻结资料 | [`live-mixcut-script-handoff.test.txt`](editor-baseline/live-mixcut-script-handoff.test.txt) |
| `live-mixcut-script-review-edit.test.ts` | 2.2 s | 审稿独立标题/正文编辑与会话/ revision 保护（DB/API 层） | [`live-mixcut-script-review-edit.test.txt`](editor-baseline/live-mixcut-script-review-edit.test.txt) |
| `live-mixcut-script-review.test.ts` | 3.3 s | 审稿记录读取、状态与校验（DB/API 层） | [`live-mixcut-script-review.test.txt`](editor-baseline/live-mixcut-script-review.test.txt) |
| `live-mixcut-manual-script-draft.test.ts` | 0.8 s | 两列剪贴板/TSV 手动稿解析、空白/列数/未闭合引号错误、字段状态（纯函数） | [`live-mixcut-manual-script-draft.test.txt`](editor-baseline/live-mixcut-manual-script-draft.test.txt) |

### 环境性失败（不是产品断言失败，均已保留原始日志并用环境变量绕过）

1. **独立编辑套件前两次 `prepareMixed` 失败**（[`attempt1`](editor-baseline/independent-review-editing.playwright.attempt1.txt)）：默认
   `TEMP` 在 C: 时，`.next/standalone/…/ffmpeg.exe` 写临时目录失败，导致素材整理 `state: failed`（video/speech 阶段
   `ffmpeg exited with code 4294967283` / `4294967291`）。把 `TEMP/TMP` 指向工作树内目录后，**未改代码/测试，套件 PASS**。
2. **正式导出套件第一次 622.4 s 超时**（[`failure-longpath.txt`](editor-baseline/independent-export-versioning.playwright.failure-longpath.txt)）：
   渲染任务在 `phase: packaging / 合成封面` 失败，原因 `Input file is missing: …\.cover-packaged-<uuid>.jpg.tmp`；
   实际是所用临时根过长使该临时文件完整路径达到 260 字符。换成短工作树内临时根（`…\t`）后同套件 **62.6 s PASS**。
3. **正式导出套件第二次 10.4 s 失败**（[`failure-outside-workspace.txt`](editor-baseline/independent-export-versioning.playwright.failure-outside-workspace.txt)）：
   临时根设为 `I:\scb-tmp-base`（工作树外）时，同样的 ffmpeg 写入失败导致 `prepareMixed` 失败。再次证明需要放在工作树内。

## 已确认的改前失败（真实断言/夹具）

### 1. `live-mixcut-script-handoff.playwright.test.mjs` 第 472 行（既有失败，本轮确认）

- 复现命令：`node scripts/live-mixcut-script-handoff.playwright.test.mjs`（工作树内短 `TEMP`，退出码 1，16.9 s）。
- 过程：脚本前面的素材导入、用途保存、AI 写文案（**draft** 模型被真实调用）、审脚本表显示、点击
  “去生成设置”、点击“生成”（`/formula/generation` 被测试路由拦截返回 409 并显示提示）都通过；随后第 472 行
  `assert(!calls.some(call => call.kind === 'ranking'), '生成开始前不请求排序模型')` 失败。
- 含义：当前 HEAD 在“点击生成但生成请求尚未成功”的路径上仍观察到 `ranking` 模型请求；与 `viral-review-*` 的
  “without ranking”通过形成对照。是否为既有产品缺陷或旧测试断言预期，本轮不改测试，按原样记录交 12/维护者判断。
- 日志：[`live-mixcut-script-handoff.playwright.txt`](editor-baseline/live-mixcut-script-handoff.playwright.txt)。

### 2. `viral-selling-points.playwright.test.mjs` 第 342 行（既有失败，复现 t02 记录）

- 复现命令：`node scripts/viral-selling-points.playwright.test.mjs`（工作树内短 `TEMP`，退出码 1，18.2 s）。
- 结果：1426×900 下 `getByRole('button', { name: '生成脚本', exact: true })` 期望完整在视口内，实际
  `viewport ratio 0.5625`（按钮 `disabled`）。与同级 t02 基线记录完全一致；属于改前已有、非本轮引入。
- 日志：[`viral-selling-points.playwright.txt`](editor-baseline/viral-selling-points.playwright.txt)。

### 3. `live-mixcut-gap-preview.playwright.test.mjs` 第 40–51 行（既有失败 / 夹具过期）

- 复现命令：`node scripts/live-mixcut-gap-preview.playwright.test.mjs`（工作树内短 `TEMP`，退出码 1，159.8 s）。
- 结果：等待“缺口草稿与就绪成片同时存在”150 s 超时；`DEBUG_GENERATION` 明确显示两条 `status: ready`、
  `phase: 待审片`、`shotGapCount: 0`，而记录的模型调用只有 `judgment` 与 `tts`，**没有任何 `line_matching`**，
  因此夹具的 `controls.gapLineMatch` 从未生效。
- 判断依据：当前 HEAD 对已带显式编号公式的导入脚本不逐句配镜；`live-mixcut-manual-shot-recovery` 的夹具注释也
  说明需要给隔离夹具补 `origin: 'manuscript'` / `requiresLineMatching: true`。该套件没有做这一步，所以
  “从进度面板进入缺口草稿播放/首条先审/批量确认排除草稿”的段落**本轮未覆盖**，不能算通过。
- 日志：[`live-mixcut-gap-preview.playwright.txt`](editor-baseline/live-mixcut-gap-preview.playwright.txt)。

## R01～R15 改前逐项状态（仅计本轮实测）

状态含义：**通过** = 本轮真实测试实际执行并成功；**部分通过** = 部分操作有实测证据但未覆盖清单全部；
**失败** = 本轮实测失败；**未验证** = 无本轮真实操作证据（组件存在、历史文档、截图外观均不计）。

| 编号 | 本轮状态 | 已实测的操作与证据 | 未验证 / 需 12 补充 |
| --- | --- | --- | --- |
| R01 布局 | **部分通过** | `independent-review-editing`（1800×1200）打开检查成片后四区可见：成片实时预览、统一时间轴、成片属性、素材池；素材池有 10 个用途按钮。`independent-batch-status` 在 1417×900 和 1417×620 进入检查成片后校验顶栏/步骤条/工作区不重叠、页面不溢出。 | **1280×720 与 1440×900** 下完整四区可用；左右栏宽/上下分区拖动调整（截图有提示但本轮未实拖）；切换旧/新批次成片；快捷键说明与焦点操作；均须 12 实测。 |
| R02 素材池 | **部分通过** | `independent-review-editing`：默认“全部素材”选中、10 个用途入口；点击“钩子开头”“体验过程验证”筛选后 G2 卡可见；从素材池卡片拖到时间轴镜头块，服务端保存 `assetId` 为 G2，预览显示替换后画面。`manual-shot-recovery`：缺口处从素材池选/拖 R9 并保存、撤销恢复空位；池登记后未保存取段与当前成片不变。`review-ux` 单测：搜索词过滤、推荐排序、退出推荐回全部并保留搜索（纯函数）。 | 平台筛选；多选；定位到时间轴；看原片（素材库详情另有 preview-proxy 测试但不在此编辑器操作）；拖入非空轨道（本轮只拖入缺口/镜头替换块）；退出推荐返回后的真实 UI 选中/搜索保持；有效片段、平台、人工锁定、废片、来源约束交互组合。 |
| R03 播放 | **部分通过** | `independent-review-editing`：真实预览 canvas seek 到切点后 0.4 s 有非空画面；反复 seek 切点前后共采样 273 帧，**空帧 0**，末 7 次颜色 red/green 交替；预览点播放后播放位置 >4 s、可暂停、修改后的字幕可见。`independent-export-versioning`：成片与导出预览的 `<video>` 播放均推进 >4 s 后可暂停。`preview-two-track`：连续人声轨、内容哈希、单流播放时间线（真实 ffmpeg）。`preview-proxy` Playwright：代理提示/跳过/开启、逐条状态、VFR 帧对齐、胶片条复用、原片离线用代理保存。 | 逐帧查看；编辑器内切预览代理偏好（preview-proxy 测的是素材代理链路，非编辑器内偏好）；双击原片监视器逐帧；原声、人声、配乐实际试听与音画/双轨同步（本轮只在检查器验证 BGM 试听/停止按钮，渲染后音频见 R09/R12）。 |
| R04 多轨 | **部分通过** | `independent-review-editing`：统一时间轴可见、`clipBlock` 可点击/拖素材替换、字幕 cue 可选中并改字保存；`independent-review-recheck` 双击 clip 打开原片监视器；`manual-shot-recovery` 时间轴缺口块拖入并保存；`independent-export-versioning` 正式成片的字幕 cue 文本/时间被验证；`preview-two-track` 音频/人声轨数据。 | 视频/音频/字幕/贴纸/包装轨道显隐切换；波形显示；轨道多选；选中状态与播放头同步的更多组合；成片行筛选；区间重复检查；贴纸与包装轨真实操作。 |
| R05 剪辑 | **部分通过** | `independent-review-editing`：双击第一镜打开原片监视器，按 `Shift+ArrowRight`×2 + `ArrowRight`×4 后取段滑块 `aria-valuenow=1.96`；完成保存为 sourceStart 1.96 s / sourceEnd 4.72 s（等长），渲染解码帧更改前后不同；拖 G2 替换镜头保存 assetId，新取段用 G2 人工有效入点 0.64 s、时间轴位置/长度保持；另一条成片全字段未变；非法源窗口被拒（409）且状态保持。`manual-shot-recovery`：人工片段入缺口并保存/刷新读回、空位拖入与撤销。`independent-export-versioning`：API 等长 trim、字幕/增益编辑后正式渲染，按源帧像素与帧数校验取段。 | 分割当前/分割工具；删除；拖移片段/非等长裁切；时间轴缩放；磁吸开关；撤销/重做 UI；相邻片段冲突与间隙处理；`review-guidance` 纯模型覆盖拆分/删除等但**不是 UI 操作**。 |
| R06 快捷键 | **部分通过** | `review-ux` 单测：`resolveReviewShortcut` 在 INPUT/contentEditable/组合输入/defaultPrevented 等条件返回 null（焦点守卫逻辑）。真实按键事件：`independent-review-editing` / `review-recheck` 对原片监视器滑块按 `Shift+ArrowRight`、`ArrowRight`、`Home`；`preview-proxy` 对详情播放头/入出点按 `Home`/`End`/`Shift+ArrowRight`/`ArrowRight`，实测 0.56 s / 11 帧等。 | 真实编辑器里按 空格、V、B、Ctrl/Cmd+B、N、Alt、左右逐帧、Shift+方向、缩放、删除、撤销重做；真实输入框/预览/弹窗/可调分隔线焦点下不误触；平台差异。均须 12 补。 |
| R07 换镜 | **部分通过（逻辑）/ UI 实操未验证** | `review-guidance` 单测+隔离 DB：预演取走/放入、取消、采用/过期校验、preview override（预览不写库）；`GET guidance` 只读；编辑推进 `revisionKey`；retry 后旧版 guidance unavailable；拆分/换片/裁切/删除/插入/补缺口/移序后 markers；等长可应用/不可应用原因。`review-ux`：draft 过期、采用校验、预览临时替换、标记布局导航。 | 真实编辑器内从配镜提示定位句子、点预演取走/放入、取消、采用、撤销/重做、刷新回读的完整 UI 流程；过期建议不能覆盖新编辑的真实 UI 操作。 |
| R08 补镜 | **通过（核心）；1 个 UI 段未验证** | `manual-shot-recovery` PASS：两处缺口草稿从缺口块“补镜”进素材库→调 in/out→应用到本句→保存后自动聚焦下一处→补最后一处后自动续做一次→刷新读回；坏媒体导入失败保留草稿且不改冻结输入；成功导入的新原片只入本句且留在素材池；池刷新通知后未保存取段保持。`gap-roundtrip` PASS：生成设置报“有缺口 1 条 / 脚本 2 M128”；“只选可生成”不创建请求；从缺口跳到原片、保存人工片段回来保留勾选/份数/设置且请求数不变。 | 替代镜头；`gap-preview` 因夹具造不出缺口失败（见既有失败 3），因此“从制作进度待补入口进入检查成片、跨占位继续播放/看到台词、批量确认只含同批就绪条”的 UI 段落需 12 用更新夹具或新测试复测。 |
| R09 属性 | **部分通过** | `independent-review-editing`：「画面」缩放滑块→`framing.scale=1.05` 保存；「字幕」改“审片修改后的字幕。”保存、刷新回读；「配音BGM」原声音量 -12 dB、配音 -6 dB、选配乐曲目、试听/停止、BGM -12 dB、淡入/淡出 0、取消“说话时压低音乐”、应用；保存值读回并经真实渲染解码验证原声/人声/音乐幅度比。`independent-export-versioning`：设置封面（资产/时间/取景）与包装（overlay-minimal、标题/副标题/卖点），正式视频封面与首帧匹配、清单含标题/字幕/包装。`independent-packaging` PASS：UI 选四个包装模板（随机/整批统一）、刷新固定；「包装」页确认模板；封面精调 dialog 改缩放 1.2 / 水平 0.12 / 截帧 0.52 s / 模板字体 / 标题“包装技术验收”，未应用不改当前成片，应用后读回、重启读回、预览配置一致；四个模板真实渲染 160 帧。 | 逐一巡检所有属性页签与入口；字幕样式其他字段/贴纸/LUT/画面调色的真实编辑；整批设置与单条覆盖/恢复全矩阵；锁定/恢复；字幕改字“不擅改发声内容”的直接断言（本轮字幕和音频分别读回，未断言未重新合成配音）。 |
| R10 保存与版本 | **部分通过** | `independent-review-editing`：修改后 reload 与 stop/start 重启读回 clips、subtitleCues、audioTimeline、music 与编辑修订一致；超验证窗口的 trim 返回 409 且输出不变；过期 `expectedEditRevision/outputVersionId` 返回 409；另一条成片全字段未变。`independent-review-recheck`：修改后变不可确认（partially_completed）→服务端复检→恢复可确认；批量中各条状态独立。`independent-export-versioning`：过期/未批准不能发布；修改后 `formalOutdated=true` 且旧正式版仍在。`output-versions`：两版列表、旧版镜头/字幕仍可读。`output-edit`：错误编辑不改变修订、旧设置兼容。 | 两个真实窗口并发提交/撤销冲突的 UI 操作（本轮为 API 过期 409）；准备任务进度更新时继续编辑；UI 撤销/重做回读；跨窗口冲突处理；需 12 补真实窗口场景。 |
| R11 审核 | **部分通过** | `independent-review-recheck`：手改后确认按钮禁用并显示“正在检查本次修改”，服务端复检后恢复可确认；确认第 1 条后第 2 条仍未批准；第 2 条旧越界片段被拒→该条被隐藏且确认禁用→点“前移 0.24 秒”自动复检→恢复可确认，第 1 条已批准不受影响。`independent-export-versioning`：未完成/未批准跳过；通过后改内容→不能沿用旧审核发布；重新确认后才 v3。`independent-batch-status`：UI 确认→导出；改 -9 dB→再确认→失败保留旧版→重试新版本。`independent-review-editing`：真实 UI 黄档自检 `single_char_subtitle` 过滤与点击跳转；`output-self-check` 单测通过。 | 红色项不随批量全选通过的真实批量审核操作；红/黄/灰三档在真实 UI 的完整呈现与组合；批量审核的更多组合。本轮未实测“红色不参加批量全选”。 |
| R12 导出 | **部分通过** | `independent-export-versioning` 7 项 PASS：未完成或未批准最新修改跳过发布；UI 勾选成片→“正式导出选中项”→真实正式渲染→自动发布；导出预览 `<video>` 可播放推进；实测响度 measured 并在 UI 显示 LUFS；视频/封面下载校验 checksum 与 Content-Disposition；ffprobe 验证视频 1080×1440、25 fps、预览帧数=20+时长×25、音频采样率 48000 Hz；封面与成片片头帧平均差<12；清单 CSV 仅当前版且含原脚本号/份次/校验/取段/字幕/包装；归档写失败不改旧文件/旧清单/旧正式版；重启后仍指向当前正式版、重复发布 `already_published`。`independent-batch-status`：真实 UI 导出失败（renders 占为文件）→“渲染失败，已停止自动导出”、旧成片字节不变→“重试导出”→新版本自动发布。`independent-packaging`：四模板真实渲染。`live-mixcut-export-progress`（组件+mock）：多选 3 条、进度/排队、防重复点击、503 恢复、自动发布、失败重试控件。 | 缺产品名、原片离线时的正式导出拦截；真实**多选 >1 条**的正式渲染（真实套件只选 1 条，多选仅 mock）；导出目标文件夹 UI（本轮只验证默认导出目录与清单/文件）；硬件编码真实失败回退（日志见 `h264_nvenc`，但无实测失败回退）；原生桌面导出/打开文件夹。 |
| R13 返修 | **通过（核心）** | `independent-export-versioning`：导出 v1 后复制批次并导出 v2 到同一目录的 `-v2.mp4`，旧 v1 视频/封面移入“旧版”且校验和保持；再次修改（-9 dB 与字幕）后 `formalOutdated`，未重审发布 skipped；修复后导出 v3，旧版含 v1/v2 四文件，清单只指向 v3；无修改重试 `already_published` 不产生 v4；重启后读回 v3 校验和、无新增模型调用、UI 可播当前正式版、封面下载匹配。`independent-batch-status`：发布后修改→再次审核→真实新版渲染失败（旧正式版保留）→重试导出新版本成功，期间 AI 调用不增。 | 新版渲染的媒体层失败（本轮真实失败是文件系统包装/目录故障，不是渲染器媒体失败）；多成片批次里“未修改成片无需重做”的显式断言。 |
| R14 兼容 | **部分通过** | `material-flow-acceptance` PASS：原路径大文件登记/同内容重定位、原片离线提示、代理不进正式来源、人工优先、停止续跑、重启读回；**v17 旧库**收敛后备份可读身份/绑定/编号/平台/旧七类用途/说明/区间/原声/运行记录/冻结快照。`preview-proxy` PASS：原片离线仍用代理定点保存。`independent-review-editing`、`independent-export-versioning`、`independent-batch-status` 均真实 stop/start 后回读；`independent-export-versioning` 用 `copyInputs: true` 复制批次并成功生成/导出第二批次。`output-versions`：旧版成片可读。 | 备份还原（本轮未重跑 schema-backup；t02 基线曾 2/2 通过）；历史托管副本与桌面端原路径重连的原生操作；桌面端重启/Electron；旧脚本/旧任务大规模真实历史库；工单 02 新字段上线后的旧卖点库兼容（12 必须在新旧 schema 合并后复测）。 |
| R15 新旧交接 | **部分通过 + 既有失败** | `independent-review-editing`：Excel 脚本表导入→生成设置→生成→两条可编辑成片→同一检查成片四区。`viral-review-edit` / `viral-review-confirm` PASS：真实 UI 审稿保存/重开、勾选→配镜确认→生成设置，日志注明 without ranking。`live-mixcut-script-review-edit` PASS：`script-append` 手写稿→审稿改标题/正文、搜索结果、重开/页签保留未保存选择（9.1 s）；该套件未进入生成设置。`manual-script-draft` PASS：TSV 手写稿解析/校验。`manual-shot-recovery`：缺口草稿补齐后自动续做。`independent-batch-status`：部分就绪先审就绪那条、失败/停止后已就绪条仍可审、失败重试只推进该条、新输入与旧成果隔离。`gap-roundtrip`：缺口→人工片段→设置更新。 | **失败**：`live-mixcut-script-handoff.playwright.test.mjs` 第 472 行（生成开始前不请求排序模型）失败，现有脚本表→写稿→审稿→生成交接的该断言在当前 HEAD 不成立，需 12 复测并交维护者判定。**未验证**：方案 C 新流程（02–11 尚未实施）；无详情页手动稿一路到正式导出；统一配音显式回退、跨阶段停止续跑等三条完整路径端到端。 |

## 必须由工单 12 补充验证的项（汇总）

1. **R01**：1280×720 与 1440×900 的四区完整布局；左右/上下分隔线真实拖动与恢复默认；旧/新批次切换成片。
2. **R02**：平台筛选、多选、定位、看原片、拖入非空轨道、退出推荐返回后的搜索/选中保持及约束矩阵。
3. **R03**：逐帧查看、编辑器内预览代理偏好、原声/人声/配乐试听与播放头同步（本轮只做了渲染后音频电平验证）。
4. **R04**：轨道显隐、波形、贴纸/包装轨、多选、成片行筛选、区间重复检查。
5. **R05**：分割（当前/工具）、删除、缩放、磁吸开关、拖移/非等长裁切、撤销重做、间隙/冲突处理。
6. **R06**：真实快捷键（空格、V、B、Ctrl/Cmd+B、N、Alt、逐帧、Shift+方向、缩放、删除、撤销重做）与输入框/弹窗/分隔线焦点实测。
7. **R07**：真实换镜 UI：提示定位→预演取走/放入→取消→采用→撤销/重做→刷新；过期建议不覆盖新编辑。
8. **R08**：`live-mixcut-gap-preview` 覆盖的进度面板待补入口/跨占位播放/批量确认排除草稿（本轮夹具未造出缺口）；替代镜头。
9. **R09**：逐页签属性巡检（字幕样式、贴纸、LUT/画面等）、锁定与恢复、整批/单条覆盖矩阵、字幕改字不改发声的直接断言。
10. **R10**：真实双窗口并发提交/冲突撤回；生成进度更新期间继续编辑；UI 撤销/重做。
11. **R11**：红/灰自检的真实 UI；红色项不随批量全选通过；批量审核组合。
12. **R12**：缺产品名、原片离线正式导出拦截；真实多选多条渲染；导出目标文件夹/桌面原生操作；硬件编码失败回退。
13. **R14**：备份还原、历史托管副本、桌面重启/原生重连、旧任务旧脚本与 02 新 schema 兼容。
14. **R15**：修复/重测 `live-mixcut-script-handoff.playwright.test.mjs` 第 472 行；更新 `gap-preview` 夹具后重测；无详情页手动稿到导出的完整路径；方案 C 新流程全部字段/步骤在 02–11 完成后的最终验收。
15. **桌面端**：本轮浏览器证据均为独立 Node 服务（standalone）+ headless Chromium，未运行 Electron 壳与原生文件选择器验收。
16. 本轮未跑全量 `npm test`/`npm run test:built`，12 仍须按仓库约定跑类型检查、静态检查、构建后测试及桌面启动。

## 证据文件索引

- 运行总表：[`editor-baseline/run-summary.txt`](editor-baseline/run-summary.txt)
- 环境记录：[`editor-baseline/environment.txt`](editor-baseline/environment.txt)
- 构建：[`editor-baseline/build.txt`](editor-baseline/build.txt)、[`editor-baseline/build.result.txt`](editor-baseline/build.result.txt)
- 代表性合成截图（均显示合成夹具数据，无用户素材）：
  [`screenshots/07-editing-edited-preview.png`](editor-baseline/screenshots/07-editing-edited-preview.png)、
  [`screenshots/08-packaging-production-packaging.png`](editor-baseline/screenshots/08-packaging-production-packaging.png)、
  [`screenshots/09-export-latest-edited-review.png`](editor-baseline/screenshots/09-export-latest-edited-review.png)、
  [`screenshots/09-export-first-formal-export.png`](editor-baseline/screenshots/09-export-first-formal-export.png)
- 所有 test/playwright 原始日志与失败尝试日志都在 `docs/verification/selling-point-summary-c/editor-baseline/`；
  日志均为 UTF-8 文本。测试中临时数据根与 `outputs/` 未提交并已清理。
