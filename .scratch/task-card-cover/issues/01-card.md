Status: ready-for-agent
Execution: resolved
Blocked by: 无

- [x] 新旧任务按导入顺序取首个视频，卡片按需加载并处理失败。
- [x] 验证图片尺寸、格式、缓存及与原缩略图隔离。

## Comments

2026-12-14 只读核对 XC1A、PS838 的首个在线视频分别为 C0922.MP4、IMG_1003.MP4。沿用素材缩略图取样点（10%，最多 1 秒），居中裁成 480×360 WebP，独立缓存。生产构建、类型检查、ESLint、任务列表测试和 live-mixcut-task-cover.playwright.test.mjs 通过。测试用两段不同颜色视频检查先后顺序与实际颜色，验证空任务、缓存时间、JPEG 兼容和点击打开。截图见 outputs/verification/task-card-cover/cards.png。

2026-12-17 修复 Windows 原路径登记的误判。仅文件状态变更时间（ctime）变化时，设备号、文件编号均非零，且设备号、文件编号、大小和修改时间均与登记一致的原片继续可用。保留读取期间的文件身份复核、托管副本和预览代理缓存的原校验。任务卡片继续使用最早导入的在线视频及原有 480×360 WebP 缓存。新增 `scripts/live-mixcut-linked-card-identity.test.ts` 覆盖缓存复用、重复登记、离线恢复和其他身份字段变化时的拦截。
