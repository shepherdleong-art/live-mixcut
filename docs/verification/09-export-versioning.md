# 工单 09：正式导出、任务目录与版本归档验收

日期：2026-10-30，Mac arm64。分支 `ticket/09-export`，基于集成提交 `12eb9d1`；生产服务复用该提交通过验收的独立 `.next` 与桌面构建，本项未修改产品代码。

## 范围与边界

沿用正式规格 `Testing Decisions` 确认的生产界面、公开 API 和交付文件边界。新增 `scripts/independent-export-versioning.playwright.test.mjs`，从独立空数据根创建任务，实际导入视频和 XLSX、冻结输入，经当前 V2 原声识别、AI 判断、配音、对齐、排片、制作检查和封面进入导出。数据库、调度器、FFmpeg、HyperFrames、Chrome、媒体下载与文件发布均真实执行。仅外部辅助 AI 使用本机 HTTPS 可控响应；未调用收费模型，未使用用户素材或旧应用数据。

测试素材是运动测试图、绿色原声镜头和 660 Hz／440 Hz 声音。它们证明媒体与编辑契约，不证明真人台词、真实模型判断或用户产品素材的最终质量。

## 验收结果

- 生成尚在判断阶段时，两个输出的正式导出均被拒绝；制作完成但未审核的输出也不能导出。脚本 141 全程未审核，不会进入交付文件或清单。
- 脚本 12 第 1 份保存了等长源区间裁剪（G1 从 1.000–3.750 秒）、音量、字幕、封面 0.5 秒截帧与构图，以及 f3 主副标题和时段花字。实际页面播放最新编辑结果，点击“确认这条”，再点击“正式导出选中项”；页面排队整片渲染并自动完成发布。
- 正式视频与封面经公开下载接口取得。下载内容、交付目录文件和持久化产物的 SHA-256 相同；公开任务记录中的完整渲染身份、编辑修订、原脚本号、份次和包装编号也与之相符。封面接口沿用视频产物 ID 选择同一导出对，页面封面下载已单独验证。
- 实际解码视频为 1080×1440、24 fps、152 帧，包含 5.5 秒正文和 20 帧片头封面，音频为 48 kHz。比较确定帧序号，确认正式画面使用裁剪后的源区间；实际解码确认 660 Hz 原声和 440 Hz 配音都应用保存的 -6 dB／-9 dB 音量。字幕起止保持当前时间线，新字幕出现在实际成片。配对 JPEG 与视频片头中点的平均像素差在 12 内，包装实际可见。
- 复制输入建立第二批，只选脚本 12 第 1 份，实际重新制作和审核。同一任务、同一脚本／份次／f3 身份继续导出为 `-v2`，没有批次子目录；第一批视频和封面一起移入任务旁的“旧版”，持久化产物路径同步更新，第一批的原下载身份仍能取回相同内容。
- 再修改第二批音量和字幕后，旧审核失效，旧正式成片被标记过期；制作检查完成也不能代替重新审核。重新审核和渲染后，在专用测试目录临时将归档目标变成普通文件，制造真实文件发布失败。服务返回明确失败原因；上一套有效视频、封面、产物身份、清单字节和目录内容保持不变，没有临时成功文件。恢复目录后直接重试发布为 `-v3`。
- 第一版和第二版两对归档文件的指纹保持不变。当前“成片”目录仅留第三版 MP4、配对 JPEG 和 `清单.csv`。CSV 解析后逐字段核对脚本／份次、源区间、字幕、包装、编辑修订、渲染身份、文件名与指纹；它不包含旧版或未审核输出。再次原样导出返回 `already_published`，不产生第四版。
- 真正关闭服务、重新启动同一独立数据根后，第三版产物 ID、路径、指纹和有效状态保持一致，没有重复调用辅助 AI。真实页面的正式视频播放器继续播放，页面“下载当前正式版封面”取得的内容仍与当前配对封面相同。

## Mac 目录打开

前一轮主任务曾使用本项 `RhwYwB` 保留数据启动原生 Electron。任务中断后，原 PTY 会话 `44785` 返回 `Unknown process`；此前按 `runtime/server-entry.js` 名称查找进程漏掉了被 Next 更名的 Node 服务，不能据此认定服务已退出。后续实际请求旧端口 `57695` 的 `/api/desktop/health`，确认 `ownedInstance=true`，本实例服务仍在监听。主任务随后带该测试数据根运行正式 `scripts/stop-desktop.mjs`，有序停止并以 0 退出，再用 `lsof` 确认端口 `57695` 已无监听。此清理结果不计为原生 Finder 或退出界面验收通过；当前 Mac 仍锁屏，Finder 验收待用户解锁后继续。7 项验收中已完成 6 项，`Execution: claimed` 保持不变。本轮仅修正文档，未重新启动原生应用或修改测试数据。

## 复现与保留证据

```sh
LIVE_MIXCUT_KEEP_ACCEPTANCE_DATA=1 node scripts/independent-export-versioning.playwright.test.mjs
node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-export-identity.test.ts scripts/live-mixcut-batches.test.ts
node scripts/live-mixcut-execution.test.ts --publish
node scripts/live-mixcut-execution.test.ts --mixed --publish
node scripts/live-mixcut-execution.test.ts --narration --publish
npm run typecheck
npm run lint
```

导出身份与文件版本回归覆盖脚本 12／141、多份乱序发布、错误身份拒绝、旧候选、跨批次版本号和非法字段。保留的旧版本执行回归现已通过默认 `--publish`、`--mixed --publish` 和 `--narration --publish` 三种组合，均实际渲染、发布并验证修改后的重新发布；本项独立生产服务验收另覆盖当前 V2 mixed 全流程。

旧混合模式夹具最初创建了 G1 视频却未分析画面，生成前置检查因而正确拒绝。本项先复现该失败，再最小修正测试资料：继续断言缺少分析时生成失败，通过公开供应商配置接口建立临时视觉模型，实际运行生产适配器的媒体探测、场景检测与 JPEG 抽帧，仅替代外部视觉 HTTP 响应。返回区间取实际检测到的场景，断言三秒合成视频保存为 0–3,000,000 微秒有效区间，并保留真实图片解码和视觉来源证明。相关统一配音夹具原来还总是索引不存在的原声，现在仅让该外部模型响应分支返回实际文案的 TTS 分配。没有直接写入分析通过记录，没有关闭分析或修改生产、审核、发布规则。红绿结果见[补充回归报告](09-export/legacy-execution.json)。

类型检查通过；ESLint 为 0 错误、3 条既有 unused 警告。验证日志位于 `/private/tmp/live-mixcut-09-main.log`、`/private/tmp/live-mixcut-09-regressions.log`、`/private/tmp/live-mixcut-09-execution-publish.log`、`/private/tmp/live-mixcut-09-types.log` 和 `/private/tmp/live-mixcut-09-lint.log`。

完整媒体与报告保存在忽略目录 `outputs/verification/09-export/`；提交内保存精简截图和机器报告。最终测试根、项目／批次／计划／产物 ID 与绝对导出路径见机器报告，测试根保留合成输入和临时 HTTPS 测试证书供后续 Mac 验收。结束时生产服务和替代端点均关闭；不复制这些临时设置到用户默认数据位置。

提交内证据：[最新编辑审片](09-export/latest-edited-review.jpg)、[首版正式导出](09-export/first-formal-export.jpg)、[重启后第三版播放](09-export/reopened-v3-formal-export.jpg)、[第三版正文帧](09-export/v3-body.jpg)、[配对封面](09-export/paired-cover.jpg)、[机器报告](09-export/report.json)、[当前清单](09-export/清单.csv)。

最终全绿自动验收数据根为 `/var/folders/4y/v3q6w0gn7v7f4r79h9gjjk3r0000gn/T/live-mixcut-production-HnZL41`。原生验收另使用同内容、不同记录 ID 的前一轮保留根 `/var/folders/4y/v3q6w0gn7v7f4r79h9gjjk3r0000gn/T/live-mixcut-production-RhwYwB`，项目 `30c80e1e-aef7-4982-a4e9-4a19c6aa96ee`、第二批 `9f9e8447-beef-4c8e-8e72-9051da99b2d7`、计划 `955a88b9-437e-4f35-953c-f9d6a309b225`。其导出目录是该根下的 `storage/live-mixcut/exports/20261030-K店-EXPORT09-实拍混剪-技术验收/成片`。两轮都保留测试输入、证书和完整 v1/v2/v3 交付。

补充回归日志：`/private/tmp/live-mixcut-09-mixed-publish-red.log`（修复前缺少 G1 分析）、`/private/tmp/live-mixcut-09-mixed-publish-green.log`、`/private/tmp/live-mixcut-09-fixture-default-publish.log`、`/private/tmp/live-mixcut-09-fixture-narration-publish-green.log`。补充检查仍为类型检查通过、ESLint 0 错误及 3 条既有警告。Mac 验收仍为 6/7，`Execution: claimed`；本次未启动原生应用或操作保留数据。
