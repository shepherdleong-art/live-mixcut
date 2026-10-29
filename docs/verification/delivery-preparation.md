# 独立交付清理候选

本报告记录独立准备工作，不代表第 10 票已认领或通过。第 09/10 票与任务索引均未修改；第 09 票的 Mac Finder 原生验收仍由主任务完成。

候选代码提交：`dd05eaeb00332c4c1ebd9d44a1143a76d2e074bc`，分支 `prep/delivery-cleanup`，基于 integration `6ddcd9371ffdf867728b153d4203ec0019bd320c`。工作树为 `mixcut-delivery-prep`。构建 ID 为 `elWgUPJL05Df1e21xW3Bo`；机器为 Mac arm64、Node `v22.22.2`、npm `10.9.7`。

## 清理范围

- `usage-ledger.ts` 删除无调用方的旧生图、生视频任务重放和历史回填尾部，共 587 行。保留通用记录、开始调用、标记可计费、结算、旧进程恢复接口；LLM/TTS、价格冻结与快照验证未改动。保留已发布的用量 schema 迁移，空的 `usage_backfill_state` 表不会读取旧业务库或启动任何服务。
- npm 离线移除四个未使用的直接依赖：`archiver`、`@types/archiver`、`jszip`、`js-yaml`，由 npm 同步安装树和锁文件。保留包的版本变化为 0。ExcelJS 的 archiver `5.3.2`、jszip `3.10.1` 以及 ESLint 的 js-yaml `4.2.0` 均保留。
- 新增 `scripts/usage-ledger.test.ts`，以真实临时 SQLite schema 和公开记账返回值验证生命周期幂等、旧进程中断调用不计费、无效冻结快照不计费。未创建旧任务表或私有业务行。清理前逐项通过，清理后通过；这是行为保留基线，未将既有正确行为称作修复。

## 迁移故障与修复

严格 standalone 迁移检查发现真实故障：`fs.cpSync` 默认将 npm 的 10 个相对 `.bin` 链接改成指向构建工作树的绝对链接。修复前完整负载盘点也确认 10 个链接全部外指；原安装中的对应链接均为内部相对链接。

资源同步现使用 `verbatimSymlinks: true` 保留相对语义。构建发布终点另外遍历完整负载，拒绝绝对、越界或悬空链接；没有删除依赖、放宽迁移断言或添加外部资源来绕过问题。重新构建后 10 个链接全部在负载内部，外部链接为 0。

严格迁移检查只复制新构建的 `.next/standalone` 到 `/private/tmp`，清除继承的模型、代理、媒体二进制和包装路径覆盖。执行脚本来自新项目测试驱动；实际服务、FFmpeg、FFprobe、Sharp、Chrome、字体和包装模块全部从迁移负载加载，不增加源码或安装目录作为同级回退。完整公开生产/导出/重启验证已通过，来源候选仍为上述 `dd05eae`，构建 ID 一致。迁移负载有 7623 个文件、10 个内部链接、0 个外部链接、0 个配置凭证文件。真实验证包括：当前 V2 制作、公开页面的审片修改和正式导出、三次带包装的 MP4/封面配对、CSV 精确内容、跨批次 v2/v3 与旧版归档、失败后保留旧发布再重试、重启后浏览器播放前进与对应封面下载、音频频率和字幕时间窗检查。两次服务均正常退出码 0；浏览器与外部响应夹具错误均为 0。

[严格迁移审计](delivery-preparation/portable-audit.json)、[完整公开流程报告](delivery-preparation/portable-report.json)、[执行日志](delivery-preparation/portable-run.txt)、[服务日志](delivery-preparation/portable-server.txt)、[导出清单](delivery-preparation/portable-manifest.csv)与[重启后的播放器截图](delivery-preparation/portable-reopened-v3.png)均已保存。实际视频、封面和完整隔离数据仍保留在 `/private/tmp/live-mixcut-portable-eXjjwk/`；可审片的 v1/v2/v3 MP4 位于其 `evidence/`。修复前实际迁移失败审计见 [portable-before-fix.json](delivery-preparation/portable-before-fix.json)。

此次实际执行的参数化[迁移驱动快照](delivery-preparation/portable-preflight.mjs)已保存，以便正式交付使用最终构建重新验证：

```sh
LIVE_MIXCUT_PREFLIGHT_BUILD_ROOT='/Users/liangpeijian/.codex/worktrees/mixcut-delivery-prep/实拍混剪-AI-movie-cutting' \
LIVE_MIXCUT_PREFLIGHT_DRIVER_ROOT='/Users/liangpeijian/.codex/worktrees/mixcut-09-export/实拍混剪-AI-movie-cutting' \
LIVE_MIXCUT_PREFLIGHT_LABEL='candidate-cleanup-elWgUPJL05Df1e21xW3Bo' \
node docs/verification/delivery-preparation/portable-preflight.mjs
```

这里的浏览器验证没有执行 Mac Finder 原生操作；报告的 `nativeFinder` 明确保留为待主任务验收。

## 已完成检查

| 检查 | 结果 | 精确日志 |
| --- | --- | --- |
| 清理前公开记账契约 | 通过 | [usage-preprune.txt](delivery-preparation/usage-preprune.txt) |
| 清理后记账、LLM SSE/流与 TTS 适配器 | 5/5 通过 | [usage-and-adapters.txt](delivery-preparation/usage-and-adapters.txt) |
| 实拍模块回归 | 52/52 通过，无豁免 | [live-mixcut-52.txt](delivery-preparation/live-mixcut-52.txt) |
| 类型检查 | 通过 | [typecheck.txt](delivery-preparation/typecheck.txt) |
| lint | 0 错误，3 个已有 unused 警告 | [lint.txt](delivery-preparation/lint.txt) |
| 主应用构建，含最终可迁移链接检查 | 通过 | [build.txt](delivery-preparation/build.txt) |
| 桌面负载构建 | 通过，未启动原生应用 | [desktop-build.txt](delivery-preparation/desktop-build.txt) |
| 严格 standalone 迁移与真实制作、包装导出、归档、重启 | 通过，0 外链、0 凭证、0 浏览器/夹具错误 | [portable-run.txt](delivery-preparation/portable-run.txt) |

52 项运行器只匹配 `live-mixcut-*.test.ts`，不包含本次记账和适配器测试，所以后者单独运行。此次依赖图改变可能影响表格导入和媒体链，因此运行完整 52 项；随后仅资源同步发生变化，使用严格迁移和真实出片验证对应风险。

[机器记录](delivery-preparation/candidate.json)含构建戳、候选文件 SHA256 和锁文件对比；[依赖树](delivery-preparation/dependency-tree.json)记录必要的传递依赖。[修复前](delivery-preparation/links-before.json)与[修复后](delivery-preparation/links-after.json)保存完整链接盘点。

## 后续交付边界

候选构建保留于 `/Users/liangpeijian/.codex/worktrees/mixcut-delivery-prep/实拍混剪-AI-movie-cutting/.next/standalone`，供后续正式第 10 票从干净跟踪源码核验。原 Creative Studio、旧数据库、旧安装、密钥与用户素材均未修改或使用。

本次没有启动 Mac 原生桌面，没有执行真实收费模型调用，没有新增供应商、模板、剪辑能力或 Windows 验证。正式第 10 票仍需等待第 09 票闭合，并完成其自身的最终独立性、原生操作和交付记录；真实产品素材及模型效果由用户最终验收。
