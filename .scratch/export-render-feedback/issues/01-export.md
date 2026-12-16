Status: ready-for-agent
Execution: resolved
Blocked by: 无

- [x] 核查渲染状态、任务推进与自动发布。
- [x] 处理期间锁定重复导出，展示实际进度。
- [x] 回归验证完成与失败后的操作。

## Comments

2026-12-16

- RC005 实例第一条停在正式渲染校验，后两条排队，心跳仍正常。原页面每 3 秒由批次列表、任务列表和工作区各重算一次工作区，单次实测 1.08–1.92 秒。离开详情页后首条校验完成，其余两条分别用时约 44 秒和 65 秒。重新进入并发布原选择，三条任务各只有一次渲染尝试，三份视频、封面文件与记录的 SHA-256 一致，清单存在。
- 原页面取到的任务进度为 {}，实际进度在当前尝试上。改为读取当前尝试并让渲染阶段变化立即写入。轻量查询在同批数据上执行 20 次共 8.56 毫秒，只测数据库读和视图构造。
- node .scratch/export-render-feedback/repro.cjs 在修复前复现单条和三条的重复提交入口。修复后按钮禁用并显示进度。
- node scripts/live-mixcut-export-progress.playwright.test.mjs 通过。真实导出面板配合模拟接口，覆盖连续点击、排队、编码百分比、短暂断连、无重复整批轮询、同页自动发布与失败后恢复重试入口。
- TypeScript 全项目检查和相关文件 ESLint 通过。
- node scripts/live-mixcut-renderer.test.ts 完整通过，退出码 0。真实 FFmpeg 回归覆盖渲染、进度读取、取消和完整性核验。测试环境 NVENC 探测后回退 libx264。
