Status: ready-for-agent
Execution: resolved
Blocked by: 无

# 04 · 验证 10 位 4:2:2 原片的 GPU 处理可行性并对比三组耗时

在 RTX 3060 和工作台实际分发的 FFmpeg 上建立可复现基准。先验证画面数据能从 CPU 解码进入 GPU 处理，再决定生产采用范围。

## 验收条件

- [x] 固定并记录样本、硬件、驱动、内置 FFmpeg、并发数、存储和缓存条件。以 4K 50 fps H.264 High 4:2:2 10 位为主组，另列可硬解对照、横竖屏旋转和音轨差异。原片及既有代理只读。
- [x] 分别验证 A 纯 CPU、B CPU 处理加 NVENC、C CPU 解码后 GPU 处理加 NVENC。使用真实目标帧测试位深与色度转换、上传、缩放、旋转和编码。记录每一步实际设备、格式与不支持原因。
- [x] 内置工具无法直接接收目标像素格式时，评估最低必要的 CPU 转换或缩小后旋转，计入传输与处理成本。若全部候选不可行，附可复现的失败证据，不将 B 的产物记在 C 名下。
- [x] 按规格轮换测试，报告逐轮整批耗时、CPU 用量、GPU 各引擎、显存、回退及失败数、文件大小与产物核验。记录 B 在空闲及代理繁忙时完整成片的播放基准。
- [x] 提出可复核的采用结论，区分推荐输入、维持现状的输入与待验证条件。提供独立复跑方式和原始统计，禁止将原路径登记耗时用作转码对照。

[所属规格](../spec.md)

## Comments

### 2026-12-16 · t04/proxy-benchmark

- 复现 set-mode 启动过早，旧流程 B0001 已生成却只捕获 0 次编码。改为计时后先带测量回调入队，再启用批次。逐条校验实际编码器与 CUDA 日志，未改生产路由。
- [实测与复跑](../../../docs/verification/04-proxy-benchmark/README.md) · [脚本](../../../experiments/proxy-10bit-benchmark/) · [原始统计](../../../docs/verification/04-proxy-benchmark/raw.json) · [设备探针](../../../docs/verification/04-proxy-benchmark/probes.json) · [产物](../../../docs/verification/04-proxy-benchmark/checks.json) · [成片播放](../../../docs/verification/04-proxy-benchmark/timeline.json)
- 两个数据根环境变量均在加载前覆盖并核验临时 DB。H 盘原片只读，前后哈希一致。三轮轮换 27 条就绪，零转码失败和回退。B0133 在 B/C 均保留 96 帧但平均 50.52 fps，严格核验每轮各 1 条告警。C 对 B 墙钟中位数下降 27.7%，编码 CPU 时间下降 42.0%，体积增加 27.0%。
- B 空闲和繁忙均完成 Electron 四镜成片组件播放，双槽 D3D11VideoDecoder，滑杆恢复 16/24 ms。使用双轨合成音，完整应用与 C 审片留给 06。建议 05 仅对同条件输入候选启用，保留 B/A 回退。
- 同步集成 tip 42d2e83 后[独立复测 C](../../../docs/verification/04-proxy-benchmark/integration.json)，3 次实际 CUDA 缩放、NVENC 编码，队列 3 就绪、无回退，复用 9 ms。仍有同一短片帧率告警。该回归未采到 GPU 占用，不混入三轮对比。
