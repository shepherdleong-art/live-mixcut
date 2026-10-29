# 工单 04：显式素材理解与表格识别验收

日期：2026-10-29。分支 `ticket/04-analysis`，以集成 `97b94ba` 为基线，实施中同步 `9c1a724` 的输出路由提取修复。所有业务数据为隔离临时空库与合成视频；原工程保持只读。

## 实现及来源

正式规格明确保留“根据文件名整理”与“分析视频画面”。固定源基线只剩画面入口，因此仅参考源历史提交 `82a7c219d3bb934c3617941fe2f0b3d140728680` 中的文件名提示、引用验证、12 项文字分组和两模式接口，补回文字整理入口。沿用现有 TextJsonModel 与供应商协议，不添加供应商。文字说明标记 `filename_and_table`，不会生成或冒充视觉有效区间。

当前版本的视频分析继续保留选中脚本范围、口播跳过、项目内按内容指纹缓存、有效区间和一次有限重试。人工说明先保存时也能补齐真实画面分析与有效区间，人工 profile ID 和内容保持不变。停止操作先持久化取消会话，再中止本进程请求；不响应中止的迟到结果也不能写入视觉缓存或说明。换模型会先停止旧会话，切换本身不启动新调用。页面刷新后可读取持久化状态。

共享尾帧修复只移植经审核的 `lib/media-core/adapters/video-analysis.ts` 差异及专门回归，未带入原工作区的画布改动。抽帧在原时间、减 100ms、减 500ms、场景起点内有限回退，清除候选旧 JPEG 并检查非空文件；模型图像与时间映射按实际回退结果排序重建。

## 红绿验证

- 专门尾帧回归先在固定源码复现：音频尾部长于视频时，FFmpeg 退出 0，读取 `5006000.jpg` 出现 ENOENT。移植修复后，真实 probe、场景检测、FFmpeg 与 JPEG 校验通过：尾帧恢复、单帧视频回退、正常采样、无画面／旧缓存拒绝及取消。仅替代最外层模型调用，没有替代抽帧器。
- 公开 API 回归先复现“人工说明导致实际视觉调用为 0 且没有有效区间”；修正后真实抽帧调用一次、有效区间可回读、原人工 profile 完整保留。
- 公开 API 先复现文件名方式仍走视觉、没有文字调用；修正后只调用文字适配器，按原文引用保存说明，视觉区间仍为空。
- 公开 API 先复现停止操作被当成无效说明保存而返回 400；修正后会话持久化为 cancelled。测试故意让外部模型忽略 AbortSignal 并迟到返回，确认迟到结果不会补入有效区间或覆盖说明。

## 真实生产服务与浏览器

`node scripts/independent-material-analysis.playwright.test.mjs` 已通过。测试启动本项目 `.next/standalone/server.js`、独立 SQLite 数据根及本机回环模型替代端点，使用本项目准备的固定 Chrome。没有 `page.route`、应用 API 替代或私有数据库注入；本地视频、上传、工作簿、探测、FFmpeg 抽帧和持久化真实执行。

1. 通过界面创建任务、上传两段 96×128、24fps、1.5 秒 H.264 合成视频。导入、刷新和选择模型不会发起 AI。
2. 导入自定义表头 XLSX，显式启动模型 A 识别；处理中改为 B 会持久化取消 A。B 只在再次点击后启动，完成识别后人工修改脚本文案并确认导入。
3. 只选择脚本 1，显式启动文件名整理，仅发送 G1，P7 不在范围内。保存人工素材说明后切至画面方式，原说明不被抹掉。
4. 显式启动画面模型 A，实际 JPEG 已到达本机替代端点；处理中选择 B 会取消 A，不自动调用 B。取消状态刷新后仍保留，迟到 A 不发布有效区间。
5. 再次显式启动 B，受控 HTTP 429 产生可见的“上游限流或并发超限”提示，两次有限尝试后失败。解除替代端点故障再点开始，G1 真实有效区间成功保存；P7 始终未分析。
6. 原人工素材 profile ID／说明、人工脚本文案仍一致。正常停止生产服务并重启同一测试数据根后，视觉分析 ID、人工说明、脚本修改均可回读，没有新增 AI 调用。

最终报告记录 7 次替代端点请求：2 次表头识别、1 次文件名整理、4 次视觉请求（含取消、两次限流尝试和恢复成功）；每次视觉请求含 3 张真实 JPEG。浏览器错误和替代服务契约错误均为空。

已实际查看两张截图：画面页显示 G1 的 0–1.5 秒有效片段与人工说明，P7 标记范围外；脚本预览显示人工修改后的文案。证据：[画面理解](04-analysis/material-understanding.png)、[脚本修订](04-analysis/table-recognition.png)、[机器报告](04-analysis/report.json)。这些截图来自行为相同的最终文字计数修订前，原“保留已有说明”标签现已修正为“跳过”，计数及业务行为不变。

## 检查与复跑

已通过：`scripts/video-analysis-frames.test.ts`、`scripts/independent-material-analysis.test.ts`、真实生产浏览器验收；现有 `live-mixcut-content-pipeline`、`material-analysis`、`material-bindings`、`import-session`、`script-editing` 五项回归。类型检查与生产构建通过；lint 为 0 错误、3 条既有 unused 警告。

```sh
npm run build
node scripts/video-analysis-frames.test.ts
node scripts/independent-material-analysis.test.ts
node scripts/independent-material-analysis.playwright.test.mjs
```

浏览器证据默认保存 `outputs/verification/04-analysis/`，可用 `LIVE_MIXCUT_ANALYSIS_EVIDENCE` 指定位置。测试结束关闭浏览器和两项本机服务，并删除临时业务库、原片和缓存。源工程未修改；没有使用用户产品素材，没有真实收费模型调用。本工单证明技术边界与保存／取消行为，真实模型理解质量仍由用户后续业务审片确认。
