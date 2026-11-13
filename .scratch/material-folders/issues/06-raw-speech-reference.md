# 06：原始口播识别与原声引用

Status: ready-for-agent
Execution: resolved
Blocked by: 05 一轮分析自动归入用途文件夹

依据：[实施规格](../spec.md) · [父任务 01](../issues/01-material-folders.md)。本任务已获用户确认；前置依赖全部完成后可领取。

**What to build:** 原文件名中没有 VO 和预写台词，软件仍能在同一轮分析中识别真实口播，显示实际原声与时间范围，保存下游可直接引用的资料。

**依赖原因：** 依赖 05 的统一分析运行、用途输出及恢复机制；本票把音频与口播发现接入该运行。

**规格覆盖：** 用户故事 10、15、16、17、41、42、48、49、50、51、53；实施决定 4、5、6。

## 验收条件

- [x] 无可信类型的原始素材结合画面观察和真实音轨识别判断口播；不按自动编号前缀决定类型，不把背景讲话自动当作对镜口播。
- [x] 无音轨不调用原声服务，已明确非口播不因分类额外强制转写；有口播但服务未配置或失败时明确缺口，其他分析继续。
- [x] 详情分别展示计划口播台词、清洗后的实际原声、可用原声范围与来源；新识别结果不覆盖计划台词。
- [x] 保存统一原声引用：素材身份、引用文本、计划台词或实际原声的来源、实际原声范围与版本；旧台词存在且原声可用时保留旧路径，无计划台词时引用已清洗的实际话语。
- [x] 没有可用原声时不生成引用；不能通过勾选「口播开头」制造原声；有讲话画面但无音轨仍保留画面用途。
- [x] 沿用既有口令清洗和边界，不虚构演员说过的内容，不为台词与原声不逐字相符新增人工审核门槛。
- [x] 原声、类型和用途分别落库，人工改用途不阻止原声完成；停止、重试、缓存命中、服务变更和迟到响应同样遵守有效运行及人工优先规则。
- [x] 原始口播、旧 VO、背景说话、无音轨、无讲话、识别失败和未配置服务均有真实媒体／可控服务验收；重启后引用与来源可回读。

## 实施边界

本票使原声资料在真实分析页面可看、可追溯、可供公开资料接口消费。写脚本使用引用归 10，定声音、字幕和成片使用同一引用归 11。

## 验证与证据

沿用原声识别及素材分析验收，在现有最高边界替换外部识别 HTTP 返回，保留真实音轨探测、资料合并、清洗和数据库写入。

每张任务独立通过其验收和适用回归，不能把功能测试或失败处理全部推到最后。完成后在 Comments 记录实际证据，再按项目约定更新执行状态。

## Comments

- 2026-11-13：依据已认可的 v2 规格拆分；等待用户确认本组任务的粒度与依赖。尚未领取或实施。
- 2026-11-13：用户确认“按这版发布（推荐）”；已发布为 ready-for-agent，尚未领取或实施。
- 2026-11-13：已实施口播类型观察、真实原声识别与统一引用。v17 新增追加版本表 `live_mixcut_formula_material_voice_versions`、`live_mixcut_formula_material_speech_references`；按集合＋素材身份保存引用文本、计划台词／实际原声来源、实际区间、服务身份、内容指纹和算法版本。`readFormulaMaterialSpeechReferences` 与 `material-view.items[].speechReference` 提供公开读取；计划台词存在时引用计划，否则引用 `cleanSourceSpeech` 后的实际原声，无可用区间时不生成引用。详情分开显示计划台词、实际原声、范围和版本；类型、用途、原声独立落库，旧 VO 缓存路径未改。
- 2026-11-13：真实临时 SQLite／FFmpeg 媒体＋可控 ASR HTTP 新测试通过（44s）。覆盖 M1 自动编号原始口播、旧 VO 计划台词与实际原声不同、背景说话、无音轨、无讲话、识别失败、未配置、缓存命中、服务变更、计划台词变更不重转写、停止／迟到丢弃、重试补齐、人工用途与类型优先、旧非 VO 不额外转写及重启回读。命令 `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-original-speech-reference.test.ts scripts/live-mixcut-material-speech.test.ts scripts/live-mixcut-material-auto-classify.test.ts scripts/live-mixcut-material-analysis.test.ts scripts/live-mixcut-material-view.test.ts scripts/live-mixcut-replacement.test.ts scripts/live-mixcut-audio-loudness.test.ts`，结果 `7/7 通过`。
- 2026-11-13：生产构建浏览器验收通过：无 VO、无计划台词的 `IMG_20261113_120000.mp4` 经一轮分析形成 `source_speech` 引用；替身记录恰好 1 次真实音轨 ASR、1 次真实抽帧画面请求。详情显示“没有预写台词”／“今天很好”／`1.2 – 2.2 秒`／来源·版本；把用途从口播开头改为痛点开头后，引用对象、区间、文本和版本不变且不重识别；重启生产服务后同样回读。证据 `outputs/verification/06-original-speech/result.json`（页面与替身错误均为空）及截图 `01-reference-details.png`、`02-folder-independent.png`、`03-restart-readback.png`。
- 2026-11-13：当前详情弹窗生产浏览器回归通过：非法范围保留、资料预览一致、刷新回读、失败重试、撤销与跨窗口冲突均通过。`npm run typecheck`、改动文件 ESLint、`git diff --check` 通过；`npm run build` 通过，仅余项目既有的 Turbopack NFT tracing 警告（最终一次构建 1 项）。本票未实现 10／11 的脚本、配镜、声音或成片消费，只交付统一引用读取。
