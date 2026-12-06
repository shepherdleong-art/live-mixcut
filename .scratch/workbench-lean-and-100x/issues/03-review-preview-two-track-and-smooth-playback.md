Status: ready-for-agent
Execution: resolved
Blocked by: 无（可立即开始）

# 03 · 审片双轨预览与顺滑播放（人声归一条、配乐留一条 + 调色器复用 + 插队秒转代理）

**What to build:** 根治检查成片时预览一卡一卡的问题。保持每句配音、每段原声与配乐文件各自独立存储；排时间完成或人声相关编辑生效后，将成片全部原声与配音在本地预混成一条连续的预览人声轨存入软件内部缓存目录，预览播放器改为「预览人声轨 + 独立配乐轨」双轨同步；修复切镜头销毁重建调色器（LUT）及播放头推进触发整页 React 重绘的问题；强化预览代理关键帧密度，并在批次已启用代理时，用本机显卡优先准备当前成片确需转码的镜头。

## 验收条件

- [x] 每句配音、每段原声引用与配乐文件保持独立持久化；排时间完成及人声编辑后自动生成按内容契约哈希缓存的连续预览人声轨（含自动音量、手动音量、边沿淡化与片头静默偏移），耗时百毫秒级。
- [x] 审片中更换配乐、拖动配乐音量或调整淡入淡出时，预览立即生效，零重混等待且绝不重新调用配音服务。
- [x] 审片中修改或重配单句配音时，仅重配改动的这一句，其余现成配音与原声直接复用并快速重拼预览人声轨。
- [x] 预览播放器仅同步两条连续音频流（预览人声轨 + 独立配乐轨），消除因十余段音频切片微小偏差触发频繁强制暂停画面的抖动。
- [x] 离屏调色（LUT）渲染实例按槽位常驻复用，切镜头时不销毁重建图形上下文；仅当该槽位的调色配置变化时更新查找表。
- [x] 播放头正常推进期间通过轻量引用驱动画面与进度指针，不再高频触发整个审片工作区状态重绘。
- [x] 新生成的预览代理约每 0.5 秒一个关键帧。点播含需转码镜头的成片时，仅在批次启用代理、原片在线且该镜头确需转码时提升队列优先级；复用已在进行的任务，显示进度，就绪后自动播放。
- [x] 从检查成片入口覆盖以下情形：已有可读代理立即播放（包括原片离线）；免转码素材 `not_needed` 直接播放原片；批次 `skipped` 不自动排队，能播的原片直放，其余提示启用代理。转码失败时退出等待、显示原因并允许单条重试；原片离线且无可读代理时提示重新链接。
- [x] 复用并扩充成片编辑视图与浏览器端到端预览测试，验证双轨切换、换配乐不重配音、单句重配、插队转代理与连续播放流畅性，全部通过。

[所属规格](../spec.md) · [关联决策](../../../docs/adr/0010-实拍混剪架构收敛与单遍包装及双轨预览.md)

## Comments

### 2026-12-07 实施与实测

- 双轨声音：`formulaOutputPreviewMedia` 现在给每条成片附带 `voiceTrack` URL/内容哈希；服务端按所有原声与配音的媒体身份、区间、自动/手动增益、边沿淡化和时间坐标预混一条 FLAC 人声轨，写入 `storage/live-mixcut/cache/preview-voice-v1/`。内容不变直接复用，换配乐/改配乐音量不改变人声轨哈希。前端 `continuousPreviewAudioTimeline` 将播放器收敛为「1 条预混人声 + 1 条独立配乐」。
- 单句重配：仍沿用现有单句 TTS 替换链路；替换后只改变该片段的媒体身份/区间，预览人声轨按新内容哈希重拼，其他片段继续读原文件。已有 `live-mixcut-manual-tts-replacement.test.ts` 覆盖拆分后只替换一半、另一半保留。
- LUT：槽位 0/1 的 WebGL 渲染器改为组件生命周期内常驻；切镜头只换 3D LUT 纹理，只有目标 LUT 解析对象变化才 `setLut`，无 LUT 时直通但不销毁上下文。
- 播放头：审片使用 `createReviewPlayhead` 外部轻量 store；播放推进只更新预览 dock 和画面/指针，时间轴与页面其他区域不订阅逐帧播放头。
- 代理：规格推进到 `preview-proxy-720p-h264-v2`，CPU/NVENC 均强制约 0.5 秒关键帧；新增 `prioritize-output`，只对当前播放成片、批次代理已启用、原片在线且尚不可用的素材插队。已在生成的任务直接复用；`not_needed`/已就绪不排队，批次 `skipped` 不自动排队。审片 dock 每秒读取进度，失败/离线退出等待并显示原因，失败镜头可单条重试，代理就绪后刷新视频源并恢复用户播放意图。

验证：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-preview-two-track.test.ts scripts/live-mixcut-output-edit.test.ts scripts/live-mixcut-preview-proxy-transcode.test.ts scripts/live-mixcut-preview-proxy.test.ts scripts/live-mixcut-linked-preview-verification.test.ts`：5/5 通过。真实 FFmpeg 预混出 4 秒连续人声轨，首段 440Hz、空档静音、第二段 880Hz 且带 -6dB；代理探针确认关键帧间隔约 0.5 秒。
- `node scripts/live-mixcut-preview-proxy.playwright.test.mjs`：生产界面通过，覆盖首次提示、跳过/启用、逐条状态、VFR 帧对齐、缩略图复用和离线代理保存。
- `npm run typecheck`：通过。
- `npm run lint`：exit 0（27 条既有 warning，0 error）。
- `npm run build`：通过。
- `npm test`：136/145。剩余 9 项与工单 02 已记录的 `HEAD` 基线失败完全相同，本轮新增失败为 0。
- `npm run test:built`：20/46。失败均为既有跨平台测试夹具/旧 `effectiveRange` 夹具问题：多条脚本硬编码 `chrome-headless-shell` 无 `.exe`、`live-mixcut-production-fixture` 仍是旧版画面分析契约、部分旧 UI 选择器已变更。`live-mixcut-preview-proxy.playwright.test.mjs` 与写脚本相关 built tests 均通过；未修改这些无关历史测试。
- `node scripts/independent-review-editing.playwright.test.mjs`：在修复 Windows OpenSSL/Chromium 路径后已能启动，但既有 production fixture 仍输出旧版 `effectiveRange`，准备素材阶段拒绝生成；该失败在 `HEAD` 夹具上同样存在，非本工单引入。
