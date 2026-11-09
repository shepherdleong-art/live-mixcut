# 工单 11（规格「爆文脚本配镜」01～09）：AI 写脚本技术验收

日期：2026-11-09。集成分支 `integration/viral-script`，基线 `8b4ea9b`。
规格：[.scratch/爆文脚本配镜/spec.md](../../.scratch/爆文脚本配镜/spec.md)；任务索引：[issues/README.md](../../.scratch/爆文脚本配镜/issues/README.md)。

## 范围与结论

本记录覆盖工单 01～09：ADR/术语表、素材清单平台标注与分组、配镜计算纯模块、爆文模板库、详情页与卖点库、卖点对照素材和口播、写文案、配镜审脚本表和确认、审脚本表里修改。工单 10「真实素材验收」需要用户同意后调用真实收费模型并看片，仍是 `ready-for-human`，不在本记录范围。

技术验收全部通过：类型检查、ESLint、生产构建、全部专项阶段测试、6 组生产浏览器验收，以及 56 项实拍回归中的 55 项。唯一失败的 `live-mixcut-export-identity.test.ts`（`already_published` vs `published`）在基线 `8b4ea9b` 的干净工作树同样复现，是既有问题，不由本功能引入，也未修改。

## 实现与来源

- **01 文档**：`docs/adr/0003-实拍混剪脚本可由AI按爆文模板改写并逐行配镜.md`；`GLOSSARY.md` 新增详情页、卖点库、爆文模板、爆文改写、配镜、AI 脚本、审脚本表、重合度、平台标注、素材分组，并改「编号公式」「辅助 AI」。
- **02 素材清单**：`lib/live-mixcut/formula/parse.ts` 读出文件名第 3 段素材分组、第 4 段平台标注（抖快→抖音，全平台/没写=不限）；`lib/live-mixcut/viral/platforms.ts`、`material-catalog.ts` 按平台给出写文案/配镜用清单；「分析素材」清单和右侧详情显示分组与平台。
- **03 配镜计算**：`lib/live-mixcut/viral/planner.ts`、`copy-check.ts` 纯函数模块，实现贴合门槛 50%、前 5 个够贴挑用得最少、查重上限、开场/口播文件不重复、结尾全景、题材只在别的平台、会插补镜、按份次轮转与少出，以及数字/说法/被勾掉卖点/限定/要你定检查；整批重合度报告按素材 70%＋顺序 20%＋配乐 5%＋封面底图 5%（后两项未定按 0 计）。
- **04 爆文模板库**：`lib/live-mixcut/viral/template-import.ts`、`templates.ts`、`app/api/viral-templates/**`、设置页「爆文模板库」；列名识别、可用/不可用/待检查判定、版本、停用、按品类推荐、文风缓存。真实模板表核对 380 行 / 376 可用 / 3 不可用 / 1 待检查。
- **05 详情页与卖点库**：`lib/live-mixcut/viral/tiling.ts`（宽 1024、约 1024 高、12% 重叠、超 50 片自动加高；1200×59589 → 42 片）、`detail-page.ts`、`selling-points.ts`、`selling-point-rules.ts`；看图提取、去重、证据复看、跨页同商品拦截、限定、版本、勾选、停止/继续/退出标记；第一步脚本来源二选一。
- **06 卖点对照**：`lib/live-mixcut/viral/comparisons.ts`；卖点「有镜头 N 段/例子/补拍参考」、全部口播台词与「要你定」、按内容缓存、输入变化后「重新对照」、素材没分析完跳过；作为「提取卖点」运行最后一步。
- **07 写文案**：`lib/live-mixcut/viral/copywriter.ts`、`copy-run.ts`；爆文改写 11 步链、每秒 4 字口径（15 秒=60 字）、写时附本平台素材清单与全部口播台词、口播台词保护、按句切行约 18 字、整批判重（整句/前 14 字/相似度 72%，口播豁免）、参考文案连续 12 字残留硬门禁、结尾 CTA 硬门禁、每条约 12 次调用上限、并发 2、停止/继续/单条重试、文风缓存。
- **08 配镜审表确认**：`lib/live-mixcut/viral/schedule.ts`（每条一次文本模型排序，≤20 候选、0～10 分、平台与画面分析过滤、内容缓存）、`review.ts`（审表视图、三档标记、重合度报告、导入脚本表同口径基线）、`confirm.ts`（六列 xlsx 走现有脚本导入并确认，幂等）；确认后第二步列出脚本，AI 脚本每行固定 1 份（服务端与界面都固定）。
- **09 审表修改**：`lib/live-mixcut/viral/review-edit.ts`、`app/api/live-mixcut/viral/review/edits/**`；只看有标记筛选、改文案后立即重检查并只重配这一行、同文案几份一起改、从候选取镜头重算查重与报告、删除、补写（未用模板＋整批去重）、确认后开新修订。

## 红绿与测试证据

阶段测试（`node scripts/<name>.test.ts`，真实 SQLite/文件/FFmpeg，外部模型全部假回答）：

- `viral-material-catalog`、`viral-planner`、`viral-copy-check`、`viral-templates`、`viral-selling-points`、`viral-comparisons`、`viral-copywriter`、`viral-copy-run`、`viral-schedule`、`viral-review-confirm`、`viral-review-edit` 全部通过。
- 配镜测试覆盖：一批各 1 份、同文案 3 份、查重上限 0/1/2、门槛 0/50/70%、平台过滤与题材只在别的平台、口播版本选择、开场不重复、同片不重复、结尾镜头、会插补镜、少出份数、手动换镜头不连累后面的行，以及固定种子随机批次逐条检查五条硬规矩。
- 文案检查覆盖：数字范围与推算数字、说法依据、被勾掉卖点、限定、口播「要你定」。
- 写文案覆盖：口播台词保护、切行、结尾硬门禁、残留重写与失败、整批判重重写与失败、调用上限、停止继续、文风缓存。
- 确认覆盖：确认后 `readFormulaInputs` 六列与等价导入完全一致，选片和定声音读到的内容一致；未确认前生成检查拦住；幂等；AI 脚本每行固定 1 份。
- 编辑覆盖：改文案只重配一行（其他成片镜头不变）、几份一起改、换镜头报告变化、删除、补写去重、确认后开新修订且旧确认仍生效。

生产浏览器验收（`npm run build` 后 `node scripts/<name>.playwright.test.mjs`，隔离数据根 + 本机回环假模型，不调用真实收费模型）：

| 测试 | 覆盖 | 结果 |
| --- | --- | --- |
| `viral-templates.playwright.test.mjs` | 导入 xlsx、报告、列表、筛选、搜索、停用与刷新回读、版本 v2 保留 v1 | 通过 |
| `viral-selling-points.playwright.test.mjs` | 脚本来源二选一、详情页导入、提取、限定、勾选、换批次回读、版本、停止/继续、重启回读 | 通过 |
| `viral-comparisons.playwright.test.mjs` | 有镜头数与例子、补拍参考、口播台词与要你定、重新对照、版本变化、缺分析提示、提取最后一步自动对照 | 通过 |
| `viral-copywriter.playwright.test.mjs` | 设置、预估、写脚本、列表、停止、继续 | 通过 |
| `viral-review-confirm.playwright.test.mjs` | 审表与报告、配镜、确认、第二步列出脚本与保存设置 | 通过 |
| `viral-review-edit.playwright.test.mjs` | 只看有标记、改文案、只重配一行、换镜头、删除、补写、确认、开新修订 | 通过 |

全量回归：`node scripts/live-mixcut-port/run-tests.mjs --all` → **55/56 通过**；唯一失败见上文既有问题。`npx tsc --noEmit`、改动文件 `npx eslint`、`npm run build` 均通过。

各工单的详细证据和截图在 `outputs/verification/0X-viral-*`（本地产物，不进 Git）：05-selling-points、06-viral-comparisons、07-viral-copywriter、08-viral-review-confirm、09-viral-review-edit。测试过程没有读取或修改 creative studio 的业务库、配置和代码；开发期参考的算法笔记在 `.scratch/爆文脚本配镜/notes/cs-*.md`。

## 代码审查整改（工单 11）

01～09 合入后按 `code-review` 做了 Standards 轴和 Spec 轴并行审查，问题记在 [11-代码审查整改.md](../../.scratch/爆文脚本配镜/issues/11-代码审查整改.md) 并全部修完：

- **Standards**：重合度公式从 `review.ts` 收回 `viral/overlap.ts` 一个纯模块，planner 与导入脚本表基线共用；`review-edit.ts` 不再重复字数/时长常量；所有 viral API 路由共用 `app/api/live-mixcut/viral/http.ts` 的 projectId/batchId/readBody；生产代码去掉 `as never`；`write-estimate.ts` 常量名改正（`VIRAL_WRITE_MAX_COPIES_PER_SCRIPT` / `VIRAL_WRITE_MAX_SCRIPTS`）。
- **Spec**：审表每行补「卖点依据」；「提取卖点」按钮旁显示预计 10～20 次看图调用和大概时间；自动挑模板用报告类目 + 产品名/卖点事实匹配子类目，同子类目优先真正生效；planner 新增 `fixedPicks`（固定原镜头但不加「手动指定」灰标），重配一行不再污染整批标记；写文案每个平台只拿它能用的口播文件 `voLine`（`speechText` 只作参考），并只把正文计入每秒 4 字；「需要重新配镜」不再阻止确认（改为提示），口播行允许改文案（加黄标提醒原片可能对不上）。
- 整改后复跑：11 个 viral 阶段测试、6 个 viral 生产浏览器测试、`npx tsc --noEmit`、`npm run build` 全过；全量回归仍为 55/56（仅上述既有失败）。

## 真实素材验收（工单 10，2026-11-09）

用户同意后，在真实数据根用 PS866 详情页和素材执行了一遍完整流程（新批次 `eabdd63a-272a-4eec-af02-63426f539b34`）：

- 卖点：42 片详情页，34 条原始事实 → 证据复看后整理成 7 条卖点（rev 1）；6 条有镜头、1 条要补拍、4 句口播要你定。
- 写文案：20 条全部尝试，16 条可用、4 条失败（1 条首稿结构不合格、3 条判重），失败均已单条重试两轮。
- 审表与配镜：16 条进入审表，排出 11 条成片、5 条少出（同平台开头口播重复）；红 0、黄 138、灰 2。
- 生成与导出：11 条全部通过制作检查、审核通过并导出到「成片」文件夹（11 个 mp4 + 11 张封面 + 清单.csv，总时长 195.8 秒）。
- 模型调用：卖点提取成功一轮 30 次 / 743 秒（累计 8 次运行 158 次 / 72.7 分钟）；写文案 199 次 / 31.1 分钟；配镜 16 次 / 3.1 分钟；AI 判断 11 次；TTS 51 次。
- 重合度：本批 non-VO 最高共用 1 段、单镜头最多 3 次、开场 11 种；300 条基线为最高共用 3 段、单镜头最多 15 次、开场 93 种。
- 验收中修掉 5 个真实环境才暴露的问题（长图输出上限/重试、证据复看重试、JSON 裸换行、整理兜底、切行后结尾误判），详见工单 10 Comments 的提交清单。

用户看片与四个默认值确认仍在工单 10 上进行；工单保持 `ready-for-human`。

## 看片反馈整改（工单 12，2026-11-09）

用户看片后提出 4 类问题：动作镜头只拍到准备/开始、字幕带逗号句号、封面拿第一镜头第一帧且标题带型号、封面小标题和包装只有单字。整改：

- 排片把分析结果的 `action.startUs..doneUs` 写入保护区间，镜头长度至少覆盖动作完成；补镜从动作结束后取；`SCHEDULING_VERSION` 升到 `formula-scheduling/3` 防止复用旧排片。
- 自动字幕去掉中文逗号、句号、问号、顿号等，数字小数点保留。
- 封面优先「整体外观 + 无人出镜」全景产品镜头，取代表帧/中段帧；标题按 AI 脚本份次取，缺标题回退卖点短句，不再回退型号。
- 包装主/副标题和 point1-3 用卖点库短句，按脚本主题匹配。
- 公司 LiteLLM 外网不可达时，设置 `LIVE_MIXCUT_JUDGMENT_FALLBACK_PROVIDER=gemini` 可显式启用 Gemini 作为 AI 判断备用；判断记录保存实际使用的 provider。

真实 v2 批次 `0044669a-244f-4492-94f4-b0ec99b483b6` 重新导出 11 条：动作准备/开始误用 0 处，字幕无标点，11 张封面均为全景产品镜头且标题无 PS866，包装无单字。证据在 `outputs/verification/10-real-acceptance/v2/`（covers-final.jpg、frames-final.jpg、technical-qc.json）。受影响测试全部通过，`tsc --noEmit` 和生产构建通过。

## 边界与后续

- 本轮隔离测试全部使用隔离临时数据库、合成素材/文案与假模型响应；没有调用真实收费模型、没有用用户真实详情页和素材、没有真实出片。
- 工单 10 的真实素材验收已执行并完成看片反馈整改（见上节），等待用户复核 v2 成片后关闭。
- `live-mixcut-export-identity.test.ts` 的既有失败与本功能无关，建议由对应模块的维护任务单独处理。
