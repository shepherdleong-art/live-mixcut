Status: ready-for-agent
Execution: resolved
Blocked by: 02

# 带卖点的 10 张独立分图与证据保存

[实施规格](../spec.md) · [交互基线](../prototype.md)

给首轮视觉请求提供简短可见需求。保留基础观察，在卖点版本对应的记录里保存需求 ID、证据图号、原片时间、方向和疑点。使用现有代理核验、媒体资源池、超时及停止机制；不把每条素材变成十次调用。

优先检查 `lib/media-core/adapters/{video-analysis,video-analysis-prompt}.ts、lib/live-mixcut/formula/{material-notes,material-analysis,analysis-input,analysis-clock}.ts`。文件位置用于导航，实施前核对当前分支。

## 验收

- [x] 方案 C 使用已核验的可见要求，把 10 张独立图与时间信息合为一次首轮请求。输出基础观察和逐项支持依据、疑点；画面未证明时不因卖点已给出而认定命中。
- [x] 人群、场景、策划、脚本文案和勾选变化不导致全批重抽帧。已确认的方向、图号、有效范围与候选关联可被 04 和 08 复用。

- [x] 普通、短片、长片、旋转和可变帧率样本均按真实视频流首尾定位；足够时 10 张独立图，过短时不重复补帧。代理时间映射回原片。
- [x] 主体、动作和结果与证据可追溯。未知卖点 ID、越界图号、反向动作不能标为证实。M1293 拉合不能支持拉开，M1331 轻抚不能替代叩击。
- [x] 勾选或展示名变化复用基础观察。更换配置、卖点依据或模型时不误用旧的定向结论。重复内容不重复分析，人工修正不被后台覆盖。
- [x] 旧通用观察可用；无详情页按原路径分析。语音、人工有效片段、首尾边界、原声、现场口令与单条重试回归通过。

回归重点为 scripts/live-mixcut-material-analysis.test.ts、scripts/live-mixcut-material-analysis-concurrency.test.ts。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

### 2026-12-18 · 实施与验证证据（implementer）

- **分支/提交**：`summary-c/t03`，领取仅改本文件 `841c9c6`（基于 `de75a55`，已含工单 02）。实现提交与最终合入 `integration/selling-point-summary-c` tip `3aa5e4a` 的记录见 `git log` 及 [t03.md](../../../docs/verification/selling-point-summary-c/t03.md)。
- **实施说明与全部日志**：`docs/verification/selling-point-summary-c/t03.md`、`docs/verification/selling-point-summary-c/after-t03/`（未覆盖工单 02 的 `implementation.md`/`baseline.md`/`after/`）。
- **新增实现**：
  - `lib/live-mixcut/formula/material-selling-point-evidence.ts`：版本化定向上下文/证据/请求与确定性 fail-closed 归一化（`buildSellingPointVisionContext`、`sellingPointVisionRequest`、`normalizeSellingPointVisionEvidence`、`readMaterialSellingPointEvidenceSet`、`hasSellingPointEvidenceForRequest/Context`、`sellingPointRequirementConfirmed`）；绑定键含卖点库 ID/版本、摘要版本、需求指纹、模型/运行方式/容量/配置，不含人群/场景/策划/脚本/勾选/展示名。
  - `lib/media-core/adapters/material-vision-grid.ts`：`sampleUniformMaterialFrames`（真实首末帧、≤10 张不同帧、不足不补齐）、`prepareMaterialIndependentFrames`（真实视频流 packet PTS + 旋转 + 现有解码/容错/硬解回退）、`enforceMaterialSampleCapacity`。
  - `lib/media-core/adapters/video-analysis.ts` + `video-analysis-prompt.ts`：`sellingPointVision` 定向分支一次请求发 ≤10 张独立分图（非宫格）及每张时间/要求 ID/文字，同时解析基础观察与逐项 `sellingPointEvidence`；旧通用/宫格/50 帧路径不变。
  - `lib/live-mixcut/formula/material-analysis.ts`：`analysisJson.sellingPointEvidence` 版本化持久化（仅追加/替换绑定条目，不动基础观察/人工资料，无表结构迁移）；新增只读 `readFormulaMaterialSellingPointEvidence(db, projectId, {contentFingerprint | batchId+bindingId, libraryId/libraryRevision/summaryFingerprint/requirementsFingerprint, providerId/model/configFingerprint, requirementId})` 供 04/08。
  - `lib/live-mixcut/viral/selling-points.ts`：`readSellingPointVisionReadiness` 区分 `targeted / generic / waiting`；`lib/live-mixcut/formula/material-notes.ts`：就绪即定向、等待态不抢跑不占额度、按绑定键精确复用/失效、结果映射回原片后保存证据并保护人工修正/人工有效片段；未实现 04 对照状态机或 05 调度。
- **真实运行结果**：
  - `npm run typecheck` 退出 0。
  - `npx eslint <8 个改动 TS 文件>` 退出 0（仅基线既有 `video-analysis.ts:613` 告警）；`npm run lint` 全仓 76 problems（32 errors/44 warnings）与工单 02 基线一致，无新增。
  - `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-selling-point-vision.test.ts` → **PASS 1/1（12s）**，新增 21 组断言覆盖：10 张独立分图/时间标签/一次调用基础观察+方向动作+证据；普通/短片(5 帧不重复)/长片/VFR/旋转真实媒体；容量超限拒绝不调模型；未知 ID/越界/重复/非法图号/遮挡疑点/拉合≠拉开/轻抚≠叩击 fail closed；代理时钟 `originalObservation` 映射原片；卖点库版本/模型/容量配置绑定与失效；勾选/展示名变化复用；跨批复用；人工说明+人工有效片段保护；旧通用观察/无详情页兼容；卖点未就绪 waiting 不调模型不建运行；单条幂等入口。
  - 既有回归：`live-mixcut-material-analysis`、`-material-analysis-concurrency`、`-material-analysis-ready`、`-material-vision-grid`、`-video-formats`、`-preview-proxy` **6/6 PASS**；`viral-comparisons`、`viral-selling-points`、`material-details`、`material-readback`、`material-auto-classify`、`material-speech` + 新测 **7/7 PASS**；`luna-material-orchestration`、`effective-boundary`、`original-speech-reference`、`boundary-review` **4/4 PASS**。未删除或弱化既有断言，未调用真实付费模型/生产库。
- **合并后复测**：已合并 `integration/selling-point-summary-c` tip `3aa5e4a`（仅基线文档/截图，无冲突）→ 合并提交 `9470bf3`；`npm run typecheck` 退出 0，聚焦 + material-analysis/concurrency/ready/vision-grid/preview-proxy **6/6 PASS**（`after-t03/after-merge-tests.txt`、`after-merge-typecheck.txt`）。
- **未覆盖/已知项**：真实模型语义质量需 12/合规实拍在线验收；确定性方向词对为保守规则子集；未运行 `npm run build`/Playwright/桌面（本单无 UI/路由改动）。
