Status: ready-for-agent
Execution: resolved
Blocked by: 无

- [x] 复现并修复人工片段等长截取保存失败。
- [x] 验证回读、撤销和无效请求。

## Comments

2026-12-14 双击素材后，原 trim 命令只更新入出点，片段仍指向旧核验记录。素材预览现在对人工画面明确请求重新核验，等长移动超出原记录时核对原片、有效片段与保护动作，在同一事务内追加记录并更新片段。原声超出核对区间时提示重新核对台词。未请求核验的普通 trim 保持原限制。

修复前运行 `node scripts/live-mixcut-manual-shot-recovery.test.ts` 复现“人工素材或取用区间与核验记录不一致，请重新核验”。修复后该测试通过，覆盖保存、越界、旧修订、撤销重做和重试配镜。人工换片测试 `node scripts/live-mixcut-manual-media.test.ts` 和带 `--speech` 的原声用例均通过。独立生产构建运行 `node scripts/live-mixcut-manual-shot-recovery.playwright.test.mjs` 通过，双击后左移一帧，完成并刷新后区间正确。证据见 `outputs/verification/review-manual-trim/result.json`。类型检查与 git diff --check 通过。
