Status: ready-for-agent
Execution: resolved
Blocked by: 无

- [x] 复现并修复补镜后检查状态不更新。
- [x] 验证拖放按有效片段换片、插入和时长不足提示。

## Comments

2026-12-14 只读回放 XC1A 批次 2，成片 01 已无缺口，原选片、排时间结果各带一个历史缺口。复检与封面期间旧逻辑都返回 pending=0。修复后按当前成片显示，检查、封面、就绪三个状态的 pending 分别为 1、1、0。工作台在检查或封面任务活跃时持续刷新。

拖放读取生成时按素材身份冻结的 renderRangeUs，人工优先。该批 85 份自动有效片段、1 份人工有效片段、6 份仍需手动设置。换片等长，插入取有效区间内前 3 秒，短于 3 秒时取实际有效时长。保留直接导入未纳入冻结输入的新素材的原有行为。未改写已有成片。

- `node scripts/live-mixcut-manual-shot-recovery.test.ts` 修复前复现待处理数 0 !== 1，修复后通过。覆盖人工有效片段回读、后端拒绝越界、补齐后续做与导出。
- `node scripts/live-mixcut-material-drop.test.ts` 验证入出点向内对齐、换片过短、插入上限和待设片段。
- 隔离生产构建运行 live-mixcut-manual-shot-recovery、independent-review-recheck、independent-review-editing 三组 Playwright 测试通过。确认按钮自动恢复，自动有效片段用于换片与追加，人工片段换片实测 0.64–3.40 秒，重启读回及实际渲染通过。报告见 outputs/verification/review-check-and-drop/result.json 和 outputs/verification/07-editing/report.json。
- TypeScript、改动文件 ESLint、git diff --check 通过。
