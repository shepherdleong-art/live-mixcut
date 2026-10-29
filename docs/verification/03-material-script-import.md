# 工单 03：素材与脚本人工导入验收

日期：2026-10-29。工单分支：`ticket/03-import`，基于 `ec15854` 提取基础实施，完成前同步集成提交 `2ae3049`。

本项使用工单 01 已提取的现有导入业务，新增独立应用的真实生产服务验收，不改变四步流程或生成规则。原 Creative Studio 代码、数据、安装目录及用户素材未参与运行。

## 测试边界与隔离

沿用正式规格 `Testing Decisions` 已确认的页面和公开接口边界。`scripts/live-mixcut-manual-import.playwright.test.mjs` 启动新项目 `.next/standalone/server.js`，绑定随机 loopback 端口，两个数据根环境变量均指向新建的 `os.tmpdir()/live-mixcut-manual-import-*`。浏览器使用新应用安装的 `packaging/runtime/chrome-headless-shell/chrome-headless-shell`。

所有应用接口、SQLite、视频上传、本地存储、媒体探测、缩略图和播放均真实执行；没有 `page.route` 或应用内部替身。测试生成一段 360×480、24 fps、3 秒 H.264 色条视频和两行 XLSX，未使用用户产品素材。文本模型全部未配置；没有选择或启动素材分析、表格 AI 识别或制作，没有外部模型调用。

## 通过的生产模式界面路径

1. 空库首页通过表单创建 K 店、型号 `IMPORT03`、剪辑师“技术验收”的任务及首批。
2. 通过文件选择导入 `G1_展示.mp4`，公开素材索引回读一个 G1 绑定；真实缩略图响应为有效图片，界面视频可加载并播放，播放时间推进超过 0.1 秒。
3. 通过界面保存人工素材说明“人工确认的测试展示画面。”、类别“展示”和无口播标记。
4. 导入损坏的 `.mp4`，界面显示一项未完成，公开索引仍只有原来的成功绑定。
5. 导入使用自定义列名的 XLSX，在界面为六个字段逐项选列，重新预览原表，不需要模型配置；打开原文与修改记录，将脚本 1 改为“人工修订后保留的文案。”。公开草稿仍保存原 Excel 文案“第一行原始文案。”。
6. 确认两条脚本后，取消选择脚本 2，将脚本 1 份数改为 3，保存生成设置。没有配音或理解模型配置仍可保存输入，尚未开始制作。
7. 导入损坏的 XLSX，界面报错，原先确认的两条脚本保持不变。新建另一个任务及同任务内空白批次，公开接口确认其素材与脚本为空；错误的任务 ID 不能读取原批次或素材预览。
8. 页面刷新后脚本选择与份数不变；生产服务优雅退出并重启后，重新打开同一任务，人工素材说明、脚本修订、未选脚本 2 和脚本 1 的 3 份设置均能回读。

最终运行身份：任务 `496431af-eecf-4c32-a12e-ac66a5dc1d89`，首批 `50ac9ed3-fc9a-4b90-be98-7b68d9f46631`。浏览器记录 `aiStarts: []`、`errors: []`。测试结束关闭浏览器和本机生产服务，并删除本次临时业务库与上传文件。

## 自动检查

以下 10 项回归通过：

```sh
node scripts/live-mixcut-port/run-tests.mjs \
  scripts/live-mixcut-import.test.ts \
  scripts/live-mixcut-workbook.test.ts \
  scripts/live-mixcut-workbook-mapping.test.ts \
  scripts/live-mixcut-import-session.test.ts \
  scripts/live-mixcut-material-bindings.test.ts \
  scripts/live-mixcut-script-editing.test.ts \
  scripts/live-mixcut-script-selection.test.ts \
  scripts/live-mixcut-video-upload.test.ts \
  scripts/live-mixcut-material-drop.test.ts \
  scripts/live-mixcut-input-revision.test.ts
```

`npm run build`、`npm run typecheck` 均通过；`npm run lint` 为 0 错误、3 条已有 unused 警告。

复跑生产界面验收：

```sh
npm run build
node scripts/live-mixcut-manual-import.playwright.test.mjs
```

可用 `CREATIVE_STUDIO_TEST_BUILD_ROOT` 指定此独立应用的其他构建目录，`LIVE_MIXCUT_IMPORT_EVIDENCE` 指定证据输出目录。默认在忽略目录 `outputs/manual-import-verification/` 保留 `material-preview.png`、`script-settings.png`、`restarted-inputs.png`、`report.json` 和 `server.log`。素材预览截图已经人工查看，包含实际色条视频、成功来源状态和人工说明。

本项证明人工输入路径及技术持久化，不代表辅助 AI 效果、正式出片或用户真实产品素材最终验收；这些分别由后续工单及用户审片完成。
