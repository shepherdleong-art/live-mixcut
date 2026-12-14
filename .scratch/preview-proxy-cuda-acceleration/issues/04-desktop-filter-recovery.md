Status: ready-for-agent
Execution: resolved
Blocked by: 无

# 04 修复桌面版预览代理切换到 CPU 解码后缩放失败

- [x] 在隔离数据目录用生产构建复现，并验证 10 位 4:2:2 竖屏素材能生成 720×1280 的预览代理。
- [x] 代理转码失败时优先显示实际滤镜错误，避免把 edit list 提示当成失败原因。
- [x] 新构建验证通过后重启，先重试 C0922，可用后恢复 XC1A 剩余失败项，核对代理可读性和原片未改写。

## Comments

- 桌面端 92 条均为 failed，启用状态为 enabled。单条重试捕获桌面命令缺少宽度表达式的结尾，源码直接执行能转码。
- 2026-12-14 使用 C0923 对照，旧构建的缩放表达式在 min(iw,720 后缺少 `))'`，FFmpeg 报 `No such filter: 'ih)'`。以冒号拼接完整参数后，打包结果与源码一致，同一文件经 CPU 解码、NVENC 编码转码成功。原先出现的 edit list 提示在成功时也存在。
- `node scripts/live-mixcut-preview-proxy.playwright.test.mjs` 用 10 位 4:2:2 竖屏样例在旧生产版复现 failed，隔离构建修复版通过。转码、队列、性能三组测试通过，修改文件 ESLint 与 git diff --check 通过。
- 切换已验证的构建并重启后，C0922 经工作台重试就绪。批量开关随后被切换到 skipped，保留现场选择。工作台已有 9 条成功时，通过 retry 接口提交余下 83 条。11:44 核对 92 条 ready、0 条失败、0 条未完成，均为 720×1280。共 91,322,590 字节，无 .part 残留。
- 逐条核验工作台预览接口首尾 Range 响应及 Chromium 首帧和跳转到 85% 的画面，全部通过。原片大小与修改时间均未改变。诊断验证记录保存在本机 .cache/debug-xc1a-proxy 目录。
