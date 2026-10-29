# 工单 05：单条制作与审片预览验收

日期：2026-10-29 至 30，当前 Mac。工单分支 `ticket/05-preview`，从已完成 01–04 的集成提交 `4e51fa0` 开始。

## 实现与测试边界

既有实拍混剪模块已经具备当前 V2 的选片、原声识别、AI 判断、声音编排、配音、排时间、制作检查和封面能力。本工单通过真实生产服务与界面贯通这些能力；唯一的产品代码修正，是移除新制作不支持的“只用真人原声”选项和相应说明。当前页面只提供 ADR 0001 确认的“原声优先，其余配音”和“统一配音”，后端已有规则及必要的旧类型／回归没有重写。

TDD 在修正前的真实生产页面复现：纯原声选项仍出现，而当前公开生成入口固定使用 `formula-generation/2`，该版本拒绝这个声音方式。页面断言由 1 个不受支持选项变为 0 个，并继续验证两个有效方式可用。

新增 `scripts/independent-single-output.playwright.test.mjs`，以及测试侧共享的 `scripts/live-mixcut-production-fixture.mjs`。所有应用接口、SQLite、调度器、文件存储、探测、抽帧、音频准备与预览均使用生产代码；没有拦截应用 API，没有向业务内部添加测试开关，也没有直接写库来构造成功结果。

外部服务使用本机回环 HTTPS 替代端点。临时证书通过子进程 `NODE_EXTRA_CA_CERTS` 信任，未关闭 TLS 校验；临时证书、假密钥和业务库不提交。未知的模型请求或协议路径会明确失败。没有调用真实收费模型，没有使用用户产品素材。

## 通过的完整生产路径

1. 使用公开接口配置理解模型、火山 ASR 和既有 V-API 配音；导入真实生成的两个 H.264 测试视频和 XLSX。配置和导入不调用模型，表格识别与视频分析分别显式启动。VO1 含 660 Hz 可听测试音，G1 为 24 fps 动态色条；配音端点返回真实 48 kHz、2 秒、440 Hz WAV。
2. 在真实界面点击“生成”，得到明确归属的 1 条输出；本批输入变为只读，尝试修改冻结设置返回 409。
3. 实际后台执行选片 → 提取原声音频并调用 ASR → AI 判断 → 定声音 → 仅给未由原声覆盖的“轻松擦洗。”配音 → 逐字对齐 → 排时间 → 真实制作检查与封面。第一行“坐得稳。”使用原声，不重复合成配音。
4. 公开安排视图返回可编辑的当前 V2 结果和实际媒体地址。公式顺序保留为 VO1、G1；原声取 0.125–2.875 秒，正文第一段为 0–2.75 秒；配音在正文 2.75–4.75 秒播放，G1 继续使用实际原片至 5.5 秒，沿用既有 0.75 秒收尾。两段均为正常速度，不靠静帧或变速补长。
5. 字幕与声音保持对应：“坐得稳”为正文 0.125–2.625 秒，“轻松擦洗。”为 2.85–4.65 秒。原声轨仍链接 VO1 画面。
6. 通过应用返回的预览地址读取并真实解码两种声音：原声频率 660 Hz、RMS 约 0.0887；配音频率约 439 Hz、RMS 约 0.0884；均为 48 kHz、非静音媒体。没有静音占位。
7. 打开“检查成片”，点击实际播放器，播放位置跨过原声和配音两段；页面分别显示绿色视频、“坐得稳”字幕，以及动态色条、“轻松擦洗。”字幕。浏览器错误和替代服务契约错误均为空。
8. 通过应用关闭接口停止生产服务，再用相同测试数据根启动新进程。当前输出版本、声音时间线和审片视图保持一致；已经完成的配音不重复合成。
9. 同一隔离测试库中的另一个任务让 ASR 返回受控错误码 `45000001`。界面显示“识别原声（需处理）”及明确原因；就绪数量为 0，公开安排视图没有输出版本、可编辑片段或可播放预览，没有伪造成功时间线。

实际查看的证据：[原声预览](05-preview/mixed-preview.png)、[配音预览](05-preview/narration-preview.png)、[重启回读](05-preview/restarted-preview.png)、[识别失败](05-preview/recognition-failure.png)、[制作进度](05-preview/production-progress.png)、[机器报告](05-preview/report.json)。正文为 5.5 秒；播放器另含既有 20 帧片头，显示总长约 6.33 秒。

## 复用回归与检查

以下八项现有回归全部通过：`live-mixcut-voice-pipeline`、`source-speech`、`speech-stage`、`narration-stage`、`external-narration`、`renderer`、`timeline`、`scheduling`。其中外部配音回归使用真实音频文件／字幕输入，验证现有适用路径；真实渲染回归解码并检查片段、声音、字幕与过期／取消结果，未替代本地渲染器。

`npm run typecheck`、`npm run build` 均通过；`npm run lint` 为 0 错误、3 条既有 unused 警告。

```sh
npm run build
node scripts/independent-single-output.playwright.test.mjs
node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-voice-pipeline.test.ts scripts/live-mixcut-source-speech.test.ts scripts/live-mixcut-speech-stage.test.ts scripts/live-mixcut-narration-stage.test.ts scripts/live-mixcut-external-narration.test.ts scripts/live-mixcut-renderer.test.ts scripts/live-mixcut-timeline.test.ts scripts/live-mixcut-scheduling.test.ts
```

设置 `LIVE_MIXCUT_KEEP_ACCEPTANCE_DATA=1` 可保留本轮临时测试数据供后续验收；测试结束仍会停止本机应用和替代服务。默认会删除临时数据根。`outputs/verification/05-preview/` 保留截图、报告、公开安排 JSON、实际预览媒体和服务日志。共享 helper 提供真实服务启停、公开 JSON 客户端、固定混合声音准备和测试进程句柄；其持有判断请求的控制只用于单请求场景，多请求控制由后续任务按实际需要扩展。

本项完成单输出制作和可播放审片预览。正式 MP4 导出、多批次及四套包装的真实渲染仍由后续工单验收。本轮声音是测试音，转写／判断／对齐是替代服务答案，不能据此判断真实演员台词、音色、模型理解质量或用户产品素材最终视听效果。
