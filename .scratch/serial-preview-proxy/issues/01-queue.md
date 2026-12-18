Status: ready-for-agent
Execution: resolved
Blocked by: none

# 逐条领取和生成预览代理

- [x] 多条素材只领取一条，优先处理不会多开转码。
- [x] 失败后继续，关停时清理当前半成品，保留待处理任务。
- [x] 界面说明排队方式，解释两项分析试验的用途。

## Comments

2026-12-17 通过 `node scripts/live-mixcut-preview-proxy.test.ts`。使用临时 SQLite 和 FFmpeg 合成视频验证五条排队、运行中调整下一条、失败继续和关停清理。代理弹窗与两项试验的悬停说明已更新。变更文件 ESLint 无错误，测试中原有 diskInput 未使用警告一条。启动器构建戳检查已识别源码更新。
