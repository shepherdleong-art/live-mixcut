# Luna 素材边界两轴审查整改

日期：2026-11-17\
分支：`spec/luna-review-fixes`\
基线：`fa3f54a`（Luna integration tip，待最终合并）\
工作树：`I:\实拍混剪工作台-PUIKIN\.cache\worktrees\luna-review-fixes`

## 修复范围

| 发现 | 修复与行为回归 |
| --- | --- |
| 提供方响应身份 | OpenAI-compatible 非流式／流式、Anthropic 非流式／流式、Responses 流式、Gemini native 都报告协议返回的真实模型；大小写和分隔符规范化及显式声明别名可接受，缺身份或不同模型仍 fail closed。 |
| 口播来源失真 | `speechTypeSource` 新增并持久化 `planned_line`、`audio`、`vision_audio`；旧 `legacy_code` 与 `planned_line` 读取兼容，`audio` 与 `vision_audio` 不再互相冒充。 |
| ASR 冻结身份 | 快照捕获冻结事实引用的精确 ASR 行；生成按 `asr.reference.cacheKey/method` 解析，缺失时不接受同内容另一条转写。两条同内容不同转写已有回归。 |
| 阶段缓存身份 | 内容 key 移除素材路径、大小和 mtime，也不再依赖抽帧后的 JPEG 哈希；改用内容指纹、视频流时间、真实采样 PTS、方法、提供方和 ASR 证据。源片替换仍由准备与提交前后的 stat 校验拦截。 |
| 视频流终点 | 新增不抽帧的第一视频流探测；人工、口播、双端口令和非口播路径都使用视频流结束，不受更长音轨／容器时长影响。4 秒画面＋7 秒音轨覆盖。 |
| 绑定级范围隔离 | 生成缺省和排时间不再从 `byAsset` 借另一绑定的有效片段；缺口与素材文件都按 `bindingId` 读取。 |
| 最终决策复用 | complete 与 needs-manual 复用前比较 prompt、sampling、parser、ASR 方法和提供方／模型身份；任一升级都会重算而不是沿用旧结果。 |
| 缓存命中顺序 | 阶段 identity 在抽帧前可确定，命中直接返回；回归用不可解码的替换路径证明缓存命中不会执行 ffmpeg。 |
| 口播视觉冲突 | 口播路线会带入已有 Luna 粗定位作为提示证据，冲突警告可见，但 ASR 硬端点不变。 |
| 比较逻辑漂移 | 新增统一 `boundaryBindingInputMismatches()`，供运行复用、资料回读和缺口检查共用。 |

## 命令与结果

定向矩阵：

```powershell
node scripts/live-mixcut-port/run-tests.mjs `
  scripts/live-mixcut-luna-boundary-provider-meta.test.ts `
  scripts/live-mixcut-luna-boundary-service.test.ts `
  scripts/live-mixcut-luna-boundary-media.test.ts `
  scripts/live-mixcut-luna-boundary-video-end-routes.test.ts `
  scripts/live-mixcut-effective-boundary-decision.test.ts `
  scripts/live-mixcut-boundary-facts-contract.test.ts `
  scripts/live-mixcut-generation-boundary-snapshot-v2.test.ts `
  scripts/live-mixcut-luna-material-orchestration.test.ts `
  scripts/live-mixcut-luna-workflow-regression.test.ts `
  scripts/live-mixcut-material-analysis.test.ts `
  scripts/live-mixcut-material-readback.test.ts `
  scripts/live-mixcut-migration-compatibility.test.ts `
  scripts/live-mixcut-generation.test.ts `
  scripts/live-mixcut-scheduling-hard-range.test.ts `
  scripts/live-mixcut-generation-material-snapshot.test.ts `
  scripts/live-mixcut-automatic-boundary.test.ts
```

结果：`16/16 通过`。

```powershell
npm run typecheck
```

结果：exit 0。

```powershell
npm test
```

结果：`123/127 通过`。四项隔离复跑仍失败，均与本次 Luna 语义无关：

- `live-mixcut-data-root-guard.test.ts`：Windows 创建符号链接 `EPERM`，没有 symlink 权限。
- `live-mixcut-media-lifecycle.test.ts`：测试桩断言“audio probe child was not registered”，隔离复跑相同。
- `live-mixcut-narration-stage.test.ts`：缺少 `packaging/runtime/chrome-headless-shell/chrome-headless-shell.exe`。
- `packaging-render.test.ts`：同一包装运行时缺失。

```powershell
npm run build
```

结果：exit 0。Next.js 编译、TypeScript、18 个静态页面生成和 standalone 资源同步完成；保留仓库既有的 2 条 Turbopack NFT 追踪警告。为在独立工作树执行，`node_modules`、`packaging/node_modules` 和 `packaging/runtime` 使用指向主工作区已准备资源的 junction；它们都被 `.gitignore` 忽略，不进入提交。

## 未改写的事实

- Tickets 08／09 仍保持未解决；08 的真实 provider 执行和人工标签、09 的促销正例人工标签仍是缺口。
- 真实 Luna 模型切点准确率没有由本轮单元／集成测试重新证明。
- 既有 pipeline 中的人工优先、精确／渲染范围、13 帧、25 fps 向内对齐、取消／迟到保护和历史快照语义未改。
