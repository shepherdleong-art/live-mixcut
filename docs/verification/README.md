# 技术验收索引

2026-10-30，当前 Mac arm64，Node 22.22.2。集成分支为 `integration/live-mixcut-extraction`。当前状态按[工单索引](../../.scratch/live-mixcut-extraction/README.md)记录：01–09 已完成，包括 09 的原生 Finder、正式视频播放、取消退出与确认退出补验；10 已可领取，尚未领取。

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
| 整篇外部配音、网页启动配置、真实探测进程收尾及长日志时长回退 | [四项预审修复](pre-review-fixes.md) |
| 自有资源、相对链接和完整 standalone 搬移 | [资源闭包](delivery-preparation.md)、[最新干净源码与搬移证明](pre-review-fixes/final-clean-source.json) |

最新运行代码固定于 `b85650e`。从该提交的精确 Git 归档构建主应用和桌面负载，再仅复制 standalone 到另一目录，以全新数据根完成当前 V2 制作、审片修改、三次真实 f3 包装导出、跨批次归档、文件失败重试、重启和播放器检查。构建 ID 为 `DM7ZealHtlQyDofj4dX50`；[源码来源](pre-review-fixes/final-clean-source.json)、[负载审计](pre-review-fixes/final-portable-audit.json)和[完整主链报告](pre-review-fixes/final-portable-report.json)分开记录。独立归档没有 `.git`，审计中的 Git revision 保留空值，通过归档来源 SHA 和同一构建 ID 关联。

主应用、桌面编译、类型检查及 52 项保留实拍回归通过；ESLint 为 0 错误、3 条既有 unused 警告。52 项运行器只匹配 `live-mixcut-*.test.ts`；真实生产界面、媒体出片、外部配音、供应商、用量和生命周期检查在各报告中单列。没有继承旧应用综合主流程的历史豁免。

## 审查与待完成门槛

预审按规范、规格两轴独立执行。[规范复核](pre-review-rechecks/standards.md)的 3 项发现均已解决，剩余 0；[规格复核](pre-review-rechecks/spec.md)的 1 项发现已解决，剩余 0。[初审记录](preliminary-code-review.md)保留发现时的上下文。这些复核不替代全部工单完成后的正式集成审查。

用户解锁后，09 已在当前目标项目构建中实际完成 Finder 打开正确成片目录、正式视频播放、取消退出与确认退出后的服务清理，使用的是最新干净 standalone 完整导出验收保留的数据。10 仍须整合最新构建从空库创建、原生导入、审片修改、重新导出到退出及重开恢复的桌面主流程；已有切片证据与 headless 浏览器证据不代替该项整体验收。10 完成后执行最终集成审查及工作树清理。

## 媒体与服务范围

完整测试视频、封面、WAV、帧和机器报告保存在项目的 `outputs/verification/`，其中最新源码搬移证据位于 `clean-source-final-code/runtime/`，外部录音三例位于 `pre-review-external-v2/`。这些文件使用合成运动图和测试音调；它们验证帧、声音、字幕、身份及持久化契约。收费模型未调用，真实产品素材与真实模型效果仍由用户最终审片。

常规媒体探测、SQLite、文件发布、FFmpeg 和 HyperFrames 都真实执行。失败／停机验收另有明确故障注入：交付目录阻塞、探测器失败，以及真实媒体的实时扫描；成功元数据和渲染结果未用固定答案冒充。详细方法与原始红绿结果见对应报告。

运行与配置见[根目录说明](../../README.md)。当前交付准备针对这台 Mac，安装包、签名、公证和其他平台验证不在本规格内。
