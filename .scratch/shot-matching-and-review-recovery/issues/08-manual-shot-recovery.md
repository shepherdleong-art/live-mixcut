Status: ready-for-agent
Execution: resolved

# 08 从素材库手动补镜并自动续做

## What to build

剪辑师在缺镜句或匹配失败句直接从素材库选片，调整原片入出点并保存；该条补齐后沿用原任务继续制作。

## Acceptance criteria

- [x] 从占位进入素材库，可预览、拖入推荐之外的可用原片、调入出点并「应用到本句」。原片身份、有效片段与原声保护通过后，可从前一镜连播核对。
- [x] 同一条有两个缺口时，每次保存一处。退出、刷新及服务重启后保留人工取段和剩余缺口；该操作不重排本条其他已确认镜头。
- [x] 保存最后一个缺口后自动续做一次；重复点击、重试或迟到的匹配结果不会重复产生成片或覆盖人工决定。
- [x] 经审片确认后导出 MP4，核对人工所选画面和音画区间。未补齐时同批其他片可照常完成。

## Comments

- 2026-12-10 补镜 API：`POST .../outputs/[planId]/clips` 增 `{type:'apply_shot_gap', gapId, assetId, requestKey, expectedOutputVersionId, expectedEditRevision, formulaMedia:{contentFingerprint, inUs, outUs, protected, sound, segments, confirmed, ...}}`，返回 `{changed, replayed, editRevision, gapCount, nextGapId}`。服务端核验原片身份/内容指纹、人工有效片段与自动边界、最短时长（≥0.5 秒 / 13 输出帧）、原声保护（`sound:'source'` 须整句台词完整，否则整体拒绝不写半成品）；短于缺口报「还差 X 秒」，长于缺口按缺口时长收住。落地：`formula/manual-clip-edit.ts`、`formula/manual-shot-recovery.ts`、`output-arrangement.ts`。
- 2026-12-10 面板与连播：新增 `components/live-mixcut/review/BatchShotGapFillDock.tsx`（素材库选择/推荐外原片、`TrimEditor` 调入出点、应用到本句、从上一镜连播），缺口块「补镜」入口在时间线上；保存后自动聚焦下一处缺口，`formulaSourceId` 与 proof 保证导出不重排。时间线缺口块支持从这里拖入素材补当前句。
- 2026-12-10 幂等与重来：requestKey 从「只含 gapId」改为「缺口 id + 素材 + 区间 + 声音方式」（`lib/live-mixcut/formula/shot-gap-keys.ts`），同一缺口可以用不同素材/区间重新应用；同一请求重复提交仍是 `replayed:true`，只落一次 proof、`editRevision` 只涨一次、不重复出片。撤销后再次应用成功。
- 2026-12-10 自动续做：最后一处清零时移除 `shotGaps` 与 `formula_shot_gap_pending`，只排一次执行检查（`queueFormulaOutputCheck`，inputKey 去重），检查通过后自动排封面；不重跑选片/排时间/配音。
- 2026-12-10 重试保留人工：新增 `lib/live-mixcut/formula/manual-gap-line-takes.ts`，按条重试匹配时把已有 `apply_shot_gap` 证据换成排时间输入里的主镜头与取段（人工优先，ADR-0007），重试不会清空或改写人工取段；`schedule.ts` 允许人工素材不在冻结输入时按当前来源核验。
- 证据：`scripts/live-mixcut-manual-shot-recovery.test.ts`（两缺口 → 补第一处 → 关库重开读回 → 补第二处 → 执行检查恰好一次、成片版本数不变、重复请求 `replayed` 且不重复；越界/过短/半句原声拒绝；中间镜头取段不动；推荐外原片可应用；A→撤销→B 成功；按条重试匹配后人工 assetId 与入出点仍在、只 +1 版本且重复重试 `queued=false`；审片确认后真实导出并抽帧为人工选中的画面）。
- 证据命令：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-manual-shot-recovery.test.ts scripts/live-mixcut-manual-media.test.ts scripts/live-mixcut-manual-range-override.test.ts scripts/live-mixcut-output-edit.test.ts scripts/live-mixcut-execution.test.ts` 通过；`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-manual-shot-recovery.playwright.test.mjs`（生产构建）覆盖缺口块补镜、素材库选片、调入出点、应用、自动聚焦下一处、刷新后仍在，通过；`npx tsc --noEmit` 通过。
- 未做：界面补镜目前只走静音画面路径（配音沿用），原声替换由服务端支持、界面留待后续；保留原声的补镜在按条重试匹配后仍按缺口处理，需重新核验原声。
