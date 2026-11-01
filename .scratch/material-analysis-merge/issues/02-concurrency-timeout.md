# 02: 并发、超时和失败隔离

Status: ready-for-agent
Execution: resolved

**What to build:** 几百条素材时，画面分析最多 4 条同时在跑；一条失败不影响其他条；可以停止和继续；运行不再被 15 分钟总超时掐断。

**Blocked by:** 01 — 一键分析入口与程序底稿合并

依据：[规格](../spec.md)

- [x] 画面分析最多 4 条在飞；工作池按总和 4 设计，供 03 的口播识别共用。
- [x] 画面单条 3 分钟超时；整轮不再有 15 分钟总超时。
- [x] 429 退避并降速；连续 429 时把并发降到 1，之后再恢复。
- [x] 单条失败只记这一条，其他条照常完成；结束状态可为「部分完成」。
- [x] 停止会中止在飞请求并保留已保存结果；继续只补缺口，不重复调模型。
- [x] 300 条假素材能跑完，计数正确，不出现每条重读全部素材的平方级开销。

## Comments

- 2026-11-01：修复等待者取消后的名额泄漏，单条超时覆盖原片核验、排队、退避和模型调用；共享核验仍使用整轮信号，单条超时只取消当前等待。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-analysis-concurrency.test.ts` → 1/1 通过：4 路并发、失败隔离、继续补缺、429 降速、首个恢复窗口后从 1 路恢复 2 路、单条与共享核验超时、同轮一次哈希、300 条计数与并发均通过。
- `node scripts/independent-material-analysis.playwright.test.mjs` 通过停止、迟到结果拦截和继续；证据：`outputs/verification/material-analysis-review-fixes/browser-01/`。
- `node node_modules/typescript/bin/tsc --noEmit` 与改动文件 ESLint 通过。
