# 方案 C · 工单 12 验收矩阵（R01–R15、全链路与三路径）

> 2026-12-19 复验更正。下文记录工单 12 当时的结果。`c91e4da` 已含 02–11，不能用于排除整个 PR 的回归。以 `main` 的 `a52d823` 独立构建对照，原先失败的 8 项在主线均通过。修复结果及真实模型验证见 [PR #21 复验](./pr21-acceptance.md)。

[主报告 t12.md](./t12.md) · [改前基线 baseline.md](./baseline.md) · [改前剪辑/导出基线 editor-baseline.md](./editor-baseline.md) · [回归清单](../../../.scratch/selling-point-summary-c/editor-regression.md)

- 分支/起点：`summary-c/t12`（起点 `c91e4da`，领取 `0965d61`）；所有改后证据均在最终构建（`npm run build` + `npm run build:desktop`）与最终 TS 上复测。
- 证据根：`docs/verification/selling-point-summary-c/after-t12/`。改前列只引用 02 改前基线（`editor-baseline.md` / `baseline.md` 与 `editor-baseline/`、`baseline/`），非 02–11 的票内证据；改前列「未验证」者即改前确实未测。
- 结果口径：**通过** = 清单要求的核心行为均有本轮真实 UI/API/渲染实测；**部分通过** = 关键行为已实测通过但清单仍有子项未实测（遗留列明）；**未验证** = 本轮无真实实测证据。

## 一、R01–R15 逐行复测

| 编号 | 起始批次与状态（改前） | 动作（本轮） | 预期 | 改前证据 | 改后证据 | 结果 | 遗留问题 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R01 布局 | 旧/新批次、四区工作台；改前部分通过（1800×1200 四区可见；1417×900/620 顶栏不重叠） | `editor-gaps`：1440×900 与 1280×720 打开检查成片；三处 `role=separator`（左栏宽/右栏宽/上下比例）键盘调整并 Enter 复位；截图；`scheme-c-delivery` 1440×900 全流程；`export-versioning`/`batch-status` 切换批次 | 四区仍可用、可调分区/恢复、切换成片不挤掉预览/检查器/素材池/时间轴 | `editor-baseline.md` R01（未测 1280×720/1440×900 与调整；`independent-review-editing` 1800×1200、`batch-status` 1417 视口） | `after-t12/editor-gaps/{report.json,layout-1280x720.png,layout-1440x900.png}`；`after-t12/scheme-c-delivery/02-review-four-regions.png`；`after-t12/logs/batchFinal.txt` | 部分通过 | 分隔线鼠标拖动未单独实测（键盘调整/复位通过）；旧/新批次切换在套件中通过但未在 1280×720 旧批次单独截图 |
| R02 素材池 | 旧/新批次；改前部分通过（文件夹筛选、拖卡片换镜、纯函数搜索/退出推荐） | `review-editing`：默认全部素材/10 个用途按钮、点「钩子开头」「体验过程验证」筛选 G2、素材池卡片拖到时间轴替换并保存；`manual-shot-recovery`：缺口处素材池拖入/保存/撤销/新导入仅入本句；`review-ux` 单测：搜索过滤/推荐排序/退出推荐回全部保留搜索与选中 | 搜索/文件夹/平台筛选、多选、添加、定位、看原片、拖入时间轴、退出推荐再返回、约束不因推荐为空失效 | `editor-baseline.md` R02（文件夹/拖入/单测；平台/多选/定位/看原片/退出推荐真实 UI 未测） | `after-t12/independent-review-editing/`、`after-t12/manual-shot-recovery/`、`after-t12/logs/unit-focused.txt`（`review-ux` PASS） | 部分通过 | 平台筛选、多选 UI、编辑器内「看原片」、退出推荐返回后的真实 UI 选中保持未单独实测 |
| R03 播放 | 旧/新批次；改前部分通过（预览播放/暂停/seek/无空帧；导出播放器；代理套件） | `scheme-c-delivery`：检查成片真实播放推进>1s 再暂停；`review-editing`：播放/暂停/seek/切点前后采样无空帧/换镜后颜色同步；`export-versioning`：正式成片播放器推进>4s；`editor-gaps`：Space 播放/暂停、→ 1 帧、Shift+→ 10 帧；`preview-proxy` PASS；`preview-two-track` 单测 PASS（真实 ffmpeg 音频） | 播放/暂停/时间码/逐帧/切镜/代理偏好/原声人声配乐试听/音量/调平回退 | `editor-baseline.md` R03（逐帧/编辑器内代理偏好/原声人声配乐逐项试听未测） | `after-t12/scheme-c-delivery/`、`after-t12/editor-gaps/report.json`、`after-t12/independent-review-editing/`、`after-t12/independent-export-versioning/`、`after-t12/preview-proxy/`、`unit-focused.txt`（`preview-two-track` PASS） | 部分通过 | 编辑器内预览代理偏好切换、实拍原声/配音/配乐分别实际发声试听（BGM 试听按钮已实测、音电平已渲染验证）未在编辑器内逐项实测 |
| R04 多轨 | 旧/新批次；改前部分通过（时间轴可见/镜头替换/字幕 cue/音频轨数据） | `editor-gaps`：选中镜头块、Ctrl+B 分割生成新镜头块、删除/撤销、DOM 与 arrangement 双侧计数；`review-editing`：字幕 cue 选中改字、画面/声音轨道数据与真实渲染解码；`manual-shot-recovery`：缺口处补入新片段；`preview-two-track` 单测；`scheme-c-delivery` 4 镜头/4 字幕/4 配音轨真实渲染 | 视频/音频/字幕/贴纸/包装轨操作、显隐、波形、多选、成片行筛选、区间重复检查保留 | `editor-baseline.md` R04（轨道显隐/波形/多选/成片行筛选/重复检查/贴纸包装轨未测） | `after-t12/editor-gaps/report.json`、`after-t12/independent-review-editing/`、`after-t12/scheme-c-delivery/`、`unit-focused.txt`（`preview-two-track` PASS） | 部分通过 | 轨道显隐按钮、波形显示、多选、成片行筛选、区间重复检查控件、贴纸/包装轨真实操作未本轮实测（`review-guidance`/`review-ux` 单测覆盖聚合/导航逻辑） |
| R05 剪辑 | 旧/新批次；改前部分通过（等长源区间修剪、拖入换镜、非法区间 409） | `editor-gaps`：真实 Ctrl+B 在播放头分割选中镜头→Ctrl+Z 撤销→Ctrl+Shift+Z 重做→再撤销；选中镜头 Delete 删除（保留空位）→Ctrl+Z 恢复；N 磁吸开关；`review-editing`：原片监视器 Shift+→/→ 等长移源区间 1.96s、拖入替换按有效入点 0.64s、非法窗口 409 保存不变；`scheme-c-delivery` 真实 UI 改字幕/配音增益；`review-guidance` 单测拆分/裁切/删除/插入等 | 拖移/入出点/裁切/分割当前/分割工具/删除/缩放/磁吸/边界/相邻片段/冲突/间隙/保存回读 | `editor-baseline.md` R05（未测分割/删除/缩放/磁吸开合/撤销重做 UI；相邻冲突仅单测） | `after-t12/editor-gaps/report.json`、`after-t12/independent-review-editing/`、`after-t12/scheme-c-delivery/report.json`、`unit-focused.txt`（`review-guidance` PASS） | 部分通过 | 鼠标拖移非等长片段手柄、时间轴缩放手势/±键、相邻片段冲突与间隙的真实 UI 操作、Alt 临时关闭磁吸未实测 |
| R06 快捷键 | 旧/新批次；改前部分通过（原片监视器 Shift+→/→/Home；守卫纯函数；未真实按编辑器快捷键） | `editor-gaps`：真实 V/B/N、→ 1 帧(+0.04s)、Shift+→ 10 帧(+0.4s)、Space 播放/暂停、Ctrl+B/Ctrl+Z/Ctrl+Shift+Z/Delete；分隔线焦点 B/Delete 不误触、不移动播放头；字幕输入框焦点不误触；原生快捷键弹窗（`aria-modal`）内 B/Delete 被隔离；`review-ux` 单测守卫 INPUT/contentEditable/弹窗/组合输入等 | 键位表保留、输入框/预览/弹窗/分隔线焦点不误触底层剪辑命令 | `editor-baseline.md` R06（仅单测与监视器键；真实键位未测） | `after-t12/editor-gaps/report.json`、`after-t12/editor-gaps/layout-*.png`、`unit-focused.txt`（`review-ux` PASS） | 部分通过 | 时间轴缩放 +/− 键、Alt 按住临时关闭磁吸、Escape 取消拖动/关闭弹窗、macOS ⌘ 与 Windows Ctrl 跨平台差异未实测 |
| R07 换镜 | 旧/新批次；改前逻辑单测通过但真实 UI 未验证 | `review-guidance` 单测+隔离 DB：预演取走/放入、取消、采用/过期拒绝、preview override 不写库、编辑推进 revisionKey、拆分/换片/裁切/删除/插入/补缺口/移序后 markers；`review-recheck`：真实 UI 改后不可确认→复检、越界旧片段被拒隐藏→前移修复→恢复可确认，其他条独立；`review-editing`：真实 UI 从素材池拖入换镜保存、撤销/重做？编辑预览解码与另一条未变 | 提示定位句子、预演取走/放入、取消再采用、撤销重做、刷新回读、过期建议不覆盖新编辑 | `editor-baseline.md` R07（单测/DB 通过，真实 UI 完整流程未验证） | `after-t12/independent-review-recheck/`、`after-t12/independent-review-editing/`、`unit-focused.txt`（`review-guidance` PASS） | 部分通过 | 配镜提示面板「定位句子→预演→取消→采用→撤销/重做→刷新→过期建议」的完整真实 UI 单链未本轮实测（单测/DB 与换镜/复检 UI 通过） |
| R08 补镜 | 旧/新批次；改前核心通过、`gap-preview` UI 段因夹具无缺口未验证 | `gap-preview`（修复夹具后）：真实进度待补入口→检查成片定位第 2 句缺口→跨占位播放头继续走、占位卡/台词/配音状态在→「全选」只选就绪 1 条、缺口不可勾选→待补镜筛选仅 1 条→刷新读回；`manual-shot-recovery`：两处缺口从块「补镜」调 in/out→应用到本句→保存自动聚焦下一处→补齐自动续做一次→刷新读回；坏媒体导入失败保留草稿；成功新原片仅入本句、不新建绑定/不改冻结输入 | 待补镜草稿/缺镜句/拖入合格素材/调范围/保存/续做/替代镜头/原有时间约束/缺口不靠静帧或错动作掩盖 | `editor-baseline.md` R08（核心 PASS；`gap-preview` 夹具失败未覆盖进度入口段） | `after-t12/gap-preview/`（最终复测 PASS 16.5s）、`after-t12/manual-shot-recovery/`（PASS 32.9s）、`after-t12/logs/batchFinal.txt` | 部分通过 | 替代镜头真实 UI 未单独补测（缺口补齐/续做/刷新/坏导入保留已通过） |
| R09 属性 | 旧/新批次；改前部分通过（画面缩放、字幕改字、原声/配音增益/BGM、包装/封面/模板） | `review-editing`：画面缩放 1.05、字幕改字保存/刷新/重启回读、原声 -12dB、配音 -6dB、BGM 选曲/试听/停止/音量/淡入淡出/关压低/保存，真实渲染解码验证音画与幅度、设置封面/取景/包装模板标题/字幕；`independent-packaging`：4 模板随机/整批统一、刷新固定、包装页确认、封面精调（缩放/水平/截帧/字体/标题）、应用/重启读回、真实渲染 1080×1440/25fps/160 帧；`scheme-c-delivery` 字幕/配音增益；`editor-gaps` 修复配音增益回读 | 遍历所有原属性页签与入口；字幕文字/样式、配音/BGM、包装模板贴纸、封面帧/标题、画面/LUT；整批设置/单条覆盖/锁定恢复；字幕改字不擅改发声 | `editor-baseline.md` R09（部分属性；完整巡检/贴纸/LUT/整批单条覆盖矩阵/锁定恢复/改字不改发声直接断言未测） | `after-t12/independent-review-editing/`、`after-t12/independent-packaging/`、`after-t12/scheme-c-delivery/`、`after-t12/editor-gaps/` | 部分通过 | 字幕样式完整字段/字体、贴纸、LUT/调色、整批与单条覆盖/锁定恢复矩阵未逐项真实 UI 实测；字幕改字不改发声未做直接断言（仅分别回读） |
| R10 保存与版本 | 旧/新批次；改前部分通过（刷新/重启回读、409 过期、undo/redo 的 API/单测） | `editor-gaps`：真实双窗口 B 页保存新字幕修订 → A 页旧修订修改提交被 409 拒绝，弹出真实 alert「成片已被修改或缺少当前版本修订，请刷新后重试」，B 修订保留、A 不覆盖，A 刷新读回 B；`review-editing`：手改后 reload 与 stop/start 重启回读 clips/字幕/音频/音乐/修订，过期 trim 409 输出不变；`scheme-c-delivery` 返修标 `formalOutdated` 旧版保留；`editor-gaps` Ctrl+Z/Ctrl+Shift+Z 真实撤销重做 | 手改回读/双窗口 409/冲突撤销/准备进度更新时继续编辑不覆盖 | `editor-baseline.md` R10（双窗口真实 UI、进度更新时编辑、启发） | `after-t12/editor-gaps/report.json`（冲突提示与保留）、`after-t12/independent-review-editing/`、`after-t12/scheme-c-delivery/` | 部分通过 | 制作进度后台更新期间持续编辑不覆盖的真实时序场景未单独实测（准备阶段进度/重连由既有套件覆盖） |
| R11 审核 | 旧/新批次；改前部分通过（手改后复检/旧通过失效/未完成未批准跳过/部分批量） | `review-recheck`：手改后确认禁用→服务端复检→恢复；第 2 条旧越界片段被拒隐藏→修复→恢复，第 1 条已批准不受影响；`export-versioning`：未通过/未批准不能发布，修改后旧审核不能沿用，重新确认才 v3；`batch-status`：UI 确认→导出→改 -9dB→再确认→失败保留旧版→重试成功；`editor-gaps` 双窗口 409；`output-self-check` 单测 PASS | 红/黄/灰自检、逐条/批量审核、红色项不随批量全选通过、已通过旧修订不能放行新修订、其他条仍可审可导 | `editor-baseline.md` R11（仅部分；红色不参加批量全选未测） | `after-t12/independent-review-recheck/`、`after-t12/independent-export-versioning/`、`after-t12/batch-status/`、`after-t12/editor-gaps/`、`unit-focused.txt`（`output-self-check` PASS） | 部分通过 | 真实 UI 红色自检项不随批量全选通过的场景未实测（需要带口令/越界原声源等夹具，本轮未构造）；灰/黄自检呈现仅由单测与 `single_char_subtitle` 黄标实测覆盖 |
| R12 导出 | 旧/新批次；改前部分通过（真实导出 v1/v2/v3、归档失败、失败保留；缺产品名/离线/多选>1真实/文件夹/硬件回退未测） | `scheme-c-delivery`：UI 正式导出选中项（1）→真实原片渲染→自动发布→`ffprobe` 1080×1440/25fps/239 帧/48000Hz、封面 sha256 与配对路径、`清单.csv` 只列当前版、命名 `-脚本1-第01份-无包装.mp4`；`export-versioning`：7 项真实导出/归档失败保留/重启读回/原片取段验证/CSV/封面帧匹配/重复发布 `already_published`；`batch-status`：UI 导出失败→重试成功；`export-progress`（组件+mock）：多选 3 条/进度/锁/503 恢复/自动发布/失败重试 | 未通过/缺产品名/原片离线阻塞；真实多选；正式原片渲染；失败重试；发布/文件播放/封面下载/命名/目录 | `editor-baseline.md` R12（缺产品名/离线/真实多选/导出文件夹 UI/硬件编码回退未测） | `after-t12/scheme-c-delivery/{v1-formal.json,v1-manifest.csv,v2-manifest.csv,03-v2-formal-export.png}`、`after-t12/independent-export-versioning/`、`after-t12/batch-status/`、`after-t12/logs/`（`export-progress` PASS） | 部分通过 | 缺产品名/原片离线的正式导出拦截、真实多选 >1 条的正式渲染（真实套件仍单条，多选仅组件+mock）、导出目标文件夹 UI、硬件编码失败回退、原生打开文件夹未本轮实测 |
| R13 返修 | 旧/新批次；改前通过（核心） | `scheme-c-delivery`：导出 v1→返修改配音增益 -9dB→`formalOutdated=true` 旧 v1 仍可用→重新确认→v2 真实导出成功并归档 v1（`旧版/` 两文件校验和不变）→新 `清单.csv` 仅 v2；`export-versioning`：v1→跨批同身份 v2 归档→再改 -9dB 与字幕→旧正式保留→v3 归档失败保留 v2 与清单/无临时文件→重试 v3 成功归档 v1/v2→无修改重试 `already_published` 不产生 v4→重启读回 v3；`batch-status`：发布后修改→重审→失败保留旧版→重试新版成功，期间 AI 调用不增 | 导出后返修/再审核/新失败保留旧版/成功才更新/未修改无需重做 | `editor-baseline.md` R13（通过核心；媒体层失败 vs 文件系统失败注记） | `after-t12/scheme-c-delivery/report.json`、`after-t12/independent-export-versioning/`、`after-t12/batch-status/` | 通过 | 失败注入仍是文件系统归档/渲染占位类故障，非编码器层次媒体损坏；未修改重做跳过已由 `already_published` 验证 |
| R14 兼容 | 旧/新批次；改前部分通过（原路径/离线/人工优先/停止续跑/重启/v17 收敛备份可读；无桌面/完整备份还原） | 单测：`material-flow-acceptance`（原路径大文件登记/重定位、离线提示、人工优先、停止续跑、代理不进正式来源、重启回读、v17 旧库收敛与备份可读）、`schema-backup`（SQLite 在线备份含 WAL/完整性/外键/原数据/原子失败无半成品）、`schema-compaction`（v1–v24 收敛+备份可读）；Playwright：`export-versioning` 复制批次+重启、`review-editing`/`batch-status` stop/start 回读、`preview-proxy` 原片离线用代理；**真实 Electron**：隔离数据根启动→服务就绪→窗口标题「实拍混剪」→HTTP 200→建项目→优雅退出→重启读回同一项目/批次→退出无残留 | 旧任务/旧库/旧脚本/人工片段/绑定/模板设置/复制批次/备份还原/重启/原路径与托管副本 | `editor-baseline.md` R14（未测桌面 Electron/备份还原/托管副本/旧库全链） | `after-t12/desktop/{launch.log,desktop-check.ps1}`、`after-t12/logs/unit-focused.txt`、`after-t12/independent-export-versioning/`、`after-t12/preview-proxy/`、`after-t12/logs/schema-check.txt` | 部分通过 | 历史托管副本与 Electron 原生文件选择器人工点击未实测（只测桥接/隔离导入）；完整旧库备份→删库→恢复演练脚本对「已是最新库」不产生恢复段（备份/收敛恢复由单测覆盖）；大规模真实旧任务库未在桌面端复测；备份还原 UI/原生选择路径需人工验收 |
| R15 新旧交接 | 旧/新批次；改前部分通过 + `script-handoff` 失败（方案 C 未实现） | **方案 C**：`scheme-c-delivery` 真实写稿→审稿表→生成设置→保存（确认六列脚本+ranking 1）→生成（逐句配镜/判断/TTS/排时间）→四区检查成片编辑/通过→正式导出 v1→返修→v2 真实导出；**脚本表**：`export-versioning`（Excel 六列导入→公式生成→真实正式导出/版本）+`review-editing`（导入→生成→四区编辑/真实渲染）；**手写稿**：`script-review-edit` PASS、`manual-script-draft` 单测 PASS、`manual-shot-recovery` PASS、`gap-preview` PASS；`script-handoff` 更新契约后 PASS（显式生成确认 M1 公式）；`batch-status` 首条先审/部分完成/失败重试/唯一停止续跑 PASS | 三条路径都进入同一完整剪辑器与同一正式导出；首条先审、另一条重试、原声核对/单条重试/统一配音回退/停止续跑可用 | `editor-baseline.md` R15（`script-handoff` 旧断言失败；方案 C 未实现；手动稿未到正式导出） | `after-t12/scheme-c-delivery/report.json`、`after-t12/independent-export-versioning/`、`after-t12/independent-review-editing/`、`after-t12/script-handoff/`、`after-t12/gap-preview/`、`after-t12/manual-shot-recovery/`、`after-t12/logs/`（`script-review-edit`、`batch-status` PASS） | 部分通过 | 「无详情页手动稿」从手动添加→生成设置→生成→审片→正式导出的同一条真实 UI e2e 未单独串跑（各段通过）；统一配音显式回退的 UI 在最终构建未单独复测（t11 `external-narration-v2` 4 场景过去通过，本轮未重跑） |

## 二、单一完整业务链路（本轮新增真实渲染交付 e2e）

`scripts/live-mixcut-scheme-c-delivery.playwright.test.mjs` — **PASS（最终构建 38.2s，exit 0）**。合成数据、隔离临时根、回环假模型；真 server/SQLite/FFmpeg/Chromium/渲染器/发布/CSV。

| 工单 12 要求链路段 | 本轮实测位置/状态 | 证据 |
| --- | --- | --- |
| 新建项目/批次、视频真实登记、视觉分析（10 图/证据/六态前期） | 新建+4 视频真实导入+真实视觉分析/material notes 在本 e2e；详情页提取/归纳/10 图证据/六态对照/生成建议由 03–09 既有套件覆盖（见各票 after 与 §四），本 e2e 以合成卖点库/模板/单条策划种子接续 | `scheme-c-delivery/report.json`（vision×4、prepareMaterialsMs 4773） |
| 点击「AI 写脚本」冻结 payload、逐条进度/失败重试/手改保护/重写撤销 | 本 e2e：真实点击、1 次 draft、审稿表纯文字、自动转审；三人群/手改保护/重写撤销/失败重试/刷新不重发由 `topic-writing-review` 最终构建 PASS 覆盖 | `scheme-c-delivery/report.json`；`topic-writing-review/report.json` |
| 审核后进入生成设置、共享声音方式、全部参数保留 | 本 e2e：保存生成设置→确认六列脚本（ranking 1）→选统一配音/TTS 音色/不加包装→生成；共享声音方式/影响范围/保存入口由 `topic-writing-review` 与 `batch-voice-mode` 单测覆盖 | `scheme-c-delivery/report.json`；`logs/unit-focused.txt` |
| 逐条制作（匹配/配音/排时间/就绪/首条先审/失败重试/暂停继续/待补镜） | 本 e2e：真实公式制作→1 条就绪（line_matching 1/judgment 1/tts 4/alignment 4）；首条先审/失败/停止续跑/待补镜进度入口由 `batch-status`、`gap-preview`、`manual-shot-recovery` 最终复测覆盖 | `scheme-c-delivery/`、`batch-status/`、`gap-preview/`、`manual-shot-recovery/` |
| 原完整四区编辑器修改/定位/采用/撤销/保存回读 | 本 e2e：播放、字幕改字、配音增益 -6dB 保存回读；四区/分隔线/快捷键/分割/删除/撤销重做/双窗口冲突由 `editor-gaps` 实测；换镜/复检提示由 `review-editing`/`review-recheck` | `scheme-c-delivery/`、`editor-gaps/`、`independent-review-editing/`、`independent-review-recheck/` |
| 审核通过/修改后旧通过失效再核 | 本 e2e：确认通过→导出 v1→返修后 `formalOutdated`、`approved=false`→重新确认→v2；更多审核失效由 `export-versioning`/`review-recheck`/`batch-status` | `scheme-c-delivery/report.json`；`independent-export-versioning/` |
| 正式原片渲染导出（非代理/假文件）校验视频/封面/命名/清单/下载/旧版保留 | 本 e2e：真实原片渲染发布、sha256、ffprobe 1080×1440/25fps/239 帧/48kHz、配对封面、`清单.csv`、v1 归档 `旧版/`、v2 更新清单；下载校验与播放由 `export-versioning`（含封面下载）实测 | `scheme-c-delivery/{v1-formal.json,v1-manifest.csv,v2-manifest.csv,report.json}`；`independent-export-versioning/` |
| 失败保留旧版/新版成功更新/未改不重做 | `export-versioning`（归档失败保留 v2、重试 v3、`already_published` 不产生 v4、重启读回）与 `batch-status`（UI 导出失败→重试成功）最终构建 PASS；本 e2e 验证 `already_published` 不产生 v3 | `independent-export-versioning/`、`batch-status/`、`scheme-c-delivery/report.json` |

## 三、三路径交接

| 路径 | 证据 | 结果 |
| --- | --- | --- |
| 方案 C（选题策划→写稿→审稿→生成设置→正式生成→审片→正式导出） | `scheme-c-delivery`（新单链 e2e，PASS 38.2s）+ `topic-writing-review`（三人群/手改/重写/失败重试，PASS）+ `topic-planning-ui`（PASS）+ `review-editing/export-versioning` | **通过（正式导出链）**；前期详情页提取/归纳/对照/建议为分段套件 + 合成种子（见 §二） |
| 导入脚本表 / Excel（无详情页） | `export-versioning`（`prepareMixed` 真实 Excel 导入→公式生成→真实正式导出/版本，PASS 67.1s）、`review-editing`（Excel 导入→生成→四区编辑→真实渲染，PASS 46.7s）、`script-handoff`（AI 写稿表单→审稿→生成确认 M1，更新断言后 PASS）、`gap-preview`/`gap-roundtrip` 缺口往返 | **通过（到正式导出）**；详情页/方案 C 不阻断此路径 |
| 无详情页手动稿（手动添加/导入→审稿→生成→审片→正式导出） | `script-review-edit` PASS（手写/追加标题正文编辑、搜索、重开）、`manual-script-draft` 单测 PASS、`manual-shot-recovery` PASS、`batch-status` PASS；**未**把「手动添加→设置→生成→审片→正式导出」串为一条新 UI e2e | **部分通过**（各段覆盖；完整同链 e2e 未单独串跑） |

## 四、前置 03–09 段证据（引用，不冒充本轮同链重跑）

- 02 归纳/事实引用/版本：`viral-selling-points.test.ts`（本轮 PASS 22s）；03 10 图/证据：t03 票与 `live-mixcut-material-selling-point-vision.test.ts`（未本轮重跑）；04 六态对照：t04 票与 `live-mixcut-selling-point-comparison.test.ts`（未本轮重跑）；05 单次启动/并行/恢复：t05 与 `preparation-flow/http` 单测（未重跑全量）；06 导入/进度 UI、07 卖点库 UI：`topic-planning-ui`/`viral-selling-points` Playwright 本轮 PASS；08 人群/09 策划：`topic-planning-ui` PASS、`viral-topic-plan/writing` 单测 PASS；10/11：上述最终构建复测 PASS。
- 六态数量/候选命中本轮未新增采集（`未测`，不把夹具种子当生产统计）。

## 五、诚实结论与遗留（工单 12 状态）

> **2026-12-19 t12b/c 续做后以 §六 为准**：下文本节为接管时状态；若干遗留已在 §六 取得真实证据（产品缺陷修复 + 新编辑器矩阵 + 旧库恢复演练 + 全量 built/unit）。工单仍未全部 resolved 的原因见 §六 末尾。

工单 12 **保持 `Execution: claimed`，不设 resolved**：以下验收清单子项在本轮未取得真实实测证据，不能勾为完成：

1. R01 分隔线鼠标拖动、旧/新批次在 1280×720 的显式切换；R02 平台筛选/多选/看原片/退出推荐真实 UI；R03 编辑器内代理偏好与三类声音逐项试听；R04 轨道显隐/波形/多选/行筛选/重复检查/包装贴纸轨；R05 鼠标拖移/缩放/相邻冲突/Alt 临时关闭磁吸；R06 缩放键/Alt/跨平台/取消手势；R07 配镜提示完整 UI 预演/采用/取消/刷新；R08 替代镜头 UI；R09 字幕样式完整字段/贴纸/LUT/整批单条覆盖/锁定恢复/改字不改发声断言；R10 进度更新时编辑；R11 红色自检不随批量全选 UI；R12 缺产品名/原片离线拦截、真实多选正式渲染、导出文件夹 UI、硬件编码回退；R14 原生文件选择器人工点击/历史托管副本/完整恢复演练/大规模旧库；R15 无详情页手动稿到正式导出单链、统一配音显式回退最终构建 UI 复测。
2. 未跑 `npm run test:built` 全量（约 50 套件）与 `npm test --all` 全量；本轮 32 个相关单测 + 20 个真实/组件 Playwright 全部通过（含 3 个新增/更新的真实关键套件）。全仓 `npm run lint` 既有 **31 errors / 39 warnings**（未改动旧文件，无新增）。
3. 方案 C 前置提取/归纳/对照/建议 与 本单链非同一条 e2e；模型均为回环假模型（无收费调用、无真实素材/生产库）；真实耗时只代表合成夹具。

已真实通过（可放行但非全矩阵）：单条方案 C 写稿→正式生成→四区编辑→正式导出→返修→v2 归档；真实快捷键/焦点守卫/分割删除撤销重做/双窗口 409；四区 1280×720/1440×900 与三处分隔线；既有 18 项核心套件/单测（含此前失败的 `gap-roundtrip` 回归修复、`gap-preview` 夹具修复、`script-handoff` 契约更新、`viral-selling-points` 通过）；真实 Electron 启动/优雅退出/重启项目持久化；schema/备份/收敛单测。

## 六、t12b/c 续做后的最终状态（2026-12-19，覆盖上表遗留）

接管时工作树未提交内容已全部保留并提交：`01c9cdb`（产品修复 + 夹具 + 矩阵 WIP）、`fc8c694`（矩阵全通过）及其后测试/文档/证据提交。未推送、未建 PR、未部署。证据根仍为 `after-t12/`；新增/更新：`after-t12/t12-editor-matrix/{report.json,layout-1280x720.png,layout-1440x900.png}`、`after-t12/restore-drill/legacy-v17-restore-drill.json`、`after-t12/logs/editor-matrix-final*.txt`、`after-t12/logs/test-built-full.txt`、`after-t12/logs/unit-full-final.txt` 等。

### 6.1 真实产品缺陷修复：检查器包装锁定区重复渲染（非测试作用域问题）

- 现象：`检查成片 → 成片属性 → 包装` 后每次切换模板/刷新，右侧 `保留这条的效果` `<fieldset>` 从 1 增到 3、9、11…，`锁定包装` checkbox 同名多份（Playwright strict 报 3 elements）；截图可见三份堆叠。旧节点保留旧 `arrangement.editRevision` 闭包，点旧控件会 409。
- 根因（实证）：`BatchReviewInspectorDock.tsx` 中相邻的 `FormulaPresentationLocks` 与 `BatchPackagingEditor` 共用同一 React key `${film.planId}:${arrangement.outputVersionId}`；同层重复 key 使 keyed reconciliation 每次提交丢失旧 `<fieldset>` 的删除，旧 DOM 成为 `inspectorScroll` 下孤儿节点（fibre 检查显示多个 DOM 节点指纹、节点数随提交单调增长；`document.createElement('fieldset')` 每次提交新建、`insertBefore/appendChild` 由 React commit 调用）。
- 修复：两组件分别用 `locks:` / `editor:` 前缀的唯一 key（`components/live-mixcut/review/BatchReviewInspectorDock.tsx`）。只改 2 处，不删减四区/任何属性。
- 回归：`live-mixcut-t12-editor-matrix` 点击「包装」后严格断言 `保留这条的效果` fieldset = 1、`锁定包装` = 1、`锁定封面` = 1；模板切换/自动锁/批量重分配/解锁后再断言仍 = 1；随后锁定/解锁/恢复默认文案全部真实通过。

### 6.2 新增真实 UI 编辑器矩阵 `scripts/live-mixcut-t12-editor-matrix.playwright.test.mjs`（11 组断言，最终构建 PASS 51.9s，exit 0）

真实生产构建 server + 隔离数据根 + 真实 SQLite/FFmpeg/渲染器 + 4 条合成素材 + 回环假模型；页面无 pageerror、夹具 0 错误（`report.json`）。实做并通过：

| 组 | 真实操作/断言（摘要） |
| --- | --- |
| R01 | 1280×720 与 1440×900 四区可见、截图；三处分隔线鼠标拖动后 `aria-valuenow` 变化（左宽/右宽/上下比例），双击复位；成片行 01↔02 切换检查器与预览标题 |
| R02 | 素材搜索/清空、文件夹筛选（钩子开头/体验过程验证/全部）、多选 2 条（`已选 2 条`）拖入时间轴 +2 段且顺序含 VO1/G1、Ctrl+Z 逐步撤销、清空；智能推荐出现第 2 句推荐、退出推荐回「全部素材」保留搜索词与勾选；素材预览切「原片」→ video src `original=1` 且 readyState>0 → 返回成片；再切回代理 |
| R03 | 预览源 proxy→original→proxy（src 切换）；两模式 canvas 采样非空且播放位置推进；配乐选曲试听请求/停止、应用 BGM；播放时真实 audio 元素非暂停且 currentTime 推进（原声段与旁白+配乐段至少 2 个不同音频源）；BGM -12dB、配音 -6dB 保存回读 |
| R04 | 成片眼睛隐藏→预览自动切 02→显示全部恢复 01；原声/配音/背景音乐三轨真实 SVG 波形 ready；全选 2 条、取消后筛选；已确认 0/待检查 2/全部 2 行筛选；区间重复警示与徽标；卖点包装轨 ＋卖点、双击改字 Enter 保存、鼠标拖动（时长不变）、拖右端修剪、再加一条并删除、拖动后保存回读 |
| R05/R06 | 右端手柄鼠标修剪出点 + Ctrl+Z 还原；制造间隙后拖动片段进入空位 + Ctrl+Z；Escape 取消进行中拖动不落库；把 G1 拖过相邻片段冲突被服务端拒绝（alert「原声与配音发生重叠…」）且所有 clip 位置逐项不变；分割工具点击切段 + 撤销；N 磁吸/Alt+N、Alt+B 不改工具/开关；时间轴 `+`/`−` 改缩放、搜索框聚焦按 `+` 只输入不改缩放；播放头吸附到片段切点、按住 Alt 拖动不吸附；综合断言通过 |
| R09 | 字幕：真实字体选择器换字体、字号 44/缩放 1.15/横 0.42/纵 0.76/文字框 880/颜色 #ffee00/右对齐/斜体/描边 #112233 宽 5/阴影 #223344 不透明 .5 模糊 4 距离 8 角度 60 → 保存回读逐字段断言；另一份成片仍 `subtitleStyleOverride=false`；刷新后显示「本片覆盖」且字号 44；恢复批次默认通过。包装：批次随机分配两模板 → 单条换模板自动锁包装（另一条不变）→ 批量重分配跳过锁定、未锁成片更新 → 锁封面后整条 editRevision 不变 → 解锁后重新分配换回 → 用真实 `set_packaging` 写入单条文案覆盖（视图会合并默认文案，故先造真实覆盖）→ 刷新后显示临时覆盖 → 界面「恢复默认文案」清掉（回读默认） |
| R09 | 字幕改字不擅改发声：把第一句改为「三二一坐得稳」后，`audioPlan`/`narration`/`music` 深比较不变，`formulaPreview.audioTimeline` 除缓存 `revisionId`（=outputVersionId:editRevision:N）外 voiceTrack.contentHash/url、clips、增益、时长全部逐字不变；TTS 调用数不增；红色 `source_clapper` 自检出现并记录 |
| R11 | 第二份成片先改单字「床」→ 黄色 `single_char_subtitle` 出现与定位；改回原字幕「坐得稳」→ 红/黄消失（实测揭示单条字幕改单字同时触发末尾单字口令红项，故这样验证呈现、清除、以及无红基底）；再经 UI 选 0.2s 短配乐并应用 → 响度 too_short → 仅黄色 `unleveled_music`、无红自检；红/黄行筛选各定位 1 条；全选 2 条批量通过：黄色 film2 批准、红色 film1 不批准且页面提示「有 1 个红色自检项，未参加批量通过」；对红色成片单点「确认这条」弹原生 confirm 含「红色自检项」，取消后仍不批准而 film2 保持已批准；已批准后修改再审核/旧通过失效仍由 `independent-export-versioning`、`independent-batch-status`、`independent-review-recheck` 覆盖 |

### 6.3 新增 R14 旧库真实备份→恢复演练 `scripts/live-mixcut-t12-legacy-restore-drill.test.ts`（PASS，runner 1s）

- 临时目录内用 `scripts/fixtures/legacy-live-mixcut-schema.ts` 的 `buildLegacyLiveMixcutDatabase(db, 17)` 造**真 v17 旧库**（迁移记录 1–17），写入旧任务 `legacy-project`（产品名「床头置物架」）、旧批次 `legacy-batch`、旧脚本 `legacy-script`（bodyText 15 字）。
- 调用生产 `scripts/live-mixcut-schema-restore-drill.mjs <源库> <隔离工作目录>`：复制源库 → `ensureBatchSchemaReady` 收敛升级（state=`ready`，生成 `workbench.db.pre-v2-lean.*.bak`，耗时 0.1s）→ 把 `.bak` 复制到隔离 `restore/data/workbench.db` 只读打开。
- 断言：升级前 versions=1..17；升级后 integrity ok、外键违规 0、versionsAfter=[1]；还原库 integrity ok、外键 0、tasks=1、productions=1、scripts=1、sampleProject/Batch/Script 与写入逐字一致、bodyLength=15；还原库仍是旧迁移版本 1..17（未被就地升级）；原升级库与还原库文件均存在。
- 证据：`after-t12/restore-drill/legacy-v17-restore-drill.json`。`outputs/verification/05-schema-lean/drill.json` 为脚本默认输出（不入库）。**不触碰 `I:\LiveMixcutData` 或任何生产库。**

### 6.4 其余遗留项核查结论（不夸大）

> **t12d 收口后更新（2026-12-19）**：以下 R07/R08/R10/R12 多选正式导出/R15 等遗留已在最终构建补齐真实 UI e2e 证据，R02/R09 不存在的控件、R06 平台限制、R14 人工点击与既有基线 FAIL 仍如实保留为边界；最终逐项状态、耗时与调用见 §七。

- **R12 缺产品名**：当前产品设计不再要求手动填产品名（`lib/live-mixcut/projects.ts` 注释「实拍混剪不单独填写产品名：包装标题使用型号」；`packaging-vars.ts` 回退链 productName→卖点/字幕→货号），因此「缺产品名拦截」不是现行规格的未测项；本矩阵以产品型号 `T12ED` 生成并验证包装标题使用型号。**原片离线拦截**由 `live-mixcut-linked-preview-verification.test.ts`（原片离线时正式候选为 null，代理不可冒用）与 `live-mixcut-material-flow-acceptance.test.ts`、以及 `preview-proxy` 套件覆盖（均在本轮全量单测中）。**硬件编码失败回退**由 `live-mixcut-throughput.test.ts` 覆盖（NVENC 失败→尝试 QSV→CPU libx264 序列；强制 CPU 不探测）。真实**多选 >1 条**的正式渲染导出仍只有组件+route mock（`live-mixcut-export-progress`）与单条真实导出，未有「多选 3 条真实渲染」的 e2e → **仍为未验**。
- **R14 历史托管副本 / 桌面原生文件选择器人工点击**：托管副本/原路径登记/离线/人工优先/停止续跑等由 `live-mixcut-material-flow-acceptance.test.ts` 通过；桌面桥接/原生选择边界由 `live-mixcut-desktop-picker.test.ts`、`live-mixcut-desktop-linked-import.test.ts` 通过；真实 Electron 开发构建启动/重启/持久化已测（§5）。**仍未人工点击系统原生文件选择器**（自动化沙箱边界，属人工物理操作）；打包安装版未测。
- **R07 配镜提示完整真实 UI 单链**（定位→预演取走/放入→取消→采用→刷新→过期建议不覆盖）、**R08 替代镜头 UI**、**R10 后台进度更新期间继续编辑**、**R09 贴纸轨/调色除 LUT 外的逐项 UI**、**R15 无详情页手动稿单条 UI 到正式导出同链**、**R15 统一配音显式回退最终构建 UI 复测** 仍只在单测/分段套件中覆盖，本轮未补成单链 e2e；见各套件（`review-guidance`、`manual-shot-recovery`、`manual-replacement`、`review-ux`、`external-narration-v2` 等）并有下节全量结果。
- **R06 macOS Meta 跨平台差异**：本机 Windows Chromium 只实测 Ctrl 组合与真实键位；macOS `⌘` 不在本环境，未验（平台限制）。
- **全量 `npm run test:built` 与 `npm test --all`**：见 §6.5 实测（含任何 FAIL 的原始原因与是否与 R 项相关）。

### 6.5 最终全量结果（本树，最新构建）

> 结果由本轮最终命令写入：`after-t12/logs/test-built-full.txt`、`after-t12/logs/unit-full-final.txt`、`after-t12/logs/typecheck-final.txt`、`after-t12/logs/eslint-changed-final.txt`、`after-t12/logs/lint-full-final.txt`、`after-t12/logs/schema-check-final.txt`、`after-t12/logs/build-desktop-final.txt`、`after-t12/logs/build-after-key-fix.txt`。明细与失败原因见 `t12.md §12` 及日志原文。

- `npm test --all`：**214/214 PASS，exit 0，1133.8s（18.9 分钟）**；包含新增 `live-mixcut-t12-legacy-restore-drill.test.ts`。
- `npm run test:built`（`run-tests.mjs --all-built`）：**63 个 .test.mjs，55 PASS / 8 FAIL，exit 1，1331.5s（22.2 分钟）**。8 个 FAIL 全部在素材浏览器/文件夹/卖点库/包装设置组件 harness；在 `c91e4da`（集成分支基线，detached worktree 重建 64.8s）重跑同样 **8/8 FAIL 且耗时一致** → 既有基线失败，与本单改动无关；原始 current/baseline 日志存于 `after-t12/logs/built-failures/` 与 `baseline-c91e4da-8-failing-suites.txt`。失败清单：`independent-material-analysis`、`live-mixcut-content-recovery`、`live-mixcut-material-folders-e2e`（三者等 `导入与分析 ·` details 不存在）；`live-mixcut-manual-import`、`live-mixcut-original-speech-reference`（`查看素材 …` 被 `素材用途` aside 拦截）；`live-mixcut-material-auto-classify`（`停止本次分析` 被 `卖点与脚本` 区域拦截）；`live-mixcut-large-preview`（首排缩略图 y=646>160）；`live-mixcut-packaging-settings`（未找到「设置已保存，尚未开始制作。」）。**未删改/弱化这些旧测试以制造全绿。**
- 与本单改动/验收直接相关的 built 套件全部 PASS：`live-mixcut-t12-editor-matrix` 53s、`live-mixcut-t12-editor-gaps` 15s、`live-mixcut-scheme-c-delivery` 37s、`independent-review-editing` 40s、`independent-review-recheck` 22s、`independent-export-versioning` 56s、`independent-packaging` 65s、`independent-batch-status` 49s、`independent-external-narration-v2` 41s、`live-mixcut-manual-shot-recovery` 32s、`gap-preview` 14s、`gap-roundtrip` 11s、`preview-proxy` 23s、`topic-writing-review` 134s、`topic-planning-ui` 19s、`viral-selling-points` 20s 等（逐项见日志）。
- 静态/构建：`typecheck` exit 0；改动/新增 4 文件 `npx eslint` 0 errors/0 warnings；全仓 `npm run lint` 31 errors/39 warnings（= t11 基线 31/39）；`build-lean-schema-sql.ts --check` exit 0；`npm run build` exit 0（key 修复后 68.5s）；`npm run build:desktop` exit 0。
- 合并：`git merge --no-edit integration/selling-point-summary-c` → `Already up to date.`（tip `c91e4da` 已是祖先）。未推送、未建 PR、未部署；`.t12tmp` 已清理，最终树干净。

## 七、t12d 收口续做后的最终状态（2026-12-19，覆盖 §6.4 遗留）

本轮未改任何产品源码（`BatchReviewInspectorDock.tsx` 等既有修复、既有全部测试与证据原样保留）；只新增 2 个真实生产构建 Playwright 套件，并对测试夹具 `scripts/live-mixcut-production-fixture.mjs` 做**向后兼容的加法**（新增 `holdJudgmentMatch` / `holdTtsMatch` 两个可选挂起开关与 `pendingTts`，默认 null/false，既有套件行为不变）。因此前文已跑过的全量单测/built 结果对产品源码继续有效；另用既有 `live-mixcut-scheme-c-delivery` 在本轮最终构建上复跑确认夹具改动不影响既有流程（PASS，exit 0，`after-t12/logs/scheme-c-delivery-recheck.txt`，证据在新目录 `after-t12/scheme-c-delivery-recheck/`；其 report timing：prepareMaterials 6055ms / topicWrite 223ms / generation 3178ms / formalExport 6102ms）。

### 7.1 新增真实聚焦套件（均隔离数据根 + 合成素材 + 真实 SQLite/FFmpeg/渲染器/Chromium + 回环假模型；不触碰 `I:\LiveMixcutData`）

| 套件 | 最终结果/耗时 | 真实覆盖与证据 |
| --- | --- | --- |
| `scripts/live-mixcut-t12-remaining.playwright.test.mjs` | **PASS，exit 0**；12 项 check；日志 `after-t12/logs/t12-remaining-run10.txt`；证据 `after-t12/t12-remaining/`（7 截图 + `report.json` + 2 份清单 + `server.log`） | **R07 完整链**：隔离夹具把两行脚本标为需逐句配镜的新稿 → 真实 `formula-line-matching/2` 自由配镜（每句 4 个候选）→ 真实四区编辑器「配镜核对」定位第 1 句/候选 → A/B 预演显示临时画面徽标、切 A/B 两侧，API 核对剪辑/音频/修订零写入 → 取消恢复且不落库 → 再次预演并「采用为当前画面」：仅目标片段改为等长候选（取段 1.0–3.0s、时间轴位置/时长不变，`editRevision` +1），其它片段、`audioPlan`/`narration`/`music`/`subtitleCues`/`packaging` 深比较不变 → Ctrl+Z 还原旧片段、Ctrl+Shift+Z 重做采用画面 → 刷新回读一致 → 打开另一候选预演期间经真实 API 改配音增益 -3dB 推进修订，旧预演的采用被拒绝/停播（提示含采用失败/预演已停止），未覆盖新修订，刷新读到 -3dB 与已采用画面。<br>**R10 后台制作进度更新期间编辑**：第二条脚本的独立 TTS 句真实失败（第一条就绪）；经真实任务重试接口重排队该 TTS 并在夹具挂起其请求，第二条进度真实处于「生成配音 running」（attempt 2）；重载审片页后 workspace 每 3 秒轮询，期间在第一条字幕输入框连续手改未失焦：焦点仍在 TEXTAREA、草稿保留、选区/`data-selected` 保留、inspector 滚动位置保持 80（`workspacePolls` 累计 13 次且编辑期间 ≥2 次、后台条目 running），之后继续追加文字再失焦保存一次成功（`editRevision` 4→5），音频/人声不变、无冲突弹窗/覆盖；释放后台 TTS 后两条均就绪。<br>**R12 缺产品名 UI 阻塞**：隔离库把项目 `productName` 置空并重载，真实导出页显示「还差一步：本项目还没有产品名。」且正式导出按钮变为禁用的「请先填写产品名」。<br>**R12 原片离线阻塞**：临时移走第二条成片使用的受管原片后，导出页只选第二条点正式导出，被真实预检拒绝并可见提示「找不到原始素材文件」，`exportStatus=not_exported`、无正式产物、exports 根目录未创建任何输出；恢复原片字节后继续。<br>**R12 真实多选 >1 正式渲染导出**：同一操作勾选 2 条并点「正式导出选中项（2）」，两条都经真实原片渲染发布（多选正式渲染 7830ms）；各自视频/配对封面存在且 sha256 匹配注册校验和，命名 `T12REM-脚本1-第01份-无包装.mp4` 与 `T12REM-脚本2-第01份-无包装.mp4`，同处 `…/exports/20261219-K店-T12REM-实拍混剪-技术验收/成片`；`ffprobe` 逐条验证 1080×1440/25fps/139 帧/48kHz；`清单.csv` 同时列出两条视频、封面与校验和；成品文件夹路径、浏览器模式说明可见；下载当前正式版视频/封面共 4 个链接实际 HTTP 取回字节，集合与两条校验和逐一匹配。<br>**R12 返修/旧版保留（多选场景）**：只改第一条字幕并重新审核通过 → `formalOutdated=true` 且旧正式版仍可用 → 只重导第一条生成 `…-v2.mp4`（校验和变化，ffprobe 139 帧/48kHz），旧版视频+封面归档到**同级** `旧版/` 且字节保持原校验和，`清单.csv` 改为新 v1→v2 且仍含第二条、不再含旧第一条；第二条正式产物/校验和不受影响。<br>调用统计：`columns 1`（prepareMixed 夹具表识别）、`vision 4`、`line_matching 2`、`judgment 2`、`tts 4`、`alignment 4`、`tts_failed 1`（故意失败的第二条 TTS），无 web 收费调用；`pageErrors=[]`、`fixture.errors=[]`。 |
| `scripts/live-mixcut-t12-manual-export.playwright.test.mjs` | **PASS，exit 0**；6 项 check；日志 `after-t12/logs/t12-manual-export-run6.txt`；证据 `after-t12/t12-manual-export/`（6 截图 + `report.json` + `manual-formal.json` + `manual-manifest.csv` + `server.log`） | **R15-A 无详情页手动稿同链**：真实首页新建任务（T12MAN）→ 配置 AI/TTS/ASR 后选择 AI 模型 → 假桌面选择桥点击「选择视频」调用生产 `/api/desktop/import-linked` 登记 1 条合成原片 → 跳过批量代理 → 「仅分析素材」完成真实视觉分析且提取阶段 `skipped`、不调用卖点提取模型，进入脚本准备页 → 真实 UI「手动添加脚本」填标题/单句正文并提交，自动进入审脚本表读回标题/全文、保存 1 条选择 → 生成设置选统一平台抖音、统一配音、配音供应商 Vapi Qwen3 TTS、音色 Cherry、不加包装，生成按钮可用 → 真实正式生成就绪 1 条（generate 1174ms；无 AI draft/ranking 调用，line_matching 1、judgment 1、TTS≥1）→ 完整四区编辑器打开、选中字幕改字保存且 `audioPlan` 不变 → 原片全片渲染后面审核「确认这条」通过 → 真实正式导出（3511ms）发布可播放视频 + 配对封面 + `清单.csv`，命名 `T12MAN-脚本1-第01份-无包装.mp4`，校验和与文件一致，ffprobe 1080×1440/25fps/48kHz、89 帧。<br>**R15-B 统一配音显式回退（最终构建）**：另建项目按统一配音+勾选「整稿配音」试验生成；整稿合成 TTS 被夹具故意失败 1 次（`tts_failed` 含换行整稿文本），进度停在「生成配音 needs_attention」并出现「回退逐行配音」按钮；等待 2.5s 无自动回退、无回退请求、成片仍未就绪；点击后首次原生确认取消 → 记录同一确认文案「只回退这一条成片为逐行配音，不自动重试统一配音；确定继续吗？」、不发送回退请求、成片仍待处理；再次点击并确认后仅发送 1 次 `narration-fallback`，逐行 TTS 逐句成功（两条独立句文本），成片就绪并可进入四区编辑器，保存的统一配音方式/供应商/音色设置保持未变。调用统计：`asr 2`、`vision 3`、`line_matching 1`、`judgment 2`、`tts 3`（手动稿 1 + 回退逐行 2）、`alignment 3`、`columns 1`（夹具回退项目导入表）、`tts_failed 1`；`pageErrors=[]`、`fixture.errors=[]`。 |

### 7.2 R01–R15 最终逐项状态（综合上文既有证据 + 本轮补齐）

| 编号 | 最终状态 | 证据与边界 |
| --- | --- | --- |
| R01 布局 | **通过** | §6.2 矩阵四区 1280×720/1440×900、三处分隔线鼠标拖动/双击复位、成片行切换 + `editor-gaps` + `scheme-c-delivery` 本轮重跑 PASS。 |
| R02 素材池 | **通过（现有控件）** | 搜索/文件夹/多选 2 条拖入+撤销/退出推荐保留搜索与勾选/看原片/返回成片均真 UI 通过（§6.2）。**平台筛选**：检查当前 `BatchReviewPoolDock.tsx` 仅有搜索、文件夹、多选与推荐/全部模式，无平台筛选控件（未在本轮/此前删除，也不属于本轮实现范围）；按「若 UI 已有则测」不重建、不伪造，列作当前版本不存在的未验证项。 |
| R03 播放 | **通过** | §6.2 预览代理↔原片源切换、双模式 canvas 播放推进、原声/旁白/配乐真实 audio 推进、配乐试听/停止/应用、BGM/配音增益回读、`preview-proxy` + `preview-two-track` 单测 PASS。 |
| R04 多轨 | **通过** | §6.2 眼睛显隐、三轨真实波形、成片多选/行筛选、区间重复、包装卖点轨加减改字拖移修剪删除且回读、`review-editing` 真实多轨数据解码、`scheme` 真实渲染。 |
| R05 剪辑 | **通过** | `editor-gaps` 键盘分割/删除/撤销重做 + §6.2 鼠标修剪/拖入空位/冲突拒绝/工具切换/缩放/磁吸 Alt + `review-editing` 等长移源/拖换/非法 409。 |
| R06 快捷键 | **通过（Windows）＋平台边界** | `editor-gaps` + §6.2 真实 V/B/N、方向键逐帧/10 帧、Space、Ctrl+B/Z/Shift+Z、Delete、焦点守卫、Alt 磁吸、`/` 缩放键与输入框守卫；macOS `⌘` 跨平台映射在当前 Windows 无法执行（平台限制），键位纯逻辑由既有 `review-ux` 单测覆盖，未伪造 macOS 实测。 |
| R07 换镜/配镜提示 | **通过** | 本轮 `t12-remaining` 真实 UI 全链：配镜核对定位句/候选→A/B 预演不写库→取消恢复→明确采用仅目标段换且其他轨/人声/字幕/包装保留→Ctrl+Z/Ctrl+Shift+Z 撤销重做→刷新回读→过期/陈旧建议拒绝不覆盖新修订；另与 `review-recheck`（改后失效/越界候选被拒/恢复）与 `review-editing`（换镜/渲染）共同覆盖。 |
| R08 补镜/替代镜头 | **通过** | `manual-shot-recovery`（两处缺口的待补镜草稿：缺口块入口、素材池拖入/新原片导入、调取段范围、应用到本句、自动聚焦下一处、最后一处补齐自动续做、刷新读回、坏导入保留草稿/撤销）PASS；替代候选的等长替换与刷新/撤销由本轮 R07 真实 UI 覆盖。 |
| R09 属性 | **通过（现有控件）** | `review-editing`、`independent-packaging`、`scheme-c-delivery` 与 §6.2 矩阵覆盖字幕完整样式/字体逐字段回读、改字不改发声深比较、批次 LUT/单条覆盖/锁定恢复/双锁整批跳过/恢复默认文案。**贴纸/非 LUT 调色**：当前正式生产代码（`BatchReviewInspectorDock.tsx`/`BatchTextStyleEditor.tsx` 等）无贴纸编辑轨与非 LUT 画面调色入口（`PackagingTemplates.tsx` 的 `tpSticker` 仅为包装模板 CSS 装饰，不是可编辑贴纸轨）；未重建/猜测，列作当前版本不存在的未验证项。 |
| R10 保存/版本/后台更新 | **通过** | `editor-gaps` 真实双窗口旧修订 409 提示/新修订保留/刷新读回；本轮 `t12-remaining` 另一条真实 TTS 重试在后台 running 且 workspace 轮询更新期间，字幕草稿焦点/滚动/选区/未保存值保持，继续输入并一次保存成功、无冲突覆盖，释放后两条就绪。 |
| R11 审核/自检 | **通过** | `review-recheck`、`export-versioning`、`batch-status`、`editor-gaps`、`output-self-check` 单测 + §6.2 红/黄/灰自检、行筛选、红色不随批量全选、黄标批量通过、单条红确认取消等全真实 UI。 |
| R12 导出 | **通过（UI/正式渲染范围）** | 本轮新增：空产品名遗留行的 UI 禁用+补填提示；临时移走受管原片后正式导出预检拒绝且零产物；真实多选 2 条正式原片渲染（ffprobe/清单/封面对/命名/文件夹 UI/下载字节校验）；单条返修重导 v2 归档旧版且另一条不受影响；结合既有 `export-versioning`/`batch-status` 归档失败保留旧版、重试、already_published。缺硬件编码回退由 `throughput` 单测覆盖；普通新建任务 `productName=productCode` 必非空，空产品名仅隔离旧数据模拟（未断言绕过 UI 的直接 API 行为）。 |
| R13 返修 | **通过** | `scheme-c-delivery`（本轮最终构建重跑 PASS）+ `export-versioning`（归档失败保留旧版/重试 v3/未改不重做/重启读回）+ `batch-status` + 本轮多选返修 v2 归档。失败注入仍是归档/文件系统层，非编码器损坏（边界不变）。 |
| R14 兼容/桌面 | **通过（自动化范围）＋人工/打包边界** | `material-flow-acceptance` 单测、真实 Electron 启动/HTTP/建项目/优雅退出/重启读回（`after-t12/desktop/`）、`legacy-v17-restore-drill` 真旧库备份/收敛/恢复演练（`after-t12/restore-drill/`）、`desktop-picker`/`desktop-linked-import` 单测、`preview-proxy` 原片离线走代理。**人工验收步骤**：系统原生文件选择器的真实 OS 文件对话框点击需人工在桌面端点一次（自动化只覆盖桥接/所选路径后真实登记，不称已自动化）；**打包安装版启动未测**（本轮为开发构建 `electron .`/dist-desktop，不伪称安装包验收）。 |
| R15 交接/三路径 | **通过（同链证据明确边界）** | 本轮 `t12-manual-export` 完成无详情页手动稿 UI 新建→导入原片→仅分析素材→手动加稿→审稿/保存选择→生成设置→正式生成→四区编辑器改字/通过→真实原片正式导出同链，并最终构建复测统一配音显式回退（不自动回退、取消不发请求、确认后仅该条逐行配音就绪、设置不变）。方案 C 写稿→导出同链由 `scheme-c-delivery` 本轮重跑 PASS；导入脚本表/Excel 路径由 `export-versioning`/`review-editing`/`script-handoff` 覆盖。前置 03–09（详情页提取/归纳/10 图证据/六态对照/建议生成）仍为各票分段套件 + 合成种子，未串成同一浏览器同一条 e2e（跨票边界原已注明）；六态/候选命中数量未新增生产样本统计。 |

### 7.3 最终命令/构建/静态/清理（本轮）

| 命令 | 退出码 | 结果 / 证据 |
| --- | --- | --- |
| `npm run build` | 0 | 生产构建 standalone 成功；日志 `after-t12/logs/build-remaining-1.txt`。此后未再改产品/桌面源码，故该最终构建即新套件所跑构建。 |
| `node scripts/live-mixcut-t12-remaining.playwright.test.mjs` | 0 | 12 checks PASS；最终日志 `after-t12/logs/t12-remaining-run10.txt`。 |
| `node scripts/live-mixcut-t12-manual-export.playwright.test.mjs` | 0 | 6 checks PASS；最终日志 `after-t12/logs/t12-manual-export-run6.txt`。 |
| `node scripts/live-mixcut-scheme-c-delivery.playwright.test.mjs` | 0 | 夹具改动影响回归 PASS；日志 `after-t12/logs/scheme-c-delivery-recheck.txt`。 |
| `npm run typecheck` | 0 | 通过；日志 `after-t12/logs/typecheck-remaining.txt`。 |
| `npx eslint` 改动/新增 3 文件（`live-mixcut-production-fixture.mjs`、两个新套件） | 0 | **0 errors / 0 warnings**；日志 `after-t12/logs/eslint-changed-remaining.txt`。 |
| `npm run lint`（全仓对照既有基线） | 1 | **31 errors / 39 warnings**，与既有基线一致，无新增；日志 `after-t12/logs/lint-remaining.txt`。 |
| 清理 | 0 | `.t12tmp` 删除、无残留 node/Electron 测试进程；只保留最终通过日志与证据；未覆盖任何旧票据证据。 |

### 7.4 工单 12 最终结论

所有可在本机自动化验证的 R01–R15 核心行为均已在最终构建上取得真实通过证据；无任何未处理的真实失败。剩余未验证项仅为：① 当前生产代码不存在的 R02 平台筛选与 R09 贴纸/非 LUT 调色入口（不重建、不伪造）；② R06 macOS `⌘` 平台限制；③ R14 系统原生文件对话框人工点击与打包安装版启动（已列人工验收步骤，未称自动化）；④ 既有基线 `test:built` 8 个与 UI 重构失配的旧测试 FAIL（在集成分支基线 `c91e4da` 同数同因复现，未删改弱化）；⑤ 前置 03–09 详情页段与方案 C 正式导出非同一条跨票 e2e、六态/命中未新增生产采集（分段证据 + 合成边界已注明）。据此工单 12 置 **`Execution: resolved`**（`Status` 不变），不推送、不建 PR、不部署。
