# 有效片段人工优先、拖动预览与首尾复核

验收日期：2026-11-16。

## 已确认原因

- 素材资料保存把 AI 动作和原声建议合并成强制保护。持续运镜覆盖全片时，人工缩短任意一端都会被拒绝。最小复现使用真实 SQLite、ffmpeg 原片核验和保存函数，不使用真实模型。
- PS289 当前批次 127 条画面分析中，96 条的有效范围数值覆盖全片。截图中的 M31 初判与复核均返回 entire。运行构建与当时源码一致，不是旧版本或缺字段回退。
- 旧 fps 舍入会把采样时刻稍后的图标作 0 秒；首尾复核的间隔用窗口长度除以图片数，漏掉末尾一个采样间隔。色码视频分别复现两项问题。
- M31 约 7.7–8.1 秒的抬镜、随后回摆被模型认作正式展示。静帧证据不能确定精确人工出点，也不能证明提示词改动已经改善真实识别率。

## 实现

人工片段保存不再继承自动保护；动作、原声、边界事实仍独立保留。界面提供原片视频、两个可拖动的端点、播放头、选段播放、逐帧键盘与按钮、秒数微调和非阻塞提醒。保存仍校验来源身份、真实时长、最少输出帧数、版本冲突和只读批次。见 ADR-0007。

复核升级为 `boundary-review/2`：采样保留实际首帧并覆盖窗口末帧，不增加 24 张图片上限；去掉重复灌入的初判理由，要求独立比较相邻画面的构图和运动变化。旧复核在用户显式启动分析时补齐，浏览不调用模型，失败可重试，人工范围不被覆盖。

时间标签仍为采样格点，不是逐帧原始 PTS。已验证 25/60 fps 合成视频的首尾覆盖；没有把这项验证当作真实模型识别质量验收。

## 验证

以下 7 个脚本通过：

```
node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-manual-range-override.test.ts scripts/live-mixcut-boundary-frame-timing.test.ts scripts/live-mixcut-material-details.test.ts scripts/live-mixcut-effective-boundary.test.ts scripts/video-analysis-frames.test.ts scripts/live-mixcut-boundary-review.test.ts scripts/live-mixcut-generation-material-snapshot.test.ts
```

独立生产构建后运行 `scripts/live-mixcut-material-details.playwright.test.mjs`，真实页面／API／SQLite／媒体验证：拖动、即时预览、逐帧操作、到出点暂停、保存、刷新回读、取消、窄屏、错误保留与重试、撤销、跨窗口冲突、AI 全片持续动作的人工覆盖。模型请求仅由本机 HTTP 测试服务回答。

类型检查、定向 ESLint、`git diff --check` 通过。界面截图及结构化结果在 `outputs/verification/effective-range-editor/ui/`。

常规生产编译成功，但正在运行的 Windows 桌面占用 `.next`，替换目录时返回 EPERM。旧产物未替换；独立生产构建及验收均成功。完全退出当前软件，再用 `start-desktop.cmd` 启动，现有构建戳会触发新构建。旧素材需显式点“分析素材”更新复核结果。
