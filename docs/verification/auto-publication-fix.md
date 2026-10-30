# 制作已完成后，正式渲染必须继续回读并自动发布

本次依据 `diagnosing-bugs`，先建立真实红反馈、最小化并提出四个可证伪假设，再做单变量探针与最小修复。没有因十分钟超时反复启动完整主链，也没有先改代码试猜。初始范围为 source `212f0d9`、精确归档构建 `HtTEsMuPEO_5qS81DQob2` 搬移后的 U1yq3M 独立数据。主任务原生应用和 p5xDib 数据均未被本任务操作。

## 真正失败的位置

原失败并非编码或包装持续十分钟。持久任务 `80f6385a-0101-4d93-9808-ce1173157205` 在 03:16:23.402 开始，03:16:44.462 已 succeeded，约 21.06 秒；真实 video.mp4 与 cover.jpg 同秒生成，但没有正式 artifact 发布。只读进程盘点也没有遗留 U1yq3M 子进程。[持久事实与诊断结论](auto-publication-fix/diagnosis.json)记录了原任务、尝试、产物数和各层边界，未将页面“正在渲染”误当作 worker 仍在运行。

## 秒级反馈与单变量验证

诊断只克隆失败的合成数据，经公开接口修改音量、重新检查／审核，再从真实生产页点一次正式导出。没有重做导入、ASR、判断、TTS，也没有内部 SQL 写成功或直接 POST 发布来代替页面自动链。保留 f3 的[原始小圈](auto-publication-fix/original-red.json)复现：渲染 17.236 秒成功，整圈 27.484 秒后仍 not_exported；页面在排队后的那次 GET 后不再回读，只发出一次 render_queued POST。

仅关闭包装后，[最小红圈](auto-publication-fix/minimal-red.json)缩短为 12.315 秒（渲染 2.13 秒），症状相同，模型调用为 0。这排除了“必须有包装／Chrome 才失败”，并得到可无人执行、不会等待十分钟的反馈命令。完整诊断脚本作为[明确标注的 debug 快照](auto-publication-fix/debug/publish-loop.mjs)保存，运行时不依赖它；旧执行路径为 `/private/tmp/live-mixcut-publish-loop.mjs`。

提出的假设依次是：完成态使轮询关闭、pending 成片列表丢失、发布 effect／忙碌状态卡住、服务端身份或审核拒绝。各自预测见机器记录。关键[时序探针](auto-publication-fix/timing-probe.json)只把排队后的第一次真实浏览器工作区 GET 延后到真实渲染结束，再放行原请求；没有伪造响应或修改应用状态。相同旧代码自行发出第二次 POST 并发布成功，整圈 6.275 秒。这说明 pending、effect 和服务端发布都可用，缺失的是完成事实回读。

## 最小产品修复与正确回归边界

根因在 `LiveMixcutTaskPanel`：轮询条件只看阶段任务缓存和批次 running。批次聚合现在正确变为 completed 后，随后新建的正式渲染尚未进入阶段任务缓存，页面在一次队列回读后就停止观察。自动发布 effect 因此一直拿着旧 workspace。

产品只改该组件的一个轮询条件：除原有信号，再看当前选中工作区的 queued／running 正式渲染任务，且控制态、任务期望态均为 running。制作状态仍保持 completed，后端聚合、审核、渲染契约、发布幂等和暂停停止规则都未改变。没有把批次重新写回 running 来掩盖问题，也没有增加轮询测试开关或生产日志。

先在 `independent-batch-status.playwright.test.mjs` 加公开生产页的自动发布回归，实际[红结果](auto-publication-fix/regression-red.txt)为“UI automatically publishes completed formal render”超时。修复编译为 `bBSZYlj7wobLYLlblbCTU` 后，无时序探针的[最小绿圈](auto-publication-fix/minimal-green.json)和[原 f3 绿圈](auto-publication-fix/original-green.json)均通过；后者真实渲染 17.332 秒，整圈 22.274 秒，页面自行完成第二次发布请求。不能把延后 GET 的诊断探针当作修复后的验证；这里两个绿色重放均为正常时序。

[永久回归](auto-publication-fix/regression-green.json)共 9 组通过，保留已有成功／部分失败／全部失败、多批次、暂停停止、重试、当前输入和历史结果、真实服务重启覆盖，并补两项直接相关行为：completed 状态下正式渲染仍自动发布真实视频／封面；真实 renders 目录暂禁新候选写入时页面读到失败、保留原发布文件，恢复权限后从 UI 点“重试导出”自行发布当前新版。该权限故障真实发生于候选目录创建，不冒充编码或模型错误；测试 finally 恢复权限。[服务日志](auto-publication-fix/regression-server.txt)、[回归日志](auto-publication-fix/regression-green.txt)和[重开后的生产页](auto-publication-fix/regression-sidebar.png)分开保存。所有测试服务、浏览器和夹具已关闭。

[构建](auto-publication-fix/build.txt)、[类型检查](auto-publication-fix/typecheck.txt)通过；[lint](auto-publication-fix/lint.txt)为 0 错误、3 条既有 unused 警告。本次未重复运行后端 52 项；原 212 的主／桌面、52 项和两轴复核是原提交的证据，不能冒称已覆盖此次新客户端提交。主任务继续负责最终固定提交的完整搬移主链和原生受影响复验，本文不提前标记它们通过。

全部输入均为已确认的合成验收数据。诊断重放没有 AI 调用；永久回归仅在既有外部边界使用本机 HTTPS 响应，SQLite、worker、文件、FFmpeg、页面和发布均真实执行，没有收费调用或用户产品素材。原始日志与完整媒体仍在对应临时根／工作树 outputs，提交内文本仅规范行尾空白，不替换实际媒体或 JSON 事实。
