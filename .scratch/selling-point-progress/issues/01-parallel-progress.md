Status: ready-for-agent
Execution: resolved
Blocked by: 无

# 并发整理卖点并显示分阶段进度

- [x] 分组整理受已有并发上限约束，乱序返回保持事实和卖点顺序，重试只计调用。
- [x] 终止错误和取消阻止后续派发与部分发布，旧版和续提可用。
- [x] 读图、核验和整理均显示真实进度，全部读完后仍能辨别正在进行的阶段。
- [x] 隔离验证后端、界面与类型，不调用真实模型。

## Comments

2026-12-14

- `node scripts/viral-selling-points.test.ts` 先复现并发峰值 1，修改后通过。模拟 84 条事实，首组挂起时其余 4 组可完成，单组重写一次不增加完成数。停止时四路同时收到取消信号，未派发第五组。受限降级、退避、终止、版本与续提均通过。
- `node scripts/viral-comparisons.test.ts` 通过。清理时显式关闭临时目录内的应用数据库连接，解决 Windows 文件占用。
- 独立生产构建及 `node scripts/viral-selling-points.playwright.test.mjs` 通过。分别暂停模拟核验、整理响应，核对三段计数，验证停止、续提、重开回读、窄窗口中失败提示与生成按钮。截图和报告位于 `.cache/selling-point-progress-ui-tNopX6/`。
- `tsc --noEmit --incremental false` 和 `git diff --check` 通过。改动文件 ESLint 无错误，有原有证据缩略图 img 提示。生产构建有已有的 FFmpeg 路径追踪警告。
- 模拟整理耗时对照，84 条事实拆为 5 组，分别模拟 3、3、2、2、3 次模型调用，等待时长按本次 13 次记录缩至 1/100。单路 4047 ms，四路 1812 ms，均按顺序保留 84 条事实。仅用于验证并发调度，未重跑真实服务。
