Status: ready-for-agent
Execution: resolved
Blocked by: 无

# 画面分析失败后可在待处理重新分析和调整

- [x] 验证已设人工片段的失败素材会出现在待处理，重开和仅分析其他素材后仍可见。
- [x] 可查看失败原因、调整片段和仅重新分析这一条，成功后保留人工设置、移出失败列表。
- [x] 验证只读真实批次和隔离模拟测试，不操作用户原片和正式数据。

## Comments

2026-12-14

- XC1A 批次 2 的就绪与写稿读取函数只读复验。修改前 C0970 缺画面分析却归为就绪，待处理 0。修改后待处理 1、就绪 85、废片 6，C0970 显示失败原因，保留人工范围，不提供批量全片覆盖。
- `node scripts/live-mixcut-material-readiness.test.ts` 先失败再通过，覆盖之后仅重跑别的素材、按编号取段与补齐分析。
- 在隔离生产构建上运行 `node scripts/material-analysis-feedback.playwright.test.mjs` 和 `node scripts/live-mixcut-material-range.playwright.test.mjs` 均通过。模拟失败后人工设置分类和片段，刷新、打开调整界面、单条重试，确认请求仅含失败绑定，成功后保留分类及范围，待处理 0，两条原片均能参加写稿。测试证据保存在 `.cache/material-retry-ui-DtPVgt/`。
- TypeScript、改动文件 ESLint 及 `git diff --check` 通过。生产构建有原有的 FFmpeg 路径追踪警告。未向真实模型提交原片。
