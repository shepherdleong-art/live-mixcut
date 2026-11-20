Status: ready-for-agent
Execution: resolved
Blocked by: 04

# 05 · 统一素材回读、来源说明与预览编辑

关联：[spec D07](../spec.md#implementation-decisions)。要先完成 [04](04-analysis-orchestration-and-cache.md)。

## 要解决的问题

即使分析保存了新结果，当前资料回读仍会按旧口令／原片首尾一秒重算。剪辑师必须在列表、详情、预览和保存回读看到同一个生效范围，并可继续人工覆盖。

## 工作范围

- 修改当前资料投影与缺口判断，使新方法读取已保存的最终结果，停止旧规则无条件覆盖；只读操作不写库，不再次内缩，不调用模型。
- 展示范围来源：人工、ASR 台词、现场口令、画面复核后内缩。混合端点分别说明来源；区分无音轨、无人声、没有明确口令、未配置及失败。
- 展示待补证据／需手动设置／失败等明确状态；详情展开可查看复核前范围与内缩结果，但无需让普通用户阅读内部请求或版本键。
- 保留拖动、播放头、选段播放、秒数微调、原片与预览代理既有行为；保存成功回读同值，失败保留草稿。
- 人工范围覆盖自动观察，切到动作或原声只提示，不阻止合法保存；继续内容身份、乐观并发、批次状态、媒体边界及 13 完整帧校验。
- 旧版本分析可浏览并明确待补新边界。新生成的范围缺口检查承认合法人工范围；旧自动结果不能假报完成新流程。切换声音方式不更改口播身份和裁切方式。
- 用途文件夹与有效片段分开展示；人工用途、人工说明和其他字段不被边界更新覆盖。

## 验收条件

- [x] S01 1.00–6.80、S02 1.00–6.55 与口播 ASR 时间在列表／详情／保存回读一致，连续刷新无变化（T11）。
- [x] 只有声音失败的非口播可显示合法视觉范围及“声音未确认”，不会伪称声音已检查。
- [x] 人工改为合法范围后重分析仍采用人工值；切到台词／动作给提醒但可保存；并发版本冲突保留草稿。
- [x] 出点排他预览正确，选段播放和秒数修改使用同一坐标，保存后重新打开不跳回旧范围（T13）。
- [x] 无合法结果、过短及旧版本缺口可辨识，没有被隐藏的全片兜底；人工合法设置可解除有效片段缺口（T14）。
- [x] 人工用途、文件夹计数和内容资料不因更新边界发生意外变化。
- [x] 打开、刷新与展开详情均零模型调用且无数据库副作用。

## 验证与导航

主验证仍通过“分析 → 资料回读／人工保存”，使用现有材料详情测试 fixture。UI 只补来源显示、拖动／选段预览、保存重开和失败保留草稿的必要烟测。

参考：[素材分析回读](../../../lib/live-mixcut/formula/material-analysis.ts)、[资料投影](../../../lib/live-mixcut/formula/material-notes.ts)、[素材视图](../../../lib/live-mixcut/formula/material-view.ts)、[资料保存](../../../lib/live-mixcut/formula/material-details.ts)、[范围编辑器](../../../components/live-mixcut/formula/MaterialRangeEditor.tsx)、[详情测试](../../../scripts/live-mixcut-material-details.test.ts)、[人工覆盖测试](../../../scripts/live-mixcut-manual-range-override.test.ts)、[详情浏览器验收](../../../scripts/live-mixcut-material-details.playwright.test.mjs)。

## 交付与完成规则

交付一致回读、简明来源与可编辑预览。所有截图／浏览器证据来自隔离数据，不在真实素材上保存测试范围；缺少实际 UI 验证时如实保留未完成项。

## Comments

2026-11-16：用户认可整条业务流程作为主验收入口；保留已有人工编辑能力是接入条件。

2026-11-16：已领取并实现；实现提交 `b3d20aa`。核心改动：

- 资料回读停止合成旧首尾一秒建议，直接消费已保存的版本化边界；列表、详情和编辑器共用 `renderRangeUs`，精确 `finalRangeUs` 与复核前范围另行展示。
- 新 Luna 事实、人工范围、旧视觉、旧口令和未知版本分别解释；旧自动结果只可浏览，不再满足新流程缺口。合法人工范围可解除旧版本缺口。
- 人工决策值原样保存，预览／排时间使用向内对齐的完整 25 fps 范围；旧内容指纹和多段人工范围不再被 min/max 拼成伪连续范围。
- 列表与详情显示状态、来源版本、每端来源／状态、复核前／精确／完整帧范围、待补原因和声音不确定性；非口播已检查声音但无完整口令时不再误报“识别出口播台词”。
- 编辑器继续保留拖动、逐帧、播放头、选段播放、秒数输入和出点排他预览；首次值使用 render 范围或当前人工精确值，预览代理时长不一致只警告。
- 回读、打开、刷新和展开详情不调用模型、不写库；人工说明、用途、平台、类型和自动事实分别保留。

验证命令与结果（Windows 沙箱 `spawn EPERM` 时在沙箱外执行）：

- 票 05 聚焦矩阵：
  `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-readback.test.ts scripts/live-mixcut-material-view.test.ts scripts/live-mixcut-material-details.test.ts scripts/live-mixcut-manual-range-override.test.ts scripts/live-mixcut-boundary-facts-contract.test.ts`
  → `5/5 通过`。
- 合并 ticket 06 后联合矩阵 20 项（资料回读、Luna 编排、冻结快照、排时间硬边界、整链与旧兼容）：
  `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-readback.test.ts scripts/live-mixcut-material-view.test.ts scripts/live-mixcut-material-details.test.ts scripts/live-mixcut-manual-range-override.test.ts scripts/live-mixcut-boundary-facts-contract.test.ts scripts/live-mixcut-luna-material-orchestration.test.ts scripts/live-mixcut-automatic-boundary.test.ts scripts/live-mixcut-effective-boundary.test.ts scripts/live-mixcut-material-analysis.test.ts scripts/live-mixcut-generation-material-snapshot.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-material-flow-acceptance.test.ts scripts/live-mixcut-settings.test.ts scripts/live-mixcut-generation-boundary-snapshot-v2.test.ts scripts/live-mixcut-scheduling-hard-range.test.ts scripts/live-mixcut-scheduling.test.ts scripts/live-mixcut-effective-boundary-decision.test.ts scripts/live-mixcut-boundary-frame-timing.test.ts scripts/live-mixcut-boundary-review.test.ts scripts/live-mixcut-automatic-boundary-policy.test.ts`
  → `20/20 通过`。
- `npx tsc --noEmit` → exit 0。
- 定向 `npx eslint ...`（资料投影、两个详情组件、Luna 边界、冻结与相关测试）→ exit 0。
- `npm run build` → exit 0；仅保留既有 Turbopack NFT 动态追踪警告。
- `node scripts/live-mixcut-material-details.playwright.test.mjs` → 通过。生产构建、临时数据根和隔离 SQLite 中验证：无边界不合成范围、拖动／逐帧／选段播放、非法输入保留、保存刷新一致、失败重试、撤销、跨窗口冲突，以及 Luna 事实回读 `精确 1–1.94 → 完整帧 1–1.92`、每端来源、声音检查失败和零新分析请求。证据：`outputs/verification/09-material-details/07-luna-readback.png`、`result.json`。

合并与集成：

- 当前 integration tip 为 `c9c50cd`（ticket 06）；已执行 `git merge spec/luna-material-boundaries --no-edit`，合并提交 `4471466`。
- 合并后仅发现一处闸门顺序冲突：`/2` 生成先被旧通用缺口消息拦截，未进入 ticket 06 已有的版本化边界 preflight。提交 `38f5ff5` 仅调整该顺序，不改快照或排时间逻辑；联合矩阵复跑通过。

剩余风险：

- 测试证明版本、来源、回读和取段一致性，不证明真实 Luna 切点准确率；真实素材效果仍由 ticket 08 验收。
- Playwright 的 Luna 事实通过隔离数据库夹具写入，模型调用路径由 ticket 04 的服务/编排测试覆盖。
