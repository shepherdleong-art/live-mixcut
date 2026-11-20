# 01：修复分析反馈并并发提取卖点

Status: ready-for-agent
Execution: resolved

**Blocked by:** None

依据：[规格](../spec.md)

- [x] 总进度和逐条分析状态可见，失败素材与原因可直接定位。
- [x] 写脚本/对照提示列出缺口素材，HTTP 451 有可操作说明。
- [x] 看图提取和证据复看最多 4 路并发，结果顺序与停止续跑保持正确。
- [x] 相关阶段测试、生产浏览器测试、类型检查和改动文件 lint 通过。

## Comments

- 2026-11-14 开始排查。正式数据只读核验：最新运行 total=256、succeeded=254，2 段视觉请求均为 HTTP 451；写脚本只拦其中 1 段是因为另一段已有可用口播原声引用。卖点提取 callCount=45，其中 suspiciousPoints=35，当前复看串行。
- 2026-11-14 完成：
  - 修复首次运行时轻量轮询因 `current.run=null` 丢弃进度的问题；常显总进度、折叠摘要计数、逐卡完成/失败/未完成状态、451 操作说明。
  - 写脚本消息带编号与文件名；卖点对照视图返回逐条 `pending` 身份并展示。
  - 页内看图批次和证据复看共用 4 路上限；有界 worker 保持结果顺序，单批失败后不领新工作并等待在飞工作收尾。
- 验证：
  - `node scripts/viral-selling-points.test.ts` 通过；新增长图 4 路看图/复看与顺序断言。
  - `viral-copy-run.test.ts`、`viral-comparisons.test.ts`、`live-mixcut-material-analysis.test.ts` 业务断言通过。Windows 在测试进程内删除临时 SQLite 时仍有既有 EBUSY，验证时仅忽略最后的清理异常，没有忽略任何业务断言。
  - 隔离生产构建 + `material-analysis-feedback.playwright.test.mjs` 通过：首次运行 1/2、折叠计数、逐卡状态、451 文件名/原因、写脚本缺口身份。证据 `outputs/verification/analysis-feedback/`。
  - 隔离生产构建 + `viral-selling-points.playwright.test.mjs` 通过：导入、提取、证据、版本、停止/继续、重开回读。
  - `npm run typecheck`、改动文件 ESLint（0 error；`SellingPointPanel.tsx` 既有 img warning）、`git diff --check` 通过。
  - 根构建编译成功，但运行中的桌面应用锁定 `.next`，发布阶段 EPERM；改用隔离构建验收，未强制停止正式应用。完全退出后重新启动会正常重建。
  - 既有 `live-mixcut-material-analysis-concurrency.test.ts` 在本机两次均以首项 `3 !== 4` 失败；本次未改该素材分析执行器，保留为独立测试问题。
  - 未重跑正式 PS866 提取或真实模型；两段 451 素材仍需换视觉模型或调整素材，没有把外部拒绝伪装成成功。
- 2026-11-14 分组抽帧诊断（用户明确授权真实上传）：共 22 次请求，G13 图10（3.15 秒）与 VO67 图7（1.50 秒）单帧复现 451；其余分组通过，无“仅组合触发”的组。报告与单帧图位于 `outputs/verification/failed-material-review/`。G13 是手持尖头工具接触皮面的近景；VO67 为普通人物口播，未见明显违规内容，更像误判。
