Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 01 · 人工入点、出点单条保存

剪辑师在素材详情中调好有效片段后，点击保存即可继续处理下一条。保存依据当前批次的素材记录和已登记的原片时长，返回这条素材的新范围与撤销信息。

## 验收条件

- [x] 在多素材批次中修改一条范围，保存成功后列表和预览立即回显。刷新、重开及撤销得到相应范围，人工有效片段优先于自动建议。
- [x] 验收走真实保存入口。保存期间对原片的文件访问和 SHA-256 计算均为零，不启动 FFprobe 或 FFmpeg。响应只携带本次更新，界面完成保存无需构建、传输或重新请求整批素材视图。
- [x] 入点包含、出点排他，范围在已登记的原片时长内，向内对齐后至少有 13 个完整的 25 fps 输出帧。历史素材已有人工范围可回读。缺少可信时长时说明原因，在原片在线的读取或重新登记环节补齐。
- [x] 同一表单同时修改范围和说明时，一次提交全部生效。模拟版本冲突或冻结批次后保存，应显示原因、保留草稿，且不会留下部分修改。
- [x] 同步修订 ADR-0006、ADR-0007 中关于保存人工有效片段时核验原片的约定。

## Comments

2026-11-20 实施完成。

- 保存链路：`saveFormulaAssetRanges` 与 `saveFormulaMaterialDetails` 的范围分支改为只读
  `live_mixcut_assets.mediaJson` 中已登记的原片时长，不再调用 `verifyFormulaCandidate`、
  FFprobe、FFmpeg 或 SHA-256。缺少可信时长时返回「缺少可信的原片时长…」并保留草稿；
  在线读取/重新登记环节由 `backfillAssetDuration` 补齐。
- 表单原子性：范围、说明、平台、类型、编号仍在同一个 `immediate()` 事务内写入；任一版本冲突整体回滚。
- 界面：保存后对话框不关闭，直接回显新范围并提示「已保存片段与说明，可以继续处理下一条」。
- 验收证据：`scripts/live-mixcut-preview-proxy.test.ts`（原片被替换/离线仍按登记时长保存、缺少时长给原因）、
  `scripts/live-mixcut-ranges-rotation.test.ts`（原片内容变化不阻断、越界仍报实际时长）、
  `scripts/live-mixcut-manual-range-override.test.ts`、`scripts/live-mixcut-material-details.test.ts`、
  `scripts/live-mixcut-material-readback.test.ts` 全通过；`scripts/live-mixcut-material-range.playwright.test.mjs`
  走真实保存入口，保存后范围回显、刷新/重开回读通过。
- ADR-0006/0007 与 `GLOSSARY.md` 已同步修订。

[所属规格](../spec.md)

### 整体验收（保存耗时）

`scripts/live-mixcut-preview-proxy-performance.test.ts`（真实回环路由、真实 SQLite）：

- 空闲：保存 26 ms，打开已就绪素材到首字节 3 ms。
- 后台仍在生成其他 4K 素材：保存 22 ms，首字节 3 ms；后台转码仍在进行。
- 保存期间对原片的 `readFileSync`/`openSync`/`createReadStream` 计数为 0，`processLifecycle.ffmpegProcesses` 数量不变（未启动 FFprobe/FFmpeg）；响应 `view.items.length === 1`，只携带本次素材。
- 结果写入 `outputs/verification/preview-proxies/performance.json`。