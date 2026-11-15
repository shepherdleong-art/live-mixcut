# Windows 桌面入口规格

Status: ready-for-agent

确认日期：2026-11-11。用户要求「加上 win 能打开和关闭的文件」。

## 背景

阶段一（[独立应用提取规格](../live-mixcut-extraction/spec.md)）明确把「Windows、Linux 或其他平台的运行验证及安装包交付」排除在交付范围外，实际交付只覆盖 macOS 的源码准备、构建和桌面运行。桌面入口因此只有 [start-desktop.command](../../start-desktop.command) / [stop-desktop.command](../../stop-desktop.command) 两个 zsh 脚本。

但代码本身一直带着 win32 分支：`desktop/service-spawn.ts` 用 `node.exe` 且 win32 上不 detach、`desktop/service-shutdown.ts` 用 `taskkill /T /F`、`desktop/service-state.ts` 为 Windows 的 rename 语义单独兜底、`lib/ffmpeg.ts` 在 Windows 改用 `@ffprobe-installer/ffprobe`、`desktop/window.ts` 明确支持 `windows` 平台、包装管线更有专门的 Windows 零弹窗 shim（`packaging/win-hide-spawn.cjs`）。缺的只有入口文件。

## 目标

在不改启动顺序的前提下，给同一套桌面能力补一对 Windows 入口：

- `start-desktop.cmd`：依赖 → 包装运行时 → 构建 → 桌面壳编译 → 数据根检查 → Electron；
- `stop-desktop.cmd`：按状态文件与健康身份停止本应用实例。

## 决定

1. **批处理只做定位，逻辑放 Node。** cmd.exe 按系统代码页解析批处理文件，UTF-8 中文提示会乱码，落进批处理的 `%ERRORLEVEL%` 判定也会被括号块和延迟展开绕晕。判定与中文输出放进 [scripts/windows/start-desktop.mjs](../../scripts/windows/start-desktop.mjs)，`.cmd` 保持纯 ASCII + CRLF。
2. **数据根只有一个判定入口。** 启动、停止、网页启动都读 [lib/data-root.ts](../../lib/data-root.ts)；Windows 默认 `%APPDATA%\LiveMixcut`（与桌面壳 `app.getPath('appData')` 的选择一致），macOS 默认不变。启动与停机必须落在同一个目录，否则停机脚本会在另一个路径上说「未运行」。
3. **显式指定私有 Node。** Windows 入口把当前 Node 交给桌面壳（`CREATIVE_STUDIO_NODE`），不再依赖 PATH 里恰好能搜到真实 `node.exe`；只有 shim 时启动会失败在健康检查超时。
4. **补 Electron 二进制。** electron 43 的 `package.json` 已不再声明 postinstall，`npm ci` 只落包目录、不解压二进制；入口在 `node_modules/electron/dist/electron.exe` 缺失时补跑官方 `install.js`（复用 `electron_config_cache`）。
5. **非 ASCII 路径的复制兜底。** 本机 node-runtime v22.22.3 的 `fs.cpSync` 在含中文的路径上会原生崩溃（0xC0000409，崩溃在原生层，`try/catch` 兜不住；纯 ASCII 路径正常，手写递归复制正常）。[packaging/package-video.mjs](../../packaging/package-video.mjs) 早有同样动机的手写 `copyDir`；本次抽成 [scripts/runtime/copy-tree.mjs](../../scripts/runtime/copy-tree.mjs)，构建与包装资源同步改走它。这条不是 Windows 独有需求的冗余，而是本项目工作目录本身含中文时构建能跑通的前提。
6. **公司 LiteLLM 不自动拉起。** 停机链只认得 `stop-litellm.sh` / `stop-stack.ps1`，Windows 上贸然后台起代理会留下孤儿进程；入口只在资源齐备时提示一句「不自动启动」。

## 不做

- Windows 原生界面验收、安装包、签名公证（仍在阶段一排除范围内，本次不宣称已验收）。
- Windows 版 LiteLLM 启停脚本。
- 改动 macOS 启动行为与 macOS 默认数据根。

## 实施中发现的阻塞（不属于 Windows 专属）

两件事都不是入口文件本身，但不修就开不起来，已随本规格一并修掉，细节见[任务 01](issues/01-windows-launchers.md)：

1. **`fs.cpSync` 在上述含中文路径上崩进程**（0xC0000409，v22.22.3 实测）→ 抽出 `scripts/runtime/copy-tree.mjs`，构建与包装资源同步改走它。
2. **Turbopack 16.2.7 漏改 `for` 更新表达式里的 `path.dirname`**，产物留下裸 `path` 标识符 → instrumentation 抛 `ReferenceError`、健康接口 500、桌面端报「启动失败」。该写法由交付后的提交 `fdd3dd3` 引入，**macOS 从 HEAD 构建同样会中断**，与平台无关。

