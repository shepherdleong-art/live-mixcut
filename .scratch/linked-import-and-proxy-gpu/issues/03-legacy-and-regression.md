Status: ready-for-agent
Execution: resolved
Blocked by: 01, 02

# 03 · 验证历史托管来源与两端完整操作流程

从旧任务和混合来源开始，确保撤掉上传界面后仍能用原有素材工作。盘点检索命中的 24 个测试文件，区分产品行为断言与准备测试数据的旧入口。

## 验收条件

- [x] 使用独立临时库构造仅有托管副本、仅原路径登记、混合来源、原片离线但已有代理四种场景。加载应用前核对两个数据根和数据库实际路径，禁止接入日常数据库。
- [x] 验证重启后历史来源、素材编号、用途、人工有效片段、分析结果、绑定与旧批次不变。已有代理可直接复用，不自动重建或迁移原片。
- [x] 托管副本在线时可预览、选片和正式生成。离线时可按现有规则看代理，缺失正式来源时给出恢复指引并阻止正式生成。恢复后重新核验可用。
- [x] 分别从桌面和网页走完准备素材、检查成片、换镜及补镜。记录网络请求与目录差异，确认没有托管上传入口或新托管文件。另确认脚本表、详情页图、配乐、配音、字体与 LUT 的既有导入未被误删。
- [x] 将依赖旧界面上传的用例改为隔离夹具或原生选择器测试替身，保留历史来源用例和下游业务断言。列出实际受影响的用例、运行结果和未覆盖限制。

[所属规格](../spec.md)

## Comments

按规格 Testing Decisions 1、3 验证真实来源读取、正式生成及两端界面请求和文件变化。

### 2026-12-16 · codex/linked03

- 01、02 均为 resolved。领取时与集成同为 42d2e83，随后快进到 4a7ac68、6be8456、75b36bf。所有合成原片、数据库、托管夹具和代理均放在本工作树的临时目录。启动前覆盖 LIVE_MIXCUT_DATA_ROOT、CREATIVE_STUDIO_DATA_ROOT，历史用例用 SQLite database_list 和 realpath 核对 data/workbench.db，补镜导出另核对 test.db。补齐 live-mixcut-import 和 viral-templates 服务缺少的高优先级根。
- live-mixcut-legacy-material.test.ts 通过。纯托管、纯原路径、混合三个批次关库重开，逐项比较资料视图，核对 M7、用途、绑定、人工片段与分析。复用代理时文件时间未变。移走托管副本后，预览响应与代理逐字节相同，正式候选为空，编号保留。原位置换成不同内容仍拒绝，恢复备份后重新核验成功。另验证配乐和字体真实上传路由、LUT 目录导入及 FFmpeg 校验。无提示词身份的旧分析沿用唯一绑定规则，混合批次使用另一托管素材，未改变跨绑定歧义处理。
- live-mixcut-import-into-gap.test.ts 先因离线只提示“重新选择”失败。换镜与补镜的正式核验失败时，现在对托管来源给出恢复工作台数据或备份的指引。用大于直放尺寸的合成片重测，代理就绪仍拒绝离线补镜，草稿无损。恢复后应用、正式导出、抽帧检查与重开通过。live-mixcut-linked-preview-verification.test.ts、desktop-picker 与 desktop-linked-import 通过。
- 生产页面 prepare-materials 用网页、桌面选择器替身和无桥接新页面登记与回读 7 条。manual-shot-recovery 先网页拖入补镜并撤销，再桌面补齐两处，刷新后网页换镜、撤销、桌面换镜并追加。两组实拍托管上传请求均为 0，新增托管文件 0，原片字节和修改时间不变。审片对比冻结输入、来源、集合版本和绑定。历史夹具初始化不计为用户操作。
- 按 98b860d^ 检索 setInputFiles、filechooser、选择视频，24 个原有脚本逐个执行，修正后全部通过。下表附各脚本最终运行摘要，另列新增的准备素材回归。脚本表、详情页图片、外部配音和模板保留文件选择。300 条素材测试先检查网页入口缺失，装桥后检查可用。自动分类、冻结文件夹和代理追加先展开工具区。分析反馈先用原片预览补齐时长再保存区间。手动导入以空文件验证登记失败且无绑定，非空损坏容器在审片登记时验证，准备阶段按现有设计延迟探测。全流程测试在生成前检查未配镜，生成后核对所选模型配镜一次，继续检查口播、画面、双轨声音、字幕、播放与冻结快照。
- 限制：桌面使用真实 IPC 测试与浏览器桥接替身，未手点系统选择器。模型由夹具响应。LUT 测到 importLut，未验证独立图形入口。页面测试分轮使用 42d2e83 与 6be8456 基线的生产构建，后者包含本单恢复提示。合入 75b36bf 后重测历史、正式导出、原路径核验和全量 tsc --noEmit，未在该提交重复整套浏览器测试。npm run build、npm run build:desktop、git diff --check 均通过。

| 测试脚本（scripts/） | 覆盖范围 | 最终通过记录 |
| --- | --- | --- |
| independent-external-narration-v2.test.mjs | 非视频入口 | PASS ordinary V2 narration retains two TTS lines and no source ASR dependency |
| independent-material-analysis.playwright.test.mjs | 桌面登记夹具 | production material analysis UI passed: whole-pool analysis, local draft, auto folders, stop/late, failure/retry, voice visual range, error groups, manual protection and restart |
| independent-original-filename-import.playwright.test.mjs | 桌面登记夹具 | independent-original-filename-import: 浏览器导入 M1，详情显示原文件名/来源/软件编号，重载与重复导入稳定 |
| live-mixcut-gap-roundtrip.playwright.test.mjs | 桌面登记夹具 | gap roundtrip browser: settings gap list, jump to bound material, save, return keeps selection/settings, counts update |
| live-mixcut-import.playwright.test.mjs | 非视频入口 | PASS 导入前选共享模型；导入不自动调用；识别中锁定模型，停止后才可换模型；旧结果不能覆盖新模型 |
| live-mixcut-large-library.playwright.test.mjs | 桌面登记夹具 | large-library browser: 300 条不同身份导入、完整结果分页/搜索/全选/批量/撤销、媒体有界、焦点与五视口通过 |
| live-mixcut-large-preview.playwright.test.mjs | 桌面登记夹具 | large-preview browser: 首排/播放器空间、单选播放、共享时间、大预览、方向键、空格、搜索、缩略图、改分类不中断、移出保留、空结果和四档视口通过 |
| live-mixcut-manual-import.playwright.test.mjs | 桌面登记夹具 | PASS manual import production UI: 真实界面原路径登记/探测/缩略图/视频播放；人工素材说明保存；坏媒体错误可见且无成功记录；无模型手动映射/原表检查/脚本修订/脚本选择与份数保存；坏表格不覆盖成功输入；任务/批次/媒体归属隔离；刷新及生产服务重启后说明/脚本/选择/份数回读；无 AI 启动 |
| live-mixcut-manual-shot-recovery.playwright.test.mjs | 两端审片 | 手动补镜页面验收通过：逐处保存、自动聚焦下一处、补齐后续做、刷新读回 |
| live-mixcut-material-auto-classify.playwright.test.mjs | 桌面登记夹具 | PASS 无脚本整批分析、自动归类、失败重试、停止保留、迟到人工优先与重启回读 |
| live-mixcut-material-bulk-undo.playwright.test.mjs | 桌面登记夹具 | material-bulk-undo browser: 默认多选隐藏、完整结果全选、筛选清空、混合状态、事务保存、失败重试、撤销、跨窗口冲突和跨文件夹隔离通过 |
| live-mixcut-material-details.playwright.test.mjs | 桌面登记夹具 | material-details browser: 拖动/逐帧预览/选段播放/窄屏/取消、非法范围保留、保存后预览/资料一致、刷新回读、失败重试、撤销、跨窗口冲突与 Luna 版本化事实回读通过 |
| live-mixcut-material-folders-e2e.playwright.test.mjs | 桌面登记夹具 | material folders end-to-end production acceptance passed |
| live-mixcut-material-folders.playwright.test.mjs | 桌面登记夹具 | material-folders browser: 三栏布局、播放中保存、多用途计数、当前文件夹搜索、移出保留预览、失败撤销/重试、冲突重放、刷新与重启回读通过 |
| live-mixcut-material-model.playwright.test.mjs | 网页已有素材 | PASS 视频导入前选模型；导入不调用；显式开始使用所选模型；停止/换模型/刷新均不自动启动 |
| live-mixcut-material-range.playwright.test.mjs | 桌面登记夹具 | material range browser: readiness panel, filmstrip, held-drag frames, selection playback stop, saved readback passed |
| live-mixcut-original-speech-reference.playwright.test.mjs | 桌面登记夹具 | original-speech-reference browser: 无 VO 原片形成实际原声引用、详情分区、改用途独立、重启回读通过 |
| live-mixcut-prepare-materials.playwright.test.mjs | 新增两端验证 | prepare-materials: 桌面原生文件/文件夹、取消、去重、同大小异内容、坏文件、停止重试、首次代理提示和网页版素材管理通过 |
| live-mixcut-preview-proxy.playwright.test.mjs | 桌面登记夹具 | preview proxy browser: first-run prompt, skip/enable, per-item status, VFR frame alignment, filmstrip reuse, offline proxy save passed |
| live-mixcut-script-intake-acceptance.playwright.test.mjs | 非视频入口 | - 混合批次旧公式保留 D1/D2，新稿统一平台小红书进入逐句配镜得 X1/X2，未选稿与干扰列不入请求 |
| live-mixcut-script-intake.playwright.test.mjs | 非视频入口 | - 刷新后仍遇待确认草稿时保留手动稿输入并提示可恢复冲突 |
| live-mixcut-script-review.playwright.test.mjs | 桌面登记夹具 | script review browser: tabs, text-only review, search, next, shared selection, settings summary, narrow layout passed |
| material-analysis-feedback.playwright.test.mjs | 桌面登记夹具 | PASS production material feedback: HTTP 451, disable from analysis and script setup, reload, restore, and write readiness |
| viral-selling-points.playwright.test.mjs | 非视频入口 | production viral selling points UI passed: source choice, detail import, extraction, limits, checks, batch reuse, versions, stop/continue, restart |
| viral-templates.playwright.test.mjs | 非视频入口 | viral templates browser acceptance passed |
