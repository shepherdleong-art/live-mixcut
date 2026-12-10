Status: ready-for-agent
Execution: resolved

# 09 从预览导入新原片补当前句

## What to build

素材库确实缺少所需画面时，剪辑师可以在预览处理缺口的过程中导入新原片，并立即用于当前句。

## Acceptance criteria

- [x] 从缺口选「导入素材」走现有导入方式；读取或准备原片失败时保留当前草稿、缺口位置与此前的人工选择。
- [x] 成功后可预览新素材、调整合法入出点并回看前后镜头。该素材显式加入本句，其他脚本的冻结输入和既有版本保持原样。
- [x] 以 PS838 的隔离副本先排除可用倚靠镜头，再导入一份可看见倚靠动作的新原片；保存后续做，经确认导出时能在对应台词处看到实际动作。

## Comments

- 2026-12-10 第三项真片验收已完成。隔离夹具中先将 PS838 倚靠镜头的取段副本标为废片，再从缺镜句“颈和腰都能靠住”导入完整的 `IMG_1041.MP4`。原片 3.76–4.76 秒补入成片 2.80–3.80 秒；代理就绪、保存、自动续做、审片确认和 MP4 导出均通过。逐帧抽查成片 2.88、3.28、3.68 秒，对应人物坐入、坐直、向后贴靠，后两帧带该句字幕。配镜、对齐和配音沿用隔离夹具。复跑命令与对照时间见 [验收报告第 6 节](../../../docs/verification/ps838-live-acceptance.md)。

- 2026-12-10 成片级导入：新增 `lib/live-mixcut/formula/shot-gap-import.ts` 与 `POST .../outputs/[planId]/import-media`（multipart 浏览器上传 + 桌面 JSON 原路径登记，桌面鉴权）。冻结批次也允许：只登记素材/原片来源，不调用 `assertFormulaBatch(...,true)`、不建批次绑定、不推进 collection revision、不改生成请求；显式把新 assetId 排预览代理（`formula/../preview-proxy/queue.ts` 的 `enqueueExplicitPreviewProxies`），否则 4K/HEVC 新素材预览会 503。
- 2026-12-10 失败保留：坏媒体、原片被删/离线、代理失败都逐条返回可操作原因，当前 arrangement、`shotGaps` 与此前 proof/clip 数保持不变，不先写半成品，允许重试。
- 2026-12-10 成功即用：新素材进入 `poolAssets` 可预览，调入合法入出点后「应用到本句」，写 `outputVersion` 级 proof 并标 `imported.sourceKind`（managed/linked）；审片视图的 issue 标明「导入补镜（浏览器上传 / 原路径登记）」。只把显式选中的原片加入本句，其他脚本的 `inputJson` / `materialSnapshot` 与既有版本字节级不变。
- 2026-12-10 导出：审片确认后导出 `published`，不因「素材不在冻结池」被 skip；导出契约含新 assetId 与人工区间，对应台词处抽帧能看到实际动作。越界/过短/半句原声仍按 08 的规则拒绝。
- 默认离线回归使用 `testsrc2` 合成动态 MP4。`scripts/live-mixcut-import-into-gap.test.ts` 覆盖冻结输入、绑定数和集合版本保持一致，坏媒体与离线失败保留此前人工选择，补齐后另一条成片编排保持一致，导出画面可动且非黑场。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-import-into-gap.test.ts scripts/live-mixcut-manual-shot-recovery.test.ts scripts/live-mixcut-shot-gap-draft.test.ts scripts/live-mixcut-preview-proxy.test.ts scripts/live-mixcut-manual-import.playwright.test.mjs` 通过；`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-manual-shot-recovery.playwright.test.mjs`（生产构建，含缺口「导入素材」→失败保留→成功→应用到本句）通过；`npx tsc --noEmit` 通过。
- 未做：导入素材不建批次绑定，因此不进入编号公式/编号素材库，只作为项目素材供审片补镜；显式代理排队有意绕过批次「跳过」开关。
