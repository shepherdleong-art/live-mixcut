# Windows 桌面入口 · 任务索引

2026-11-11 新建。规格见 [spec.md](spec.md)。阶段一交付只验收 macOS，这一份补的是 Windows 的启停入口。

| 编号 | 任务 | 状态 | 要先做完 |
| --- | --- | --- | --- |
| 01 | [Windows 启停入口](issues/01-windows-launchers.md) | `ready-for-agent`（已实施，`Execution: resolved`） | 无 |

## 背景

用户要求「加上 win 能打开和关闭的文件」。仓库此前只有 `start-desktop.command` / `stop-desktop.command`（zsh），而 `desktop/`、`lib/ffmpeg.ts`、包装管线本身已有 win32 分支，缺的只是入口。

## 与本仓库其它文档的关系

- 启动顺序沿用 [独立应用提取规格](../live-mixcut-extraction/spec.md) 的实现决定 19「桌面与本机服务」和[工单 10 的 Mac 交付说明](../../docs/verification/10-mac-delivery.md)记录的四条命令。
- 数据根判定只维护在 [lib/data-root.ts](../../lib/data-root.ts)，本次把 Windows 默认值加进去，macOS 默认值不变。
