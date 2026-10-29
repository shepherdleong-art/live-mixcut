# 实拍混剪

基于 Creative Studio 固定提交提取的 Mac 本地应用。首页直接进入实拍任务；采用独立空库，不导入原应用任务、素材或密钥。

准备 Mac arm64 Node.js 22：

```sh
npm ci
npm run setup:packaging
npm run build
npm run dev:desktop
```

以后可运行 `./start-desktop.command`；`--rebuild` 强制重建。启动入口会清除 `ELECTRON_RUN_AS_NODE`。首次使用需在辅助 AI 设置中配置模型、原声识别和配音服务。完整规格及工单见 [.scratch/live-mixcut-extraction/README.md](.scratch/live-mixcut-extraction/README.md)。

默认数据根为 `~/Library/Application Support/LiveMixcut`。可通过 `LIVE_MIXCUT_DATA_ROOT` 指定独立位置；保留 `CREATIVE_STUDIO_DATA_ROOT` 兼容现有媒体适配器和测试。不要将它们指向原应用数据。运行时不从原项目读取配置。

构建只复制本项目源码及本项目安装的依赖；包装依赖和匹配浏览器由 `setup:packaging` 按版本契约独立安装。首次安装需要网络，运行期不自动下载包装资源。

窗口关闭或菜单退出会显示「停止服务并退出」确认；取消继续工作，确认后停止本应用调度、媒体进程和数据库。也可运行 `./stop-desktop.command`，它仅停止状态文件与健康检查身份匹配的本应用实例。

本轮技术验收使用测试素材和外部服务可控响应，不调用真实收费模型。真实产品素材与模型效果由用户最终审片。各项实现和验收状态按工单记录。

GPL-3.0-only；来源和提取边界见 [docs/extraction-baseline.md](docs/extraction-baseline.md)。
