Status: ready-for-agent
Execution: resolved
Blocked by: 02 为一条素材生成并播放 720p 代理

# 06 · 用预生成缩略图和播放器逐帧定点

准备预览时一并生成或复用时间轴缩略图。剪辑师在片段编辑器拖动把手、逐帧微调和播放选段时，看到与原片时间轴对应的画面。

## 验收条件

- [x] 分别核对使用代理及直接播放原片的素材。预览准备完成后，重开可显示已准备好的时间轴缩略图，连续拖到新位置不会新增逐点后台取帧、FFmpeg 作业或整文件指纹读取。
- [x] 以带帧号和声音的运动视频核对拖动、方向键微调与选段播放。入点显示首个保留帧，出点显示最后一个保留帧，播放在排他出点结束。
- [x] 覆盖旋转、竖屏、可变帧率和贴近片尾的样本。核对显示方向、音画对应和原片微秒坐标；代理帧率和容器时长舍入不会覆盖原片时长或改变草稿边界。
- [x] 拖动只改变当前草稿。取消后重开能回到已保存范围；就绪后的首帧与拖动效果通过片段编辑器的实际入口验收。

[所属规格](../spec.md)

## Comments

2026-11-20 实施完成。

- 时间轴缩略图在准备预览时一次性生成 8 张，写入受控缓存并由 `live_mixcut_asset_filmstrips` 登记；`GET /assets/[assetId]/filmstrip?index=` 只读缓存，未就绪时按需准备一次。跳过批量代理时也会准备，保证片段编辑器能拖动看画面。
- `MaterialRangeEditor` 改用预生成缩略图，拖动只改草稿；不再请求 `/frame` 逐点取帧。入点显示首个保留帧、出点显示最后保留帧，播放在排他出点结束。
- 原片时长始终取登记值（`mediaDurationUs`），代理容器时长/帧率舍入不改变草稿边界。
- 证据：`scripts/live-mixcut-preview-proxy.test.ts`（8 张缩略图存在、按序号读取；旋转素材方向正确；VFR 素材片尾范围按登记时长保存）；`scripts/live-mixcut-preview-proxy.playwright.test.mjs` 监听网络确认拖动期间 `/frame` 请求为 0；`scripts/live-mixcut-material-range.playwright.test.mjs` 覆盖按住拖动看画面、方向键逐帧、选段播放停在最后保留帧。