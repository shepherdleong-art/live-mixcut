# 审查问题修复

2026-10-30 起针对正式审查发现的问题在 `integration/live-mixcut-extraction` 修复；
2026-11-01 在 `review-fixes/integration-safety` 分支重新复验，证据全部按当前提交重跑。

## 本次修复

- 外部配音已加入生产设置界面：支持选择脚本、试听音频、选择 SRT、核对后导入或移除，并自动切换到“统一配音”。
- AI 返回的原声映射如果与脚本文案顺序冲突，不再播放倒序原声；成片校验同时检查声音顺序。
- 补镜不足时直接拒绝排片，公式渲染不再用 `tpad` 定格最后一帧补齐声音。
- 删除任务时同时停止批次、取消队列并写入停止期望；调度器不会领取已删除项目的任务。
- 归档最后一个批次后，未选中批次时仍可按空白批次新建。
- 侧栏只在“已完成”或“部分完成”时显示“已生成”；待生成、制作中和失败不再显示虚假的已生成。
- 新增 Next Proxy：所有浏览器的 POST/PUT/PATCH/DELETE API 请求必须同源；无 Origin 的本机工具调用继续可用。
- 音频通道探测和场景探测使用统一媒体进程登记；中止后等待子进程关闭并回收。

## 验证结果

- `npm run typecheck`：通过。
- `npm run lint`：0 error，4 warning；warning 为既有检查项和已提交调试脚本，没有新增错误。
- `npm run build`：通过，Build ID `7uWz92wmMo6yaXyvODXI4`。
- `npm run build:desktop`：通过。
- `node scripts/live-mixcut-port/run-tests.mjs --all`：56/56 通过。
- `live-mixcut-batches.playwright.test.mjs`：批次复制、空白创建、归档恢复、归档最后批次后新建空白批次通过。
- `independent-external-narration-v2.test.mjs`：三种 WAV/SRT 界面导入、原声保留、字幕、审片编辑、真实导出、重启回读通过；零 TTS/ASR/对齐调用。

机器报告：

- 全量回归：[regression-56.txt](review-fixes/regression-56.txt)
- 类型检查：[typecheck.txt](review-fixes/typecheck.txt)
- ESLint：[lint.txt](review-fixes/lint.txt)
- 主应用构建：[build.txt](review-fixes/build.txt)
- 桌面编译：[desktop-build.txt](review-fixes/desktop-build.txt)
- 批次界面：[browser-batches.txt](review-fixes/browser-batches.txt)
- 外部配音界面：[browser-external-narration.txt](review-fixes/browser-external-narration.txt)

## 本条分支修正的两处验收

这两处都是 `f0ca5f3`（统一素材分析）合入后留下的既有问题，与本分支五组修复无关；
在本分支已重新构建干净的 `f0ca5f3` 基线逐一复现确认，然后修正验收口。

1. `independent-external-narration-v2.test.mjs` 的“零 TTS/ASR/对齐调用”断言原本统计全局调用；
   素材分析自 `f0ca5f3` 起会对口播镜头做原声识别，`prepareMixed` 阶段因此产生真实 ASR 调用。
   改为按区间排除素材分析产生的调用后，外部配音路径自身仍需为零，其余调用照旧全部校验。

2. `live-mixcut-production-fixture.mjs` 把素材分析运行状态写死为 `completed`。
   `failAsr` 打开时原声识别失败，分析运行按真实行为以 `failed` 结束
   （`material-notes.ts` 按 errors 是否为空判定），验收改为跟随该控制开关断言，
   并额外断言 `progress.speech.failed > 0`。

## 已知未通过项（不属于本分支改动）

- `independent-batch-status.playwright.test.mjs`：用例故意让 ASR 失败，期望得到
  “一条完成、一条失败”的部分完成状态。但 `f0ca5f3` 新增了“原声＋配音模式必须有
  有效原声区间”的生成前门槛（`lib/live-mixcut/formula/generation.ts`），ASR 失败后
  整批在生成前即被 409 拦住，因此这条用例无法进入它要验证的状态。
  该门槛本身是有意设计的行为，改造它属于产品规则变更，不在本次审查修复范围内。
  本分支未修改该用例，也未放宽它的断言，作为既有问题单列。

## 边界

本轮使用合成测试媒体和可控外部 AI 响应，没有调用真实收费模型，也没有执行真实产品素材的
最终视听审片。主要验证是当前构建的生产服务、浏览器界面和真实本地媒体链路；本轮未执行
Electron 原生 GUI 操作。
