# 技术验收索引

2026-10-30，当前 Mac arm64，Node 22.22.2。集成分支为 `integration/live-mixcut-extraction`。当前状态按[工单索引](../../.scratch/live-mixcut-extraction/README.md)记录：01–10 技术验收已完成。09 原生目录与播放补验、10 从空库开始的原生完整流程均已执行；正式集成审查、发现修复及最终复验已完成，见[最终完成记录](final-completion.md)。

## 当前通过的检查

| 能力 | 证据 |
| --- | --- |
| 独立空库、任务首页、桌面创建与退出 | [01 基础](01-desktop-foundation.md) |
| 理解模型、ASR、TTS 设置与受控公司服务 | [02 设置](02-ai-service-settings.md) |
| 视频、表格、人工说明及脚本修订 | [03 导入](03-material-script-import.md) |
| 文件名整理、画面理解、显式识别和取消保护 | [04 分析](04-material-script-analysis.md) |
| 当前 V2 原声／配音、真实播放器及失败处理 | [05 制作](05-single-output-preview.md)、[已执行的原生预览](05-native-preview.md) |
| 多批次、暂停停止、失败重试和在途停机恢复 | [06 恢复](06-batches-recovery.md) |
| 裁剪、替换、构图、字幕、音量与配乐 | [07 审片](07-review-editing.md) |
| 字体、封面、随机设置及四套真实包装渲染 | [08 包装](08-cover-packaging.md) |
| 最新审片交付、配对封面、CSV、v2/v3 归档、失败重试、重启及原生目录/播放/退出 | [09 导出](09-export-versioning.md)、[原生观察](09-export/native-export.json) |
| 最终独立性、空库原生创建／导入／编辑／导出／Finder／退出／重开 | [10 交付](10-mac-delivery.md)、[本轮原生观察](10-delivery/observations.json)、[源码与负载审计](10-delivery/source-audit.json) |
| 整篇外部配音、网页启动配置、真实探测进程收尾及长日志时长回退 | [四项预审修复](pre-review-fixes.md) |
| 自有资源、相对链接和完整 standalone 搬移 | [资源闭包](delivery-preparation.md)、[最终干净源码](final-review/final-runtime/clean-source.json)、[完整搬移主链](final-review/final-runtime/portable-report.json) |
| 正式审查发现、批次侧栏与自动发布回归 | [正式集成审查](final-integration-review.md)、[状态修复](final-batch-status-fix.md)、[自动发布修复](auto-publication-fix.md) |
| 最终构建原生新修订、自动导出、Finder、退出与重开 | [最终完成记录](final-completion.md)、[分阶段原生观察](final-review/final-runtime/native-observations.json) |
| 外部配音界面、原声顺序、禁止静帧、任务删除、归档、侧栏、同源门和媒体收尾 | [审查问题修复](review-fixes.md) |
| Luna 素材边界 T01–T15：分析、回读、人工覆盖、冻结、排时间、媒体边界及失败竞态 | [Luna 07 整链验收](luna-07-workflow.md)、[详情页证据](luna-07-workflow/07-luna-readback.png) |
| Luna S01–S07 固定回放、媒体冻结、失败分支与人工参考缺口 | [Luna 08 真实素材验收](luna-08-real-material-validation/report.md)、[可播放对照](luna-08-real-material-validation/index.html) |
| Luna 两轴审查整改：身份、来源、冻结 ASR、内容缓存、视频流终点、绑定隔离与决策失效 | [Luna 审查修复](luna-review-fixes.md) |
| 脚本与口播 A 版：整批就绪、拖动选段、三页签纯文字审稿、共享勾选、只选可生成、全文改稿与新旧两版 | [A 版验收](script-layout-a.md)、[整批就绪](../../outputs/verification/13-material-range/01-batch-readiness.png)、[纯文字审稿](../../outputs/verification/12-script-review/02-review-desktop.png)、[往返](../../outputs/verification/14-gap-roundtrip/03-back-to-settings.png) |

此前最终产品提交为 `0fef0edf4caee9c1a212111b5635cce2fdb0ac2a`。原目标主应用／桌面构建 ID 为 `fcZi_8W9-tPZDrvzOxgwe`。从同一提交的精确 Git 归档重新构建，构建 ID 为 `dlHaFX_tI_5--fUrstphO`，再仅复制 standalone 到另一目录，以全新数据根完成当前 V2 制作、审片修改、三次真实 f3 包装导出、跨批次归档、文件失败重试、重启和播放器检查。[源码来源](final-review/final-runtime/clean-source.json)、[负载审计](final-review/final-runtime/portable-audit.json)和[完整主链报告](final-review/final-runtime/portable-report.json)分开记录。独立归档没有 `.git`，审计中的 Git revision 保留空值，通过归档来源 SHA 和同一构建 ID 关联。

此前主应用、桌面编译、类型检查及 52 项保留实拍回归通过；当时 ESLint 为 0 错误、3 条既有 unused 警告。2026-10-30 复审后的整改工作树已完成主应用与桌面构建，类型检查通过，ESLint 为 0 错误、4 条 warning，54/54 回归通过；当前构建 ID 为 `CCFuQX_yhFoyGnDXokssG`，证据见[审查问题修复](review-fixes.md)。运行器只匹配 `live-mixcut-*.test.ts`；真实生产界面、媒体出片、外部配音、供应商、用量和生命周期检查在各报告中单列。没有继承旧应用综合主流程的历史豁免。

## 审查与原生复验

预审按规范、规格两轴独立执行。[规范复核](pre-review-rechecks/standards.md)的 3 项发现均已解决，剩余 0；[规格复核](pre-review-rechecks/spec.md)的 1 项发现已解决，剩余 0。[初审记录](preliminary-code-review.md)保留发现时的上下文。全部工单完成后另行执行[正式集成审查](final-integration-review.md)：侧栏进度 P2 及随后发现的自动发布回归均已修复，两轴最终复核剩余均为 0。

09 使用已有完整交付数据补验目录、播放与退出；10 另以全新独立数据根执行原生创建 MAC10、原生文件导入、显式分析、混合制作、字幕修改、f3 正式导出、播放到尾、Finder 三文件、取消关窗、确认退出和重开回读。重启前后完整 card 相等、10 个后台任务 ID 不变、无新增模型调用；两次退出 code 0，状态文件移除且服务端口拒绝连接。10 的正式渲染在关窗前结束，不声称原生在途中断；06 和预审媒体进程检查提供独立在途恢复证据。

最终原生复验又实际观察侧栏从待生成、制作中变为已完成；最新构建以新字幕修订触发全新正式渲染，只点一次导出后自动发布成功。原生播放器到片尾、Finder 三文件、取消／确认退出及重开回读均通过：完整 card 相等、12 个任务身份／状态／尝试次数不变、模型调用总计仍为 5 次。最终原生实例和 fixture 均已退出。[分阶段记录](final-review/final-runtime/native-observations.json)说明初始空库流程与最终受影响修订各自使用的版本。可安全移除的工作树已正式归档，其余因应用占用或当前聊天主工作区保护而保留，见[清理结果](final-review/worktree-cleanup.json)。

## 媒体与服务范围

完整测试视频、封面、WAV、帧和机器报告保存在项目的 `outputs/verification/`，其中最终原生交付位于 `final-review-native/delivery/`，最终源码搬移证据位于 `final-completion-portable/` 与 `final-completion-portable-delivery/`，外部录音三例位于 `pre-review-external-v2/`。这些文件使用合成运动图和测试音调；它们验证帧、声音、字幕、身份及持久化契约。收费模型未调用，真实产品素材与真实模型效果仍由用户最终审片。

常规媒体探测、SQLite、文件发布、FFmpeg 和 HyperFrames 都真实执行。失败／停机验收另有明确故障注入：交付目录阻塞、探测器失败，以及真实媒体的实时扫描；成功元数据和渲染结果未用固定答案冒充。详细方法与原始红绿结果见对应报告。

运行与配置见[根目录说明](../../README.md)。当前交付准备针对这台 Mac，安装包、签名、公证和其他平台验证不在本规格内。
