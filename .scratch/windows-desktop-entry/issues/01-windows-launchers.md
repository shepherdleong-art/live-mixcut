# 01：Windows 启停入口

**要做什么：** 给桌面应用补一对 Windows 入口，双击能开、双击能关，启动顺序与 macOS 的 `.command` 一致：

- `start-desktop.cmd` → `scripts/windows/start-desktop.mjs`：依赖 → 包装运行时 → 构建戳判定／构建 → 桌面壳编译 → 数据根检查 → Electron；
- `stop-desktop.cmd` → `scripts/stop-desktop.mjs`：按状态文件与健康身份停止本实例。

**依据：** [规格](../spec.md) 的 6 条决定；启动顺序沿用 `start-desktop.command` 与[工单 10 记录的 Mac 交付说明](../../../docs/verification/10-mac-delivery.md)。

**要先做完：** 无。

Status: ready-for-agent
Execution: resolved

- [x] 双击 `start-desktop.cmd` 能起应用：窗口标题「实拍混剪」，`/`、`/live-mixcut`、`/settings` 均 HTTP 200
- [x] 首次启动自动补依赖、包装运行时和构建；之后按构建戳跳过构建
- [x] 双击 `stop-desktop.cmd` 能停：进程归零、`electron-service.json` 消失；再点一次提示「未运行」
- [x] 启动与停机落在同一个数据根（`%APPDATA%\LiveMixcut`），空库初始化出 `data/workbench.db`
- [x] 批处理文件纯 ASCII + CRLF；中文提示全部在 Node 侧
- [x] `npm run typecheck`、`npm run lint` 通过（0 error；6 条 warning 均为既有）
- [ ] Windows 原生界面验收（导入素材、制作、审片、导出、包装渲染）——不在本次范围，见规格「不做」

## Comments

2026-11-11 实施并本地验收。**两个阻塞都不是入口文件本身**，是先得修掉的既有问题：

1. **`fs.cpSync` 在含中文的路径上崩进程。** 本机 node-runtime v22.22.3 实测：复制到 `…实拍混剪工作台\…` 时以 0xC0000409 原生崩溃，纯 ASCII 路径正常，崩溃前无法 `try/catch`。`npm run setup:packaging` 因此复制不出包装运行时。`packaging/package-video.mjs` 早在 2026-09-01 为同一现象写过手写 `copyDir`；本次抽成 [scripts/runtime/copy-tree.mjs](../../../scripts/runtime/copy-tree.mjs)，`setup-packaging-runtime.mjs`、`build-production.mjs`（两处）、`sync-standalone-assets.mjs`、`sync-packaging-assets.mjs` 改走它。原生安全时仍直接调用 `fs.cpSync`，行为不变。

2. **Turbopack 漏改 `for` 更新表达式里的 `path.dirname`。** 首次构建后启动，instrumentation 加载抛 `ReferenceError: path is not defined` → 健康接口 HTTP 500 → 桌面端「实拍混剪启动失败」。产物里 5 个路由 chunk 都残留裸 `path.dirname`，源头是 [lib/data-root.ts](../../../lib/data-root.ts) 的 `for (...; current = path.dirname(current))`。该文件由提交 `fdd3dd3`（2026-11-10，交付之后）引入，**macOS 从 HEAD 构建同样起不来**，不是 Windows 独有。改成在循环体里算 parent，语义不变。

验收证据（2026-11-11，Windows 11，Node v22.22.3，Electron 43.3.0）：

- 构建：`npm run build` 退出 0；`.next/standalone` 8,206 文件 / 1,445.7 MB；`.build-stamp` 写入；包装资源（Chrome headless shell 290 文件 / 268.6 MB）与 `@ffprobe-installer` 已在 standalone 内。
- 启动：`start-desktop.cmd` 打印「构建产物是最新的，跳过构建」→ 数据目录 `C:\Users\12089\AppData\Roaming\LiveMixcut` → 窗口标题「实拍混剪」；状态文件 `{"origin":"http://127.0.0.1:10191","instanceId":"dcd5b668-…"}`，`/api/desktop/health` 身份一致。
- 界面：[窗口截图](../evidence/window-shot.png)（原生菜单栏 + 生产身份表单 + 「还没有实拍混剪任务」空态）。
- 接口：`/` 200 / 11508 B、`/live-mixcut` 200 / 11993 B、`/settings` 200 / 13119 B、`/api/live-mixcut/projects` 200、`/api/live-mixcut/readiness` 200。
- 数据根：首启初始化 `data/workbench.db` 1,339,392 B 与 `storage/`，空库，未读取原应用数据。
- 停机：`stop-desktop.cmd` 打印「实拍混剪服务已停止。」退出 0，electron 进程归零、状态文件消失；再执行一次打印「实拍混剪桌面服务未运行。」退出 0。
- 门禁：`npm run typecheck` 0 error；`npm run lint` 0 error / 6 warning（均在既有文件）。

未做：Windows 原生界面验收（导入、制作、审片、导出、包装真实渲染）、安装包、签名公证。这些仍属阶段一排除范围，本次不宣称已验收。
