# 工单 01：独立启动与任务持久化验收

日期：2026-10-29。范围：当前 Mac 的独立实拍应用基础路径。

## 自动检查

以下检查在工单工作树执行通过：

- `npm run typecheck`
- `npm run build:desktop`
- `npm run build`
- `node scripts/live-mixcut-projects.test.ts`
- `node scripts/independent-task-api.test.ts`
- `npm run lint`：0 错误、3 条源代码既有 unused 警告。

公开 API 测试使用临时空库，通过任务接口创建任务与首批，关闭数据库后回读相同任务，读取首批工作区，最后执行真实调度、媒体进程和 SQLite 的优雅停机。未调用外部模型。

## Mac 原生界面操作

集成代理通过 CUA 操作实际 Electron 窗口，使用隔离数据根 `/private/tmp/live-mixcut-01-mac-qa`，未连接原应用业务库。

1. 首次启动本应用，私有服务绑定 `127.0.0.1:58323`；首页显示空的实拍任务列表。
2. 通过原生界面选择 K店，填写型号 `MAC01`、剪辑师 `技术验收`，点击「创建任务」。成功进入任务 `0d9ab703-3abf-4f01-8306-49e548af77ec`，首批及四步流程可见。
3. 使用 Cmd+R 刷新，保持相同任务与首批。
4. 点击窗口关闭按钮，显示「停止服务并退出」确认；点击「取消」，应用与任务继续保留。
5. 再次关闭并确认，Electron 以退出码 0 结束；`storage/run/electron-service.json` 被清除，原端口健康检查连接关闭。
6. 以相同隔离数据根重新启动，服务使用新端口 `127.0.0.1:59610`；首页显示同一任务卡片，点击后回到同一任务 ID、首批与四步界面。
7. 再次通过原生确认退出。

本切片完成空库启动、新建、刷新、取消退出、退出清理与重开回读。没有调用模型，没有使用用户真实产品素材。后续导入、制作、编辑、包装和导出能力由各自工单继续验收；真实模型质量及用户产品素材最终视听验收不属于本记录。

## 独立应用回归适配

集成初轮回归发现六项测试仍假定实拍混剪是原宿主中可以关闭的可选模块。独立应用始终提供该能力，旧 `CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE=0` 不再禁用应用。此次只调整测试，没有修改生产规则。

- 输入修订测试增加独立应用始终启用的断言。
- 配音阶段和包装审片测试验证旧宿主开关不阻止编辑及返工确认。
- 渲染、执行和选片测试删除只用于宿主功能禁用的案例；真实媒体渲染、取消、跨任务归属、暂停恢复、输入冻结、编辑中迟到结果拒绝和重启恢复断言保留。
- 六项定向回归 `input-revision`、`narration-stage`、`output-packaging`、`renderer`、`execution`、`selection` 均通过；对应文件 ESLint 检查通过。

复核命令：

```sh
node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-input-revision.test.ts scripts/live-mixcut-narration-stage.test.ts scripts/live-mixcut-output-packaging.test.ts scripts/live-mixcut-renderer.test.ts scripts/live-mixcut-execution.test.ts scripts/live-mixcut-selection.test.ts
```
## 集成回归复核

2026-10-29，在集成提交 `97b94ba`（已合入 01、02、03）运行 `node scripts/live-mixcut-port/run-tests.mjs --all`，52/52 通过，无历史豁免。覆盖保留模块的导入、选片、原声、配音、当前 V2 声音流水线、编辑、真实 FFmpeg 渲染、任务控制与恢复、导出身份和版本管理。四套包装的真实渲染模式与完整生产界面主流程仍由后续工单专项验收，不由这次回归结果替代。

## 干净检出中的输出接口完整性修复

集成核查发现初次 `.gitignore` 的 `outputs/` 没有锚定根目录，导致实拍 `app/api/.../outputs/...` 下的 11 个必要接口被忽略。工单工作树的首次构建包含这些物理文件，初次提交却未带入。已将仅属于项目顶层的数据、产物、构建与安装目录规则加上 `/` 前缀，并从固定源提交恢复跟踪这 11 个接口。

原提取选择集逐项核对结果保存在 [提取审计](01-extraction-audit.json)：531 个原始选择文件中，507 个已跟踪，另有 24 个固定渲染器、旧重组入口及原型模板文件按既定范围排除；没有其他意外遗漏。顶层 `outputs/`、`data/`、`storage/` 仍被忽略，实拍输出 API 路径不再被忽略。

新增 `scripts/independent-output-routes.test.mjs` 通过正式 Next 构建清单及实际 HTTP 验证预览、人工声音、配音、重选、编辑、媒体、包装预览与审核接口。测试使用隔离空库，缺少项目参数时应得到接口定义的 400 错误，覆盖接口漏入包后变成 404 的提取风险；不调用模型。

验证过程：

1. 从修复前已跟踪提交导出干净源码，在该目录独立构建成功；新接口契约测试按预期失败，报缺少人工声音公开接口。
2. 从修复后提交 `1b96a7e` 再次导出干净源码，仅带入本应用此前新装的 Node/包装依赖与浏览器，不带工作树中的其他忽略文件；`npm run build` 通过。
3. 在该干净构建启动真实本机服务，全部输出 API 的构建存在性及 HTTP 错误契约通过；测试结束停止服务并清理隔离数据。新增测试脚本 ESLint 通过。

复核命令：先 `npm run build`，再运行 `node scripts/independent-output-routes.test.mjs`。可用 `CREATIVE_STUDIO_TEST_BUILD_ROOT` 指向另一份完整的已构建目录。

原生 Mac 任务创建与退出证据继续适用；本记录补足已跟踪源码和可交付构建的接口完整性证明。

