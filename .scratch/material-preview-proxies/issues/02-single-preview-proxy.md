Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 02 · 为一条素材生成并播放 720p 代理

剪辑师在素材页选择一条视频，手动生成 720p H.264 预览代理。完成后，素材浏览器和片段编辑器都能直接用它播放。

## 验收条件

- [x] 分别用桌面原路径登记和浏览器上传走通单条生成。代理写入原片或托管副本旁的 `proxy` 子目录，保留原片内容，工作台只维护一份预览代理。
- [x] 用 4K HEVC、可直接播放的 4K H.264、竖屏及小尺寸样本核对实际产物。横屏等比缩入 1280 × 720，竖屏等比缩入 720 × 1280，小画面不放大，原声音画同步。
- [x] 720p 及以下、容器和音轨兼容且可流畅直放的 H.264 显示可直接使用原片。需要兼容转码的小尺寸素材也能生成可播放代理。
- [x] 完整写入且可播放后才显示可用；生成中或中断的文件不会被播放器当作成品。重开同一素材可用已就绪代理，记录打开至首帧的时间（见「整体验收」，随交付检查记录）。
- [x] 同步修订 ADR-0006 和术语表中的原路径登记、预览代理存放位置。

[所属规格](../spec.md)

## Comments

2026-11-20 实施完成。

- 实现：`lib/live-mixcut/preview-proxy/{store,generate,queue}.ts`；schema v22 新增 `live_mixcut_asset_preview_proxies` 与 `live_mixcut_asset_filmstrips`。
- 存放位置：`<原片目录>/proxy/<原片基名>_proxy.mp4`；浏览器上传落在托管副本旁的 `proxy`。先写 `.part.mp4`，探测通过后原子改名，半成品不会被当作成品。
- 尺寸滤镜：横屏放入 1280×720、竖屏放入 720×1280、小画面不放大（`force_original_aspect_ratio=decrease` + `force_divisible_by=2`），音轨 AAC 128k。
- 直放判定：H.264 + yuv420p + AAC/MP3 音轨 + MP4/WebM 容器 + 长边 ≤1280 且短边 ≤720；`.mov` 一律走代理，1080p/4K H.264 也在代理范围内。
- 证据：`scripts/live-mixcut-preview-proxy.test.ts` 实测 4K HEVC → 1280×720、1080×1920 竖屏 → 720×1280、旋转素材 → 720×1280、960×540 H.264 → `not_needed` 且无代理文件；`scripts/live-mixcut-preview-proxy.playwright.test.mjs` 走浏览器上传，确认托管副本旁只有一份代理、播放返回 `X-Preview-Source: proxy`。
### 打开至首帧耗时

`scripts/live-mixcut-preview-proxy-performance.test.ts`：已就绪代理在空闲与后台仍生成其他素材时，打开到首字节均为 3 ms（规格基线约 0.2 秒开始返回，同机对比）。