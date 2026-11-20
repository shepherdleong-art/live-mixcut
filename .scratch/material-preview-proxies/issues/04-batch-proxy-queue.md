Status: ready-for-agent
Execution: resolved
Blocked by: 02 为一条素材生成并播放 720p 代理

# 04 · 导入后按批次开启后台代理

剪辑师在首次导入成功后决定是否开启预览代理。工作台记住每个批次的选择，关闭代理窗口后仍在后台准备素材。

## 验收条件

- [x] 新批次首次成功导入后弹出「预览代理」窗口，可开启 720p H.264 或暂时跳过。重新进入同一批次可从素材页查看或开启，追加导入不重复弹窗。
- [x] 开启后，已有和后来追加的素材都按需要加入队列。已有批次可直接启用；对两个不同选择的批次分别追加素材，行为按各自选择执行。
- [x] 跳过批量准备后仍能为单条素材生成代理。关闭窗口继续审片，重开后能看到逐条的待处理、生成中、可用、可直接使用原片或失败状态。

[所属规格](../spec.md)

## Comments

2026-11-20 实施完成。

- 批次开关：schema v22 `live_mixcut_batch_preview_proxy_settings`，`enabled` 覆盖已有和追加素材，`skipped` 清掉未开始条目、正在生成的一条跑完；追加导入不重复弹窗。
- 首次导入后由 `FormulaVideoImportPanel.maybePromptPreviewProxy` 弹一次「开启 / 暂时跳过」；素材页二级菜单常驻「预览代理」入口，可随时重开。
- 队列在后台串行运行，关闭窗口继续；`PreviewProxyDialog` 逐条显示待处理/生成中/可用/可直接使用原片/失败。
- 证据：`scripts/live-mixcut-preview-proxy.playwright.test.mjs`（首次弹窗→跳过→追加导入不弹→从素材页开启→逐条到达 ready/not_needed）；`scripts/live-mixcut-preview-proxy.test.ts`（set-mode enabled/skipped、跳过后单条生成仍可用）。