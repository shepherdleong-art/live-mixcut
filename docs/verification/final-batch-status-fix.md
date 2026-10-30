# 最终 Spec P2：批次真实状态修复

固定初审为 `23bf254...6d671bd`，最终 Spec 仅有此项 P2，Standards 0 项。修复分支为 `codex/final-review-fixes`；沿用已确认的当前 V2 公开页面／接口、真实数据库和媒体边界。此处只记录修复与相关验证，最终统一构建、干净源码、搬移和原生复验由主任务另行完成。

修复前，以隔离空库、合成 MP4／XLSX 和真实生产服务从页面点击生成。V2 已 finished、可审片，公开批次列表仍返回 `running`，侧栏也保留旧快照。[实际失败](final-batch-status/red.txt)和[原始报告](final-batch-status/red-report.json)给出独立复现，未通过私有 SQL 写入完成状态。

后端复用工作区现有的当前请求、最新选片链、内容指纹检查和封面就绪结果，生成并保存批次聚合状态：全部可审为 completed，已有可审而其余处理中或需处理为 partially_completed，没有可审且全部需处理为 failed，其余为 running。审核是否已通过不代替制作是否完成；旧任务次数和历史版本不参与当前聚合。只更新当前批次／当前版本的派生 status，暂停、停止、输入、审核及产物都不被修改。worker 收尾和公开列表／详情／任务／工作区读取共用该事实源，也可修复旧版本留下的 running。

为让列表调用同一工作区事实，原导出目录两个只读 helper 单独放到 `batch-export-location.ts`，旧出口继续重导出，避免列表与工作区相互导入。目录、命名和导出行为未改变。前端把工作区回读同步到对应批次行，并独立轮询列表，所以当前选择空白或暂停批次时，其他批次的状态仍会更新。暂停／停止显示使用既有 controlState，保留与制作结果的区别。

[基础转绿](final-batch-status/green-report.json)验证公开状态、实时侧栏与重载侧栏一致。新增 `scripts/independent-batch-status.playwright.test.mjs` 的[完整相关主链](final-batch-status/cases-report.json)和[日志](final-batch-status/cases.txt)还验证：一个实际 ASR 失败与一个正常完成输出产生部分完成；全失败兄弟批次显示失败；空白和完成批次不串状态；当前页不切换也能看到兄弟批次失败；暂停／停止保持且迟到结果不完成停止工作；重试只推进对应批次；打开输入修改保留原结果，新请求不把旧完成版本算进来；真正停止／重启服务后各批次聚合不变且无重复 AI 工作。[重开后的真实生产页](final-batch-status/cases-sidebar.png)单独留证。这是 headless 生产界面验证，不声称 Mac 原生操作。

首次扩展脚本在重启后仍使用旧端口的保存 URL，最后一次页面导航失败；此前 API／控制态断言均已通过。脚本已改用重启后的公开 origin，再完整运行上述用例通过；该驱动问题没有通过改产品逻辑绕过。

相关检查：[主应用构建](final-batch-status/build.txt)、[类型检查](final-batch-status/typecheck.txt)、[lint](final-batch-status/lint.txt)通过，lint 为 0 错误与 3 条既有 unused 警告；批次、生成、输入修订、执行与 V2 声音五项[现有回归](final-batch-status/focused-regressions.txt)为 5/5。没有重复运行全 52 项；主任务在合入后统一执行。全部服务／浏览器和夹具已关闭。完整媒体与隔离数据留在本工作树 `outputs/verification/final-review/` 及报告 root 指向的临时测试根，交付副本由主任务保存。

外部理解、ASR、判断、TTS 与对齐仅在既有边界使用本机 HTTPS 可控响应。SQLite、任务调度、媒体探测、FFmpeg、文件和页面均真实执行；没有调用真实收费模型、使用用户产品素材、修改原 Creative Studio 或控制原生 GUI。最终两轴审查对该提交的复核、最终构建 provenance 和原生受影响检查仍由主任务完成，本文不提前标记这些步骤通过。日志仅规范行尾空白和末尾空行，原始日志仍在记录路径。
