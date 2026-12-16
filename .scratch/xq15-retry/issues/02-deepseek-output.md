Status: ready-for-agent
Execution: resolved

公司 DeepSeek 的对话请求由上游决定输出上限。

- [x] 文本、图片、流式和重试请求均不发送工作台输出上限，旧配置和业务参数都不覆盖。
- [x] 设置页与错误提示反映实际请求，其他模型保留原行为。

## Comments

2026-12-15 模拟请求验证旧配置 16384 和调用方显式传入 4096 均不会写入公司 DeepSeek 请求体。修复前断言失败，修复后 script-provider-stream-adapters、script-provider-deepseek-provider、script-provider-json-repair、script-provider-sse、viral-write-provider、live-mixcut-luna-boundary-provider-meta、viral-selling-points 全部通过。TypeScript、改动文件 ESLint、生产构建通过。未调用真实网关，实际默认额度由上游决定。
