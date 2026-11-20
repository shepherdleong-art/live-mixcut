# 06: 升级兼容、完整流程与实拍验收交接

**What to build:** 在隔离的真实应用中验收完整素材流程，确认八类用途、正片边界和大文件原路径能力可以一起工作，旧任务和人工资料不受影响。随后用代表性实拍素材检验真实模型效果，并留下可控测试、真实模型和人工观感彼此分开的交接证据。

**Blocked by:** 01: 新增「氛围开头」并贯通素材资料；03: 首尾局部复核与现场口令证据；05: 大文件核验缓存、代理预览与重新定位

**Status:** ready-for-human

**Execution:** claimed

依据：[实施规格](../spec.md)。本票不修改或关闭任何父任务。

- [x] 以正式桌面／Web 构建、临时数据根、真实 SQLite、真实媒体和可控外部服务贯通原路径导入 → 分析归类 → 人工纠错 → 写文案／配镜 → 排时间 → 代理预览。
- [x] 验证从旧七类用途和旧画面分析方法升级后，素材身份、绑定、编号、平台、用途、说明、有效片段、原声引用、运行记录及冻结快照完整可读。
- [x] 应用升级、刷新、浏览和改分类的模型调用为零；只有显式分析才补新用途、正片边界或其他真实缺口。
- [x] 人工用途、人工说明、人工有效片段和人工清空均保留；重分析、缓存归类和边界复核不会覆盖人工值。
- [ ] 已确认脚本、运行中批次、冻结输入、旧成片和已导出文件不自动重排或改写；新资料只进入下一次明确发起的快照和生成。<!-- 冻结输入与“零隐式调用”已验证；已确认脚本、旧成片和已导出文件尚未造夹具，保持未勾选 -->
- [ ] 端到端结果证明公式、替代、补镜和结尾镜头都使用新有效片段，写文案和 AI 配镜看到八类用途，正式渲染读取原片而非代理。<!-- 前三项与正式来源解析已验证；真实正式渲染/导出未执行，保持未勾选 -->
- [x] 完整主线包含真实超过 256 MiB 的视频、原始文件名、同内容多来源、同名不同内容、原片离线及重新定位；正式任务数据库不被修改。
- [ ] 真实模型小样本至少覆盖 M1 类正常展示、M8 类开头遮挡、M56 类持续人物状态、离散动作、正片后喊 cut／好并撤镜；逐条记录入出点、误判和人工修正。
- [x] 真实模型调用只在执行时取得明确授权后进行；样本边界经用户确认前，不整批重跑现有 121 条素材，不宣称真实识别质量通过。
- [x] 可控服务测试、真实模型评估和人工观感分别记录；没有执行的项目明确标为未验证，不能用替身结果代替真实质量或真人验收。
- [x] 同步术语表中的固定八类、有效片段、原路径登记和预览代理，并追加架构决策说明对固定七类及动作起点等同有效片段起点约定的修订。
- [x] 文档明确 ADR-0001～0005 继续有效的部分，以及本规格取代的旧实现假设；没有通过改写旧 ADR 来隐藏规则变化。
- [x] 完成相关素材分析、分类、绑定、原声、排时间、生成快照、迁移、媒体和代理回归，以及桌面编译、类型检查、静态检查和生产构建。
- [ ] Windows 原生流程留下截图、接口回执、模型调用记录、源文件哈希、Range／核验证据和重启回读；其他平台未实际执行时明确标注未验证。<!-- 哈希、回执、Range、重启回读已验证；真实桌面 GUI 截图和原生点击未执行，保持未勾选 -->
- [x] 默认验收不正式导出、不部署、不停止用户正在运行的桌面应用；如需真实导出或正式任务补跑，另行取得明确同意。


## Comments

- 2026-11-14 可控服务验收与升级兼容完成。分支 `spec/06-integration-acceptance`，基于集成分支 tip `92f80b7`；实现提交 `06d1384`。验收记录见 `docs/verification/material-usage-effective-ranges.md`。
- 新增 `scripts/live-mixcut-material-flow-acceptance.test.ts`：真实临时数据根、真实 SQLite、真实 FFmpeg／FFprobe、真实 Web／桌面回环路由；画面、文本归类和原声识别使用可控替身并记录调用次数。命令 `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-flow-acceptance.test.ts`，结果 `PASS ... 19s`、`1/1 通过`。
- 实际贯通（可控证据）：桌面密钥路由登记真实 388.7 MiB、sha256 `b30ccbe168dec60314c554c8e17c2a207c342d8ccbb9c3f58ce9c1069363653f` 的原片（编号 M1、绑定、原片哈希/大小/mtime/目录清单不变、无托管复制）→ 显式分析七条素材（八类用途含 `atmosphere_opening`、正片边界、首尾复核、口播原声引用）→ 八类文件夹浏览/身份去重计数/人工纠错/人工清空 → `readViralMaterialCatalog` 与写文案快照读到氛围开头 → 人工用途/说明/区间在删除分析后重分析仍保留 → 升级/刷新/浏览/改分类/预览 0 模型调用 → 停止后迟到结果不落库、续跑只补缺口 → 直放 `206/original`、代理 `206/proxy` 且代理只在受控缓存、原片目录不变 → 原片离线提示、同内容重新定位恢复、不同内容 `409` → 生成快照与排时间中公式/替代/补镜/片尾/动作完成 +0.5 秒均不越有效片段 → `closeDb` 重开回读。
- 升级兼容（可控证据）：独立 v17 旧库升级到 v18；旧七类用途、`folders/1`、`action-frames/1`、人工说明/平台/有效片段、原声引用、运行记录和冻结请求均完整可读；旧画面方法只作 legacy 说明，有效片段 `0/0`，缺口检查仍视为未完成，不冒充现行边界。
- 相关回归：21 项主批次 `19/21 通过`；另 `live-mixcut-original-filename-import` 通过。基线失败：`live-mixcut-material-analysis-concurrency` 的 `3 !== 4`（Windows 慢机时序，main 上同样失败，不放宽断言）；`live-mixcut-media-lifecycle` 的 `audio probe child was not registered`（Unix shell 包装脚本在当前 Windows 无法登记子进程）。跨票测试未同步已修复：`live-mixcut-original-speech-reference` 原先断言最新迁移为 v17，现已改为“包含 v17、最新为 v18”（集成提交 `1d279f7`），修复后 `PASS 57s`。
- 静态检查与构建：`npm run typecheck` 通过；`npm run lint` 0 error、15 条既有 warning；`npm run build:desktop` 通过；`npm run setup:packaging` 通过（HyperFrames 0.8.134 / Chrome 152.0.7977.30）；`npm run build` 通过（`✓ Compiled successfully`、`✓ Finished TypeScript`、standalone `server.js` 与静态资源已发布），仅 1 条既有 Turbopack NFT 追踪 warning。
- 真实模型（小样本已执行，用户授权后）：2026-11-14 用 `GPT-5-6-Luna-Standard` 对 TDY236 六条真实原片做小样本评估，逐条记录入出点、复核依据和疑似误判；没有整批重跑 121 条。用户仍未逐条确认边界，人工修正和全片有效比例统计未完成，因此对应验收项保持未勾选。
- 人工观感与原生 GUI（未验证）：真实桌面选择器点击与截图、HEVC/10bit 播放、数 GiB 相机原片、真实正式渲染/导出、其他平台均未执行，已在验收记录中明确标注。
- 本票保持 `Execution: claimed`（真实验收未完成）；未改父任务，未合并回集成分支。


- 2026-11-14 双轴代码审查后修正：合并 `spec/review-fixes`（集成提交 `e9ac36d`，修正提交 `17efd5a`），修了复核触发/窗口、`audioUsed` 语义、分析/原声核验快速路径、代理 `pending` 状态、桌面导入单条超时/取消、桌面路由复用与同源校验、ADR/注释清理和验收文档补充；明确不修真实模型/GUI/正式导出、代理后台队列、浏览时来源健康刷新、v17 旧方法补边界、口播纯画面缺口提示等，理由已写入验收文档。
- 最终回归（修正并合并后）：`live-mixcut-material-flow-acceptance`、`boundary-review`、`linked-preview-verification`、`desktop-linked-import`、`effective-boundary`、`material-analysis`、`material-atmosphere-opening`、`material-auto-classify`、`material-folders`、`material-view`、`material-details`、`material-bindings`、`material-drop`、`material-bulk-undo`、`source-speech`、`material-speech`、`scheduling`、`generation-material-snapshot`、`migration-compatibility`、`original-filename-import`、`original-speech-reference` 共 **21/21 通过**（`material-speech` 的 Windows 并发时序窗口在提交 `b8105d6` 再放宽后通过）。`live-mixcut-material-analysis-concurrency.test.ts` 仍是 main 上同样的 `3 !== 4` 基线失败（放宽窗口会超过测试运行器 240 秒上限，未改弱断言）；`live-mixcut-media-lifecycle.test.ts` 是 POSIX 包装脚本在当前 Windows 的环境限制。
- `npm run typecheck` 通过；`npm run lint` 0 error、15 条既有 warning；`npm run build:desktop` 通过；`npm run setup:packaging` + `npm run build` 通过（exit 0，`Standalone static assets synced.`）。
- 未勾选项：用户对六条真实样本边界的逐条确认与人工修正、全片有效比例统计、是否补跑 121 条、真实桌面 GUI（含“停止本次导入”点击与截图）、真实 HEVC/10bit 播放、数 GiB 原片、正式渲染/导出、其他平台、旧成片夹具。本票保持 `Execution: claimed`。
- 环境事件：一名实施者误通过 worktree junction 删除了主仓库 `node_modules`，已用 `npm ci --ignore-scripts` 重建并重建 better-sqlite3/ffmpeg-static/electron；`package-lock.json` 未变化，主仓库依赖已验证可加载。最终清理 worktree 时先删除 junction 再移除目录。

- 2026-11-14 用户明确允许“用真实样本跑测试”后，执行真实模型小样本评估：模型 `GPT-5-6-Luna-Standard`（公司 LiteLLM + COS），TDY236 六条真实原片只读链接到临时资料集合，复用正式库词级原声缓存，不新增 ASR；6 样本各 1 次全片观察 + 1 次首尾复核，共 12 次视觉调用（M8 冒烟复跑另 2 次），未整批重跑 121 条。
- 结果：M8 从旧方法 0–9.43s 整段修正为 `reviewed_partial` 3.00–9.43s（门框遮挡结束处起，目视 0.5s 门框、3.0s 完整）；M1/M56 保持整段有效；M52 尾部收紧到 8.13s（手离画）；M104 人物离画后仍判整段、M54 尾部口令但判整段，两条列为需人工确认的可能漏收紧。六条全部 `usedAudioEvidence=false`，新用途 `atmosphere_opening` 在真实画面生效。
- 证据：`docs/verification/material-usage-effective-ranges.md` 的真实模型章节、`docs/verification/material-usage-effective-ranges/real-model-results.json` 与六张抽查帧（M8 0.5s/3.0s、M52 8.0s/8.5s、M104 5.0s、M54 3.0s）。
- 仍未勾选：用户对六条边界的逐条确认、人工修正记录、全片有效比例统计、是否补跑 121 条、真实桌面 GUI 截图。保持 `Execution: claimed`。
- 2026-11-15 用户确认按当前六条真实样本结果接受（M104/M54 不调整，人工修正 0 条，整段有效 4/6），并授权新建批次补跑 121 条。已创建 `20261115-B店-TDY236-实拍混剪-PUIKIN-正片边界补跑`（batchId `be70418e-36a6-431e-a5b2-d262cba66b42`，collection `f0072349-734b-44dc-8924-0c9b8c9b1724`，121 条绑定；旧批次无人工用途/说明/区间可继承）。真实分析已于 2026-11-15 启动，进度和结果以工作台运行记录为准；用户将在工作台逐条验收。本票保持 `Execution: claimed`，验收结果由用户确认后另记。
- 2026-11-15 补跑完成：`be70418e-36a6-431e-a5b2-d262cba66b42` 运行 `completed`，121/121 成功、0 失败，用时 21 分 07 秒。边界：reviewed_entire 92、reviewed_partial 27、partial（未触发复核）2（M88/M91）；只裁开头 9、只裁结尾 19、首尾都裁 1。用途：atmosphere_opening 102、atmosphere_ending 63、selling_process 56、experience_process 52，其余开头/促销为 0；零用途 1 条 M46。usedAudioEvidence 0 条，本批边界均由画面证据成立。结果文件 `docs/verification/material-usage-effective-ranges/rerun-result.json`、`rerun-summary.json`。等待用户在工作台逐条验收；atmosphere_opening 102/121 偏多、M23/M85 等尾部收紧 3 秒以上、M88/M91 未复核为重点抽查项。
