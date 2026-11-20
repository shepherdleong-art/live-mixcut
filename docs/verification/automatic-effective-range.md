# 自动有效片段验收（2026-11-16）

依据 ADR-0008，人工设置优先；明确开拍口令结束后开始、停拍口令开始前结束；缺失的一端裁 1 秒。原来的拖动、实时预览、帧步进与保存保留。

## 实现与边界

- `effective-boundary-policy.ts` 纯计算，保存独立规则版本和两端来源。支持合并／分词的 `321 action`、`OK cut`、中文倒数等完整独立口令，忽略普通 `OK`、`好舒服`、`action camera`、计划台词中的同名词和无效词级时间。
- 当前素材视图用已有探测时长、视觉观察和成功声音缓存本地计算；读取不落库、不请求模型。显式分析会保存新边界，非口播也检查画外口令，无音轨不调用识别。配置关闭后仍可复用已有口令事实。
- 视觉模型不再接收有效片段判断任务，也不再调用首尾视觉复核。老解析器保留给旧记录兼容测试，自动工作流由新集成用例覆盖。
- 少于 13 个完整 25 fps 输出帧时显示“需手动设置有效片段”，不回退全片，不反复请求视觉模型。
- 新生成快照携带规则来源，入出点向内对齐输出帧；非口播、口播、补镜、原声余量及片尾续放都遵守自动或人工硬边界。历史快照不按新规则重新解释。
- 时间轴回归实际发现旧口播片尾续放会越过出点：8.4 秒的出点曾被延至 9.16 秒。新增 `SchedulingFile.hardRange` 后，新生成的片尾续放也被限制在设定范围内，旧快照保持原行为。

## 验收结果

13 个针对性测试文件分轮通过：

1. `live-mixcut-automatic-boundary-policy.test.ts`：10 秒默认 1–9；双端口令 1.8–8.4；单端覆盖不叠加 1 秒；合并、分词、中文、普通台词、超长词序列、无效时间及过短素材。
2. `live-mixcut-automatic-boundary.test.ts`：真实 FFmpeg 媒体、SQLite 与可控 ASR；人工非口播仍识别口令、无音轨零识别、视觉复核零调用、缓存和只读投影、人工范围、冻结快照、口播片尾硬边界、取消后的迟到结果。
3. `live-mixcut-effective-boundary.test.ts`：现行规则与旧边界解析、动作打点、排时间兼容。
4. `live-mixcut-boundary-review.test.ts`：旧复核解析、局部抽帧与证据兼容。
5. `video-analysis-frames.test.ts`：画面抽帧、无视频失败及视觉请求不再要求有效片段。
6. `live-mixcut-boundary-frame-timing.test.ts`：首尾帧时间回归。
7. `live-mixcut-material-analysis-concurrency.test.ts`：并发上限、429 降速恢复、超时、缓存核验和 300 条处理（最终该文件 232 秒）。
8. `live-mixcut-material-speech.test.ts`：全部素材声音检查、缓存、失败重试与限流。
9. `live-mixcut-material-analysis.test.ts`：分析缓存、资料合并和生成前检查。
10. `live-mixcut-manual-range-override.test.ts`：持续动作不阻止人工裁剪，保存／再改／撤销及旧保护解除。
11. `live-mixcut-material-details.test.ts`：真实保存、资料一致、并发与只读校验。
12. `live-mixcut-generation-material-snapshot.test.ts`：冻结资料与完整生成流程。
13. `live-mixcut-scheduling.test.ts`：原排时间规则兼容。

类型检查、相关生产文件 ESLint、差异空白检查通过。独立生产构建通过；构建仍输出原有的两条 Next.js 文件追踪警告。

浏览器使用独立 standalone 与临时数据根：3 秒素材初始显示 1–2 秒，拖动到 0.6–2.4 秒时预览出点前最后保留帧 2.36 秒；键盘步进、选段播放、窄屏、保存／刷新／失败重试／撤销／跨窗口冲突均通过。已有人工 0.4–2.6 秒不被重新分析覆盖，仍可继续改为 0.8–2.2 秒。

证据目录：`outputs/verification/automatic-effective-range/ui/`，包含截图、`editor-layout.json` 与 `result.json`。构建目录和源码戳记录于 `.scratch/effective-range-editor/preview-build.json`。

所有服务响应均为测试替身；未对实际素材调用付费识别或修改真实数据库。运行中的桌面窗口仍是旧构建，完整退出后重新运行 `start-desktop.cmd`，启动器会按源码戳构建并加载新版。已有素材立即本地应用默认／缓存口令边界；缺少声音缓存的素材需显式“分析素材”补查口令。
