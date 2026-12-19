Status: ready-for-agent
Execution: resolved
Blocked by: 02, 03, 04

# 一次启动并行准备，按条衔接分析和最终对照

[实施规格](../spec.md) · [交互基线](../prototype.md)

复用现有运行记录和队列，后端负责接续。明确启动、停止、继续、读取状态、单条重试和重试对照的语义。任务级提取共享，批次级分析隔离。前端轮询不承担唯一的阶段推进职责。

优先检查 `app/api/live-mixcut/viral/selling-points/route.ts、app/api/live-mixcut/batches/[id]/formula/material-notes/route.ts、lib/live-mixcut/preview-proxy/queue.ts、lib/live-mixcut/formula/material-notes.ts、lib/live-mixcut/viral/comparisons.ts`。文件位置用于导航，实施前核对当前分支。

## 验收

- [x] 运行结果提供批次、当前输入版本、各阶段状态、计数、错误与恢复入口，供第一步和跨页批次进度共用。代理并发 1 仅约束代理任务。
- [x] 对照就绪只开放「生成选题建议」，已生成的有效建议可直接进入。没有用户操作不自动写稿。停止、切换批次或旧任务回包不能抢占当前导航或产生下一阶段费用。

- [x] 同一次准备同时开始提取和已开启的代理。代理最多 1 条在途。优先处理排到下一条，不影响分析与模型原并发控制。
- [x] 用可控闸门验证代理先好、卖点先好、全部已复用、跳过批量代理、部分缺代理等情况。第一条具备条件即发起，不等整批，等待不占模型额度。
- [x] 提取完成与分析结束两种顺序均只对同一版本自动对照一次。重复点击、刷新和双窗口不导致重复计费。换批次、输入变动、迟到回包不串写。
- [x] 中断后可续跑，不自动重做已成功项。停止某批不取消其他批共享代理。提取、分析和最终对照各自失败时，均能仅重试对应范围。

回归重点为 scripts/live-mixcut-preview-proxy.test.ts、scripts/live-mixcut-material-analysis-ready.test.ts、scripts/viral-comparisons.test.ts。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

- 2026-12-18 实施与验证记录见 `docs/verification/selling-point-summary-c/t05.md`，日志在 `docs/verification/selling-point-summary-c/after-t05/`。
- 原 WIP 全部保留并修复（未重置/未丢弃）：`lib/live-mixcut/formula/preparation-run.ts`（统一 start/read/stop/resume/retry(stage/single)/prioritizeProxy 编排层，约 122KB）、`preparation-wake.ts`、既有 `material-notes.ts`/`preview-proxy/queue.ts`/`viral/selling-points.ts` 的小幅导出扩展。缺失的 HTTP 路由已补：`app/api/live-mixcut/batches/[id]/formula/preparation/route.ts`（GET 只读视图 / POST start / PATCH stop|resume|retry|prioritizeProxy，复用既有 batchErrorResponse 与 `Cache-Control: no-store`；旧 API 未改）。
- 修复的主要缺陷：typecheck 6 错→0；若 worker 只按当前媒体就绪启动分析运行则 B 不能与 A 并发（改为把自动准备代理的条目并入同一次 `organizeFormulaMaterialNotes`，运行内按条等待代理、不占模型并发）；共享排队代理在新批次 prefetch 跳过登记 batchId，停止旧批会误删别批仍需的条目（已修）；提取完成无条件刷新 inputSnapshot 会吞掉提取期间输入变更（已加 pre-library 输入比较，旧回包标 interrupted 不发布）；`stepExtraction` 末尾及阶段读取漏校验旧详情页来源库（已加 `libraryMatchesDetail`，旧库保留历史但不当当前库/不用于付费分析；继续时按新详情页重新提取）；增加等待期 150ms 输入/停止监视并清理定时器与悬挂 wake Promise；文件路径 safePathSegment/原子写/0600；对照未完成阶段状态改为 `pending`（stateLabel 待对照）不提前缺镜；skipped 缺代理同时给单条生成与开启批量代理入口但不自动开启；stop/prioritizeProxy 要求批次可写、stop 不降级已完成运行、分析重试要求有效卖点库；补真实 TS loader 与任务级测试隔离、真实 sourceFingerprint 夹具、现行 `folders/2` 方法。
- 测试（隔离临时根、合成 FFmpeg/JPEG、固定假模型、可控闸门，无真实模型/生产库）：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-preparation-flow.test.ts scripts/live-mixcut-preparation-http.test.ts` → **PASS 2/2**（flow 39s，覆盖 9 组：并行启动/代理全局1/按条接续/分析并发；重复点击与刷新及新运行幂等、不写稿；跳过批量代理与部分缺代理、单条生成接续；代理优先只下一条+代理先好顺序；停止不取消共享提取/在飞与排队代理；提取/分析失败分级重试；对照失败只重试对照+改输入失效+继续只补新增并重新对照；崩溃重启/新 db 句柄续跑不重做成功项+双窗口只跑一次；代理失败单条重试+提取期间改详情页旧回包失效并按新详情页重提+只读拒绝；HTTP 2s 覆盖 GET/POST/PATCH、字段、400/404/409、只读拒绝、no-store）。回归 8/8 PASS：preview-proxy 30s、material-analysis-ready 29s、viral-comparisons 5s、material-analysis 17s、material-analysis-concurrency 66s、material-selling-point-vision 11s、viral-selling-points 19s、selling-point-comparison 6s。
- 静态/构建：`npm run typecheck` 退出 0；改动/新增 8 个 TS 文件 `npx eslint` 退出 0（0 errors/0 warnings）；合并 `integration/selling-point-summary-c` 最新 tip `3f76cf4`（t08）后提交 `2fa6d26` 无冲突并按上述复跑；`npm run build`（隔离 `.cache/production-build-*` 暂存后发布 `.next`）退出 0（Standalone static assets synced）；`npm run lint` 全仓 75 problems（31 errors/44 warnings，与 t04 后基线一致，改动文件无新增）；`node scripts/fixtures/legacy-schema/build-lean-schema-sql.ts --check`「精简结构已是最新」，**未新增/修改表列**（编排外壳只在 `dataRoot()/storage/live-mixcut/preparation-runs/` JSON）。
- 未覆盖/风险（详见 t05.md 第六节）：真实模型语义与耗时需 12/在线验收；06/07 UI 未做（本单只交付后端状态/恢复动作/HTTP）；两个独立 OS 进程同时写同一批次 JSON 无跨进程锁（Next 单服务进程内双窗口/双 db 句柄已测）；多批半成品提取的细粒度 checkpoint 复用沿用既有 viral-selling-points 测试，本单未另造夹具；既有单独分析入口不经编排层的旧库来源校验仍按 02/03 原语义；`canEnterTopics` 等同 `canGenerateTopics` 仅作生成入口门禁，已有有效选题由 08/09 自身状态进入；全仓 lint 既有 31 errors 未修（非本单范围）；未跑 desktop build/Playwright。未推送、未建 PR、未部署。
- 最终代码与文档提交见本分支 `summary-c/t05` 上 `feat(issue-05): ...` 提交（位于合并提交 `2fa6d26` 之后；提交后工作树干净）。
