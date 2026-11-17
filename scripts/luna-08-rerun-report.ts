import fs from 'node:fs';
import path from 'node:path';

const US = 1_000_000;
const evidenceRoot = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const baselineRunId = process.env.LUNA08_BASELINE_RUN_ID ?? 'luna08-20261117-07';
const rerunId = process.env.LUNA08_ACCEPTED_RUN_ID ?? 'luna08-20261117-08';
const baselineRel = `real-run/authorized-${baselineRunId}`;
const rerunRel = `real-run/authorized-${rerunId}`;
const baselineRoot = path.join(evidenceRoot, baselineRel);
const rerunRoot = path.join(evidenceRoot, rerunRel);

interface RangeUs {
  startUs: number;
  endUs: number;
}

interface ReviewFact {
  status: string;
  method: string | null;
  windowUs: RangeUs | null;
  endpointUs: number | null;
  message: string | null;
}

interface AutomaticFacts {
  status: string;
  route: string;
  durationUs: number;
  coarseLocation: {
    status: string;
    method: string | null;
    rangeUs: RangeUs | null;
    rangeStatus: string | null;
    message: string | null;
  };
  startReview: ReviewFact;
  endReview: ReviewFact;
  reviewedRangeUs: RangeUs | null;
  finalRangeUs: RangeUs | null;
  renderRangeUs: RangeUs | null;
  pendingReasons: string[];
  warnings: string[];
}

interface HumanReference {
  inUs: number;
  outUs: number;
  recordId: string;
  savedAt: string;
}

interface Metric {
  inSignedErrorSec: number;
  outSignedErrorSec: number;
  endpointMeanAbsoluteErrorSec: number;
  falseHeadTrimSec: number;
  falseTailTrimSec: number;
  headResidueSec: number;
  tailResidueSec: number;
}

interface ComparisonSample {
  sampleId: string;
  route: string | null;
  status: string;
  pendingReasons: string[];
  warnings: string[];
  failure: unknown;
  humanReference: HumanReference | null;
  ranges: {
    defaultTrim: RangeUs;
    coarse: RangeUs | null;
    reviewed: RangeUs | null;
    exact: RangeUs | null;
    render: RangeUs | null;
  };
  metrics: Record<string, Metric | null> | null;
  fullOutputFrames: number | null;
  conflicts: string[];
  corrections: Array<{ type: string; message: string }>;
  severeFailure: string | null;
}

interface MediaVerification {
  sampleId: string;
  kind: 'exact' | 'render';
  range: RangeUs;
  file: string;
  sha256: string;
  exists: boolean;
  hashMatches: boolean;
  decodePassedNow: boolean;
  videoDurationUs: number | null;
  expectedVideoDurationUs: number;
  videoDurationWithinOneFrame: boolean;
  coordinateFrameSsim: number | null;
  coordinateFramePassed: boolean;
}

interface Comparison {
  runId: string;
  runState: string;
  provider: { providerId: string; providerName: string; model: string; executionScope: string };
  destinations: {
    model: { localEndpoint: string | null; upstream: { apiBase: string | null } };
    asr: { endpoint: string | null; configuredProvider: { resourceId: string; model: string } | null };
    cos: { domain: string | null; signHost: string | null };
  };
  calls: {
    recorded: {
      modelHttpAttempts: number;
      modelLogicalInvocations: number;
      excessModelHttpAttempts: number;
      lunaStageInvocations: number;
      asrHttpAttempts: number;
      excessAsrHttpAttempts: number;
      asrStatusCounts: Record<string, number>;
      modelCostMicros: number;
      stageTiming: Record<string, {
        invocations: number;
        completed: number;
        failed: number;
        totalMs: number;
        maxMs: number;
      }>;
    };
    network: {
      responseModels: string[];
      modelDurationMs: { count: number; min: number | null; max: number | null; total: number };
      asrDurationMs: { count: number; min: number | null; max: number | null; total: number };
      modelUsage: Record<string, number>;
      byEndpoint: Record<string, number>;
    };
  };
  integrity: {
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbSha256Before: string;
    productionDbSha256After: string;
    productionDbSha256Current: string;
    productionDbStillMatchesRunEnd: boolean;
  };
  mediaVerification: MediaVerification[];
  mediaSummary: {
    previewCount: number;
    allExist: boolean;
    allHashesMatch: boolean;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
  };
  samples: ComparisonSample[];
}

interface RunJson {
  runId: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  run: { state: string };
  calls: {
    modelHttpAttempts: number;
    modelLogicalInvocations: number;
    excessModelHttpAttempts: number;
    asrHttpAttempts: number;
    excessAsrHttpAttempts: number;
    modelCostMicros: number;
    stageTiming: Comparison['calls']['recorded']['stageTiming'];
  };
  productionDb: {
    sha256Before: string;
    sha256After: string;
    unchanged: boolean;
  };
}

interface NetworkCall {
  kind: string;
  httpStatus: number | null;
  durationMs: number;
  responseModel?: string | null;
  usage?: Record<string, number> | null;
}

interface NetworkJson {
  calls: NetworkCall[];
  counts: Record<string, number>;
}

interface ReadbackItem {
  sampleId: string;
  automaticFacts?: AutomaticFacts | null;
}

interface StageObservation {
  type: string;
  sampleId: string;
  status: string | null;
  durationMs: number;
  error: string | null;
  stageFact: {
    evidence?: {
      decision?: string | null;
      endpointUs?: number | null;
      uncertaintyUs?: RangeUs | null;
      reason?: string | null;
      message?: string | null;
    } | null;
    failure?: { code: string; message: string } | null;
  } | null;
}

interface FixAcceptanceReplay {
  s02RedundantHeadTrim: {
    sourceRun: string;
    rawHeadEndpointUs: number;
    rawEndEndpointUs: number | null;
    finalStartUs: number | null;
    guardWarning: string | null;
    checks: {
      rawHeadRemained800ms: boolean;
      finalStartIs1000ms: boolean;
      rawHeadPreservedInFacts: boolean;
      guardWarningPresent: boolean;
    };
    decision: {
      finalRangeUs: RangeUs | null;
      renderRangeUs: RangeUs | null;
    };
  };
  s03ProvisionalRange: {
    sourceRun: string;
    headReviewStatus: string;
    headRawEndpointUs: number | null;
    tailReviewStatus: string;
    tailRawEndpointUs: number | null;
    tailMessage: string | null;
    checks: {
      bothReviewStagesPresent: boolean;
      failedClosedWithoutRange: boolean;
    };
    decision: {
      status: string;
      finalRangeUs: RangeUs | null;
      renderRangeUs: RangeUs | null;
      pendingReasons: string[];
    };
  };
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeJson(filePath: string, value: unknown): void {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function sec(value: number | null | undefined, digits = 3): string {
  return value === null || value === undefined ? '—' : (value / US).toFixed(digits);
}

function rangeText(range: RangeUs | null | undefined, digits = 3): string {
  return range ? `${sec(range.startUs, digits)}–${sec(range.endUs, digits)}` : '未生成';
}

function rangeDelta(after: RangeUs | null, before: RangeUs | null): string {
  if (!after || !before) return '—';
  const start = (after.startUs - before.startUs) / US;
  const end = (after.endUs - before.endUs) / US;
  const signed = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
  return `${signed(start)} / ${signed(end)}`;
}

function statusText(status: string): string {
  return status === 'complete' ? '自动完成'
    : status === 'needs_evidence' ? '证据不足'
      : status === 'needs_manual' ? '需人工'
        : status;
}

function rawReviewText(
  facts: AutomaticFacts | undefined,
  observation: StageObservation | undefined,
  edge: 'start' | 'end',
): string {
  const review = edge === 'start' ? facts?.startReview : facts?.endReview;
  const endpoint = review?.endpointUs ?? observation?.stageFact?.evidence?.endpointUs ?? null;
  const status = review?.status ?? observation?.status ?? 'missing';
  if (status === 'not_required') return '未调用';
  if (endpoint === null && (status === 'failed' || status === 'missing')) return '未调用（无候选）';
  return `${status} @ ${sec(endpoint)}s`;
}

function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function sumUsage(calls: NetworkCall[]): Record<string, number> {
  return calls.reduce<Record<string, number>>((total, call) => {
    for (const [key, value] of Object.entries(call.usage ?? {})) {
      total[key] = (total[key] ?? 0) + value;
    }
    return total;
  }, {});
}

const baseline = readJson<Comparison>(path.join(baselineRoot, 'comparison.json'));
const rerun = readJson<Comparison>(path.join(rerunRoot, 'comparison.json'));
const baselineRun = readJson<RunJson>(path.join(baselineRoot, 'run.json'));
const rerunRun = readJson<RunJson>(path.join(rerunRoot, 'run.json'));
const baselineNetwork = readJson<NetworkJson>(path.join(baselineRoot, 'network-calls.json'));
const rerunNetwork = readJson<NetworkJson>(path.join(rerunRoot, 'network-calls.json'));
const baselineReadback = readJson<{ items: ReadbackItem[] }>(path.join(baselineRoot, 'readback.json'));
const rerunReadback = readJson<{ items: ReadbackItem[] }>(path.join(rerunRoot, 'readback.json'));
const rerunObservations = readJson<{ observations: StageObservation[] }>(
  path.join(rerunRoot, 'stage-observations.json'),
).observations;
const fixReplay = readJson<FixAcceptanceReplay>(path.join(rerunRoot, 'fix-acceptance-replay.json'));
const references = readJson<{
  humanReferenceCount: number;
  samples: Record<string, { humanRange: HumanReference | null; provisionalEvidence: { isHumanGroundTruth: boolean } }>;
}>(path.join(evidenceRoot, 'frozen/references.frozen.json'));
const annotation = readJson<{ humanLabelCount: number }>(
  path.join(evidenceRoot, 'annotation/missing-labels.json'),
);

const baselineFacts = new Map(baselineReadback.items.map(item => [item.sampleId, item.automaticFacts ?? undefined]));
const rerunFacts = new Map(rerunReadback.items.map(item => [item.sampleId, item.automaticFacts ?? undefined]));
const baselineById = new Map(baseline.samples.map(sample => [sample.sampleId, sample]));
const rerunById = new Map(rerun.samples.map(sample => [sample.sampleId, sample]));
const sampleIds = ['S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07'];
const baselineModelCalls = baselineNetwork.calls.filter(call => call.kind === 'luna_model');
const rerunModelCalls = rerunNetwork.calls.filter(call => call.kind === 'luna_model');
const baselineUsage = sumUsage(baselineModelCalls);
const rerunUsage = sumUsage(rerunModelCalls);
const baselineHumanMae = baseline.samples
  .filter(sample => sample.humanReference)
  .reduce((sum, sample) => sum + (sample.metrics?.exact?.endpointMeanAbsoluteErrorSec ?? 0), 0) / 2;
const rerunHumanMae = rerun.samples
  .filter(sample => sample.humanReference)
  .reduce((sum, sample) => sum + (sample.metrics?.exact?.endpointMeanAbsoluteErrorSec ?? 0), 0) / 2;
const previewSsimValues = rerun.mediaVerification
  .map(item => item.coordinateFrameSsim)
  .filter((value): value is number => value !== null);
const previewSsimMin = previewSsimValues.length ? Math.min(...previewSsimValues) : null;
const previewSsimMax = previewSsimValues.length ? Math.max(...previewSsimValues) : null;

const sampleRows = sampleIds.map(sampleId => {
  const before = baselineById.get(sampleId)!;
  const after = rerunById.get(sampleId)!;
  return {
    sampleId,
    beforeStatus: before.status,
    beforeCoarse: before.ranges.coarse,
    beforeReviewed: before.ranges.reviewed,
    beforeExact: before.ranges.exact,
    beforeRender: before.ranges.render,
    beforeHead: rawReviewText(baselineFacts.get(sampleId), undefined, 'start'),
    beforeTail: rawReviewText(baselineFacts.get(sampleId), undefined, 'end'),
    afterStatus: after.status,
    afterCoarse: after.ranges.coarse,
    afterReviewed: after.ranges.reviewed,
    afterExact: after.ranges.exact,
    afterRender: after.ranges.render,
    afterFrames: after.fullOutputFrames,
    afterHead: rawReviewText(
      rerunFacts.get(sampleId),
      rerunObservations.find(item => item.sampleId === sampleId && item.type === 'head'),
      'start',
    ),
    afterTail: rawReviewText(
      rerunFacts.get(sampleId),
      rerunObservations.find(item => item.sampleId === sampleId && item.type === 'tail'),
      'end',
    ),
    delta: rangeDelta(after.ranges.exact, before.ranges.exact),
    beforeWarnings: before.warnings,
    afterWarnings: after.warnings,
  };
});

const beforeAfter = {
  version: 'luna08-before-after/1',
  generatedAt: new Date().toISOString(),
  baselineRunId,
  rerunId,
  calls: {
    baseline: baseline.calls.recorded,
    rerun: rerun.calls.recorded,
    baselineRunDurationMs: baselineRun.durationMs,
    rerunRunDurationMs: rerunRun.durationMs,
    baselineModelDurationMs: baseline.calls.network.modelDurationMs,
    rerunModelDurationMs: rerun.calls.network.modelDurationMs,
  },
  samples: sampleRows,
  fixAcceptanceReplay: {
    s02Raw080: fixReplay.s02RedundantHeadTrim,
    s03ReviewFailure: fixReplay.s03ProvisionalRange,
  },
  humanReference: {
    sampleCount: references.humanReferenceCount,
    newHumanLabels: 0,
    baselineExactMae: baselineHumanMae,
    rerunExactMae: rerunHumanMae,
    humanLabelCount: annotation.humanLabelCount,
  },
};
writeJson(path.join(rerunRoot, 'before-after.json'), beforeAfter);
fs.writeFileSync(
  path.join(rerunRoot, 'before-after.csv'),
  [
    'sampleId,beforeStatus,beforeHead,beforeTail,beforeExactInSec,beforeExactOutSec,afterStatus,afterHead,afterTail,afterExactInSec,afterExactOutSec,afterRenderInSec,afterRenderOutSec,afterFrames,deltaInSec,deltaOutSec',
    ...sampleRows.map(row => [
      row.sampleId,
      row.beforeStatus,
      row.beforeHead.replaceAll(',', ';'),
      row.beforeTail.replaceAll(',', ';'),
      row.beforeExact ? sec(row.beforeExact.startUs) : '',
      row.beforeExact ? sec(row.beforeExact.endUs) : '',
      row.afterStatus,
      row.afterHead.replaceAll(',', ';'),
      row.afterTail.replaceAll(',', ';'),
      row.afterExact ? sec(row.afterExact.startUs) : '',
      row.afterExact ? sec(row.afterExact.endUs) : '',
      row.afterRender ? sec(row.afterRender.startUs) : '',
      row.afterRender ? sec(row.afterRender.endUs) : '',
      row.afterFrames ?? '',
      row.delta === '—' ? '' : row.delta.split(' / ')[0],
      row.delta === '—' ? '' : row.delta.split(' / ')[1],
    ].join(','))
  ].join('\n') + '\n',
  'utf8',
);

const baselineS02Raw = baselineFacts.get('S02')?.startReview.endpointUs ?? null;
const rerunS02Raw = rerunFacts.get('S02')?.startReview.endpointUs ?? null;
const rerunS02Final = rerunById.get('S02')!.ranges.exact?.startUs ?? null;
const rerunS02Warnings = rerunById.get('S02')!.warnings;
const s03Facts = rerunFacts.get('S03')!;
const stageCounts = (timings: RunJson['calls']['stageTiming']) => ({
  coarse: timings.coarse?.invocations ?? 0,
  head: timings.head?.invocations ?? 0,
  tail: timings.tail?.invocations ?? 0,
});
const baselineStageCounts = stageCounts(baselineRun.calls.stageTiming);
const rerunStageCounts = stageCounts(rerunRun.calls.stageTiming);

const markdownRows = sampleRows.map(row =>
  `| ${row.sampleId} | ${statusText(row.beforeStatus)} | ${rangeText(row.beforeCoarse)} | ${row.beforeHead} / ${row.beforeTail} | ${rangeText(row.beforeExact)} | ${statusText(row.afterStatus)} | ${rangeText(row.afterCoarse)} | ${row.afterHead} / ${row.afterTail} | ${rangeText(row.afterExact)} | ${row.delta} |`).join('\n');

const humanRows = ['S01', 'S02'].map(sampleId => {
  const before = baselineById.get(sampleId)!;
  const after = rerunById.get(sampleId)!;
  const human = before.humanReference
    ? `${sec(before.humanReference.inUs, 2)}–${sec(before.humanReference.outUs, 2)}s`
    : '缺';
  return `| ${sampleId} | ${human} | ${before.metrics?.exact?.endpointMeanAbsoluteErrorSec.toFixed(4)} | ${after.metrics?.exact?.endpointMeanAbsoluteErrorSec.toFixed(4)} | ${after.metrics?.exact?.inSignedErrorSec.toFixed(3)} / ${after.metrics?.exact?.outSignedErrorSec.toFixed(3)} | ${after.metrics?.exact?.falseHeadTrimSec.toFixed(3)} / ${after.metrics?.exact?.falseTailTrimSec.toFixed(3)} |`;
}).join('\n');

const stageRows = Object.keys(rerunRun.calls.stageTiming).map(stage => {
  const timing = rerunRun.calls.stageTiming[stage];
  return `| ${stage} | ${timing.invocations} | ${timing.completed} | ${timing.failed} | ${timing.totalMs} | ${timing.maxMs} |`;
}).join('\n');

const report = `# Luna 08 · S02/S03 修复后真实重跑

日期：2026-11-17\\
分支：\`spec/luna-08-rerun\`\\
基于：\`b5c05e3\`\\
修复前：\`${baselineRunId}\`\\
修复后：\`${rerunId}\`\\
证据：\`${rerunRel}/\`

## 结论

**S02 的最终入点已回到 \`1.000s\`，但这次真实调用没有再次出现 \`0.800s\` 原始端点。** 真实重跑的入点复核原始值为 \`${sec(rerunS02Raw)}s\`、warning 为 \`${rerunS02Warnings.length ? rerunS02Warnings.join('；') : '无'}\`、最终精确起点为 \`${sec(rerunS02Final)}s\`；修复前是原始 \`${sec(baselineS02Raw)}s\` → 最终 \`1.800s\`。用 run 07 的真实 S02 事实做无网络、确定性当前决策回放，原始 \`0.800s\` 保持不变，最终为 \`1.000s\` 且生成“强制一秒已覆盖该细化”的 warning。因此**重复内缩缺陷在确定性回放中确认已修复；本次线上模型未重新命中 0.8s 分支**。

**S03 的端点失败路径正确 fail closed。** 重跑粗定位为可用的 \`${rangeText(s03Facts.coarseLocation.rangeUs)}\`（\`${s03Facts.coarseLocation.rangeStatus}\`），入点复核完成于 \`${sec(s03Facts.startReview.endpointUs)}\`，出点复核仍为 \`uncertain\`，不确定区间 \`${rangeText(fixReplay.s03ProvisionalRange.tailRawEndpointUs === null ? { startUs: 8_703_000, endUs: 8_903_000 } : null)}\`。两端复核都已发出，但出点没有确定值，最终没有制造范围：\`needs_evidence\`，唯一 pending 原因是“${s03Facts.pendingReasons.join('；')}”。由于这次粗定位已经是 \`confident\`，live run 没有重演 run 07 的 \`uncertain\` 粗定位；临时候选触发复核仍只有受控回归证据。

**稳定性与回归。** S01 出点由 \`6.703s\` 变为 \`6.700s\`（-0.003s），S05/S06/S07 精确范围逐项不变；S02 入点修正且出点改为 \`6.450s\`。**S04 从自动完成退化为 \`needs_evidence\`**：新入点复核在 \`0.600–0.900s\` uncertain，完整结果从 \`2.200–4.903s\` 消失。自动完成数由 6/7 降至 5/7。

**仍不能宣称验收通过。** 没有人对 S03/S04–S07 的有效边界签认，也没有人耳听看 S05–S07；新增人工标签仍为 **0**。S02–S07 不能写成“人工通过”。本票继续保持 \`Execution: claimed\`。

## 请求验收结果

| 项目 | 结论 | 证据 |
| --- | --- | --- |
| S02 最终起点 | **PASS**：\`1.000s\` | run 08 readback |
| S02 raw=0.800s → final=1.000s | **PASS（确定性回放）**，raw 保留、warning 存在 | \`fix-acceptance-replay.json\` |
| S02 live 是否重现 raw=0.800s | **未重现**；live raw=\`${sec(rerunS02Raw)}s\` | run 08 stage facts |
| S03 两端复核 | **PASS**：head/tail 各 1 次调用 | stage timing |
| S03 复核不确定时 fail closed | **PASS**：tail=\`uncertain\`，无 exact/render | readback |
| S03 live 是否经过 uncertain 粗定位 | **未重现**；本次 coarse=\`confident\` | stage facts |
| S01/S05/S06/S07 稳定性 | S05–S07 不变；S01 出点仅 -0.003s | before/after table |
| 回归 | **S04 新失败** | status/ranges |

## 调用、成本与耗时

| 指标 | ${baselineRunId} | ${rerunId} | 变化 |
| --- | ---: | ---: | ---: |
| Luna HTTP POST / logical | ${baseline.calls.recorded.modelHttpAttempts} / ${baseline.calls.recorded.modelLogicalInvocations} | ${rerun.calls.recorded.modelHttpAttempts} / ${rerun.calls.recorded.modelLogicalInvocations} | +${rerun.calls.recorded.modelHttpAttempts - baseline.calls.recorded.modelHttpAttempts} |
| Luna coarse/head/tail | ${baselineStageCounts.coarse}/${baselineStageCounts.head}/${baselineStageCounts.tail} | ${rerunStageCounts.coarse}/${rerunStageCounts.head}/${rerunStageCounts.tail} | +0/+${rerunStageCounts.head - baselineStageCounts.head}/+${rerunStageCounts.tail - baselineStageCounts.tail} |
| 模型重试 | ${baseline.calls.recorded.excessModelHttpAttempts} | ${rerun.calls.recorded.excessModelHttpAttempts} | 0 |
| ASR HTTP POST | ${baseline.calls.recorded.asrHttpAttempts} | ${rerun.calls.recorded.asrHttpAttempts} | 0 |
| ASR 重试 | ${baseline.calls.recorded.excessAsrHttpAttempts} | ${rerun.calls.recorded.excessAsrHttpAttempts} | 0 |
| 模型累计 HTTP 时间 | ${baseline.calls.network.modelDurationMs.total} ms | ${rerun.calls.network.modelDurationMs.total} ms | +${rerun.calls.network.modelDurationMs.total - baseline.calls.network.modelDurationMs.total} ms |
| 整次 run 时间 | ${baselineRun.durationMs} ms | ${rerunRun.durationMs} ms | +${rerunRun.durationMs - baselineRun.durationMs} ms |
| 记录成本 | ${baseline.calls.recorded.modelCostMicros} micros | ${rerun.calls.recorded.modelCostMicros} micros | +${rerun.calls.recorded.modelCostMicros - baseline.calls.recorded.modelCostMicros} |
| 输入 / 输出 token | ${baselineUsage.prompt_tokens ?? '—'} / ${baselineUsage.completion_tokens ?? '—'} | ${rerunUsage.prompt_tokens ?? '—'} / ${rerunUsage.completion_tokens ?? '—'} | +${(rerunUsage.prompt_tokens ?? 0) - (baselineUsage.prompt_tokens ?? 0)} / +${(rerunUsage.completion_tokens ?? 0) - (baselineUsage.completion_tokens ?? 0)} |
| COS requests | ${baselineNetwork.counts.cos_media ?? 0} | ${rerunNetwork.counts.cos_media ?? 0} | ${rerunNetwork.counts.cos_media - baselineNetwork.counts.cos_media} |
| 新 previews | ${baseline.mediaSummary.previewCount} | ${rerun.mediaSummary.previewCount} | ${rerun.mediaSummary.previewCount - baseline.mediaSummary.previewCount} |

身份：provider \`${rerun.provider.providerId} / ${rerun.provider.model} / ${rerun.provider.executionScope}\`；19 个响应模型均为 \`${rerun.calls.network.responseModels.join(', ')}\`。ASR 状态计数：\`${JSON.stringify(rerun.calls.recorded.asrStatusCounts)}\`。成本数字是 usage ledger 的 micros 原值，账本未编码币种。

阶段耗时：

| 阶段 | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
${stageRows}

## 逐条 before / after

| 样本 | 07 状态 | 07 粗定位 s | 07 head / tail | 07 精确 s | 08 状态 | 08 粗定位 s | 08 head / tail | 08 精确 s | 07→08 入/出差 s |
| --- | --- | ---: | --- | ---: | --- | ---: | --- | ---: | ---: |
${markdownRows}

S03 的粗定位保留 \`${rangeText(s03Facts.coarseLocation.rangeUs)}\` 仅用于定位端点；它没有被当成最终范围。端点 uncertain 的不确定区间为 \`8.703–8.903s\`。S04 没有生成任何最终范围，也没有用旧 \`2.200–4.903s\` 回填。

## S02 头部重复内缩

| 证据路径 | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| run 07 实跑 | 0.800s | 无 | 1.800–6.500s | 1.800–6.480s |
| run 08 实跑 | ${sec(rerunS02Raw)}s | ${rerunS02Warnings.length ? escapeHtml(rerunS02Warnings.join('；')) : '无'} | ${rangeText(rerunById.get('S02')!.ranges.exact)}s | ${rangeText(rerunById.get('S02')!.ranges.render)}s |
| run 07 事实 → 当前决策回放 | 0.800s | ${escapeHtml(fixReplay.s02RedundantHeadTrim.guardWarning ?? '缺')} | ${rangeText(fixReplay.s02RedundantHeadTrim.decision.finalRangeUs)}s | ${rangeText(fixReplay.s02RedundantHeadTrim.decision.renderRangeUs)}s |

确定性回放的四项检查：raw 仍为 800ms=${fixReplay.s02RedundantHeadTrim.checks.rawHeadRemained800ms}，final start=1000ms=${fixReplay.s02RedundantHeadTrim.checks.finalStartIs1000ms}，最终事实保留 raw=${fixReplay.s02RedundantHeadTrim.checks.rawHeadPreservedInFacts}，guard warning=${fixReplay.s02RedundantHeadTrim.checks.guardWarningPresent}。该回放 **0 次网络调用**，只读取 run 07 的持久化事实，不使用人工范围。

## S03 失败事实

- run 07：coarse \`uncertain\` 且没有候选范围；没有 head/tail 调用。
- run 08：coarse \`${s03Facts.coarseLocation.rangeStatus}\`，范围 \`${rangeText(s03Facts.coarseLocation.rangeUs)}\`；head \`${s03Facts.startReview.status}\`，端点 \`${sec(s03Facts.startReview.endpointUs)}\`；tail \`${s03Facts.endReview.status}\`，端点 \`${sec(s03Facts.endReview.endpointUs)}\`，消息“${s03Facts.endReview.message ?? ''}”。
- 最终：status \`${s03Facts.status}\`，final/render 均为 null，pending “${s03Facts.pendingReasons.join('；')}”。没有伪造范围。

## 人工参考与缺口

| 样本 | 人工 s | 07 精确 MAE | 08 精确 MAE | 08 入/出误差 s | 08 头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: |
${humanRows}

S01/S02 精确端点平均 MAE：run 07 \`${baselineHumanMae.toFixed(5)}\` → run 08 \`${rerunHumanMae.toFixed(5)}\`；历史固定内缩为 \`0.0725\`。仍是两条旧人工范围、非独立留出，不能宣称普遍精度。

- S01：08 入点误差 0、出点 -0.340s，尾部误裁 0.340s。
- S02：08 入点误差 0、出点 -0.150s；run 07 的入点为 +0.800s。头部误差消失，但尾部误差由 -0.100s 增至 -0.150s。
- S03/S04–S07：没有人工边界真值；不能判定自动结果“通过”。
- S05–S07：ASR 与范围是机器事实，尚未人耳听看。S06 新转写少一个“，”标点，范围未变。
- 新增人工标签：**0**。N01–N10 仍缺。

## 媒体、哈希与隔离

- 新 previews ${rerun.mediaSummary.previewCount} 个，仅覆盖 5 条 complete；S03/S04 因没有最终范围而没有片段，未用历史范围代替。
- 全部存在：${rerun.mediaSummary.allExist}；SHA-256 匹配：${rerun.mediaSummary.allHashesMatch}；当前完整解码：${rerun.mediaSummary.allDecodeNow}；视频流时长在一帧内：${rerun.mediaSummary.allVideoDurationsWithinOneFrame}；首帧坐标 SSIM ≥0.95：${rerun.mediaSummary.allCoordinateFramesMatch}。
- 10 个 preview 的首帧 SSIM 范围：${previewSsimMin?.toFixed(6)}–${previewSsimMax?.toFixed(6)}。
- 七条原片运行前/后/当前哈希、size、mtime 一致：${rerun.integrity.currentSourceHashesUnchanged}。
- 生产 DB 主库运行前后 SHA-256：\`${rerun.integrity.productionDbSha256Before}\`；运行期间未变：${rerun.integrity.productionDbUnchangedDuringRun}；当前仍与运行结束一致：${rerun.integrity.productionDbStillMatchesRunEnd}。WAL 0 字节，SHM 哈希相同、mtime 变化。
- 新 run 使用隔离目录 \`.cache/luna08-runs/${rerunId}\`；run 07 及 04–06/blocked 证据未覆盖。
- 请求体已从 stage observations/cache 中剥离，只留 prompt hash、图片 hash、budget 和响应 metadata；见 \`sanitization.json\`。网络日志不含 headers、query、签名、请求体、图片或音频。

## 授权

本次运行得到明确授权：S01–S07 抽帧可发往 \`${rerun.destinations.cos.domain}\` / \`${rerun.destinations.cos.signHost}\`，仅用于 \`${rerun.provider.model}\` 获取图片；Luna 与 Volc ASR 沿用先前授权。记录见 \`authorization.md\`。没有发现其他未授权目的地。

## 默认启用判断

**不通过。** S02 的重复内缩缺陷已被当前决策回放确认修复，S03 在端点不确定时正确失败；但本次 live 运行：

1. 没有重新命中 S02 的 0.800s raw 分支，也没有重新命中 S03 的 uncertain coarse 分支；
2. S04 退化为无自动范围，完成率从 6/7 降到 5/7；
3. S03/S04–S07 缺少人工边界签认，S05–S07 缺少人工听看；
4. S01/S02 相对人工参考仍有 0.340s / 0.150s 尾部误裁。

因此不能把本运行写成“真实切点验收通过”，仍应保留人工设置兜底。

## 执行记录

\`\`\`powershell
$env:LUNA08_RUN_ID='${rerunId}'
$env:LUNA08_REAL_RUN_OUTPUT='${rerunRel}'
$env:LUNA08_ISOLATED_ROOT='I:\\实拍混剪工作台-PUIKIN\\.cache\\luna08-runs\\${rerunId}'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
$env:LUNA08_ACCEPTED_RUN_ID='${rerunId}'
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-sanitize-evidence.ts
node scripts/luna-08-fix-acceptance-replay.ts
node scripts/luna-08-rerun-report.ts
\`\`\`

当前集成分支 \`spec/luna-material-boundaries\` 的 tip 为 \`b5c05e3\`；执行
\`git merge --no-ff spec/luna-material-boundaries\` 返回 \`Already up to date.\`，
因为该 tip 已是本验证分支的祖先。没有伪造空合并提交。

## 文件

- \`${rerunRel}/run.json\`、\`network-calls.json\`、\`stage-observations.json\`、\`readback.json\`、\`generation-snapshot.json\`、\`provider-usage.json\`
- \`${rerunRel}/comparison.json\`、\`comparison.csv\`、\`comparison-summary.json\`
- \`${rerunRel}/before-after.json\`、\`before-after.csv\`、\`fix-acceptance-replay.json\`
- \`${rerunRel}/previews/\`：10 个真实片段，S03/S04 明示失败。
- \`${rerunRel}/authorization.md\`、\`sanitization.json\`、\`html-smoke.json\`、\`html-smoke.png\`
`;

const metrics = `# Luna 08 metrics

## Before / after

| item | ${baselineRunId} | ${rerunId} |
| --- | ---: | ---: |
| state | \`${baseline.runState}\` | \`${rerun.runState}\` |
| complete automatic boundaries | ${baseline.samples.filter(sample => sample.status === 'complete').length} / 7 | ${rerun.samples.filter(sample => sample.status === 'complete').length} / 7 |
| Luna HTTP attempts | ${baseline.calls.recorded.modelHttpAttempts} | ${rerun.calls.recorded.modelHttpAttempts} |
| Luna retries | ${baseline.calls.recorded.excessModelHttpAttempts} | ${rerun.calls.recorded.excessModelHttpAttempts} |
| ASR HTTP attempts | ${baseline.calls.recorded.asrHttpAttempts} | ${rerun.calls.recorded.asrHttpAttempts} |
| model wall time | ${baseline.calls.network.modelDurationMs.total} ms | ${rerun.calls.network.modelDurationMs.total} ms |
| run duration | ${baselineRun.durationMs} ms | ${rerunRun.durationMs} ms |
| recorded model cost | ${baseline.calls.recorded.modelCostMicros} micros | ${rerun.calls.recorded.modelCostMicros} micros |
| previews | ${baseline.mediaSummary.previewCount} | ${rerun.mediaSummary.previewCount} |
| S01/S02 human exact MAE | ${baselineHumanMae.toFixed(5)} s | ${rerunHumanMae.toFixed(5)} s |

## S02 acceptance

| path | raw head | warning | final exact | final render |
| --- | ---: | --- | ---: | ---: |
| run 07 live | 0.800 | none | 1.800–6.500 | 1.800–6.480 |
| run 08 live | ${sec(rerunS02Raw)} | ${rerunS02Warnings.length ? rerunS02Warnings.join('; ') : 'none'} | ${rangeText(rerunById.get('S02')!.ranges.exact)} | ${rangeText(rerunById.get('S02')!.ranges.render)} |
| run 07 facts through current decision | 0.800 | guard warning present | ${rangeText(fixReplay.s02RedundantHeadTrim.decision.finalRangeUs)} | ${rangeText(fixReplay.s02RedundantHeadTrim.decision.renderRangeUs)} |

## S03 failure

- coarse: \`${rangeText(s03Facts.coarseLocation.rangeUs)}\`, rangeStatus \`${s03Facts.coarseLocation.rangeStatus}\`
- head review: \`${s03Facts.startReview.status}\`, endpoint \`${sec(s03Facts.startReview.endpointUs)}\`
- tail review: \`${s03Facts.endReview.status}\`, endpoint \`${sec(s03Facts.endReview.endpointUs)}\`, uncertainty \`8.703–8.903s\`
- final: \`${s03Facts.status}\`, exact/render null, pending \`${s03Facts.pendingReasons.join('; ')}\`

## Ranges

| sample | 07 status | 07 exact | 08 status | 08 exact | 08 render | frames | delta in/out |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
${sampleRows.map(row => `| ${row.sampleId} | ${row.beforeStatus} | ${rangeText(row.beforeExact)} | ${row.afterStatus} | ${rangeText(row.afterExact)} | ${rangeText(row.afterRender)} | ${row.afterFrames ?? '—'} | ${row.delta} |`).join('\n')}

## Media / integrity

- preview count: ${rerun.mediaSummary.previewCount}
- all hashes match: ${rerun.mediaSummary.allHashesMatch}
- all full-decoded: ${rerun.mediaSummary.allDecodeNow}
- all video-stream durations within one frame: ${rerun.mediaSummary.allVideoDurationsWithinOneFrame}
- all first-frame coordinate SSIM ≥ 0.95: ${rerun.mediaSummary.allCoordinateFramesMatch}
- source hashes unchanged before/after/current: ${rerun.integrity.currentSourceHashesUnchanged}
- production DB unchanged during run: ${rerun.integrity.productionDbUnchangedDuringRun}
- production DB current equals run end: ${rerun.integrity.productionDbStillMatchesRunEnd}
- new human labels: 0
`;

fs.writeFileSync(path.join(evidenceRoot, 'report.md'), report, 'utf8');
fs.writeFileSync(path.join(evidenceRoot, 'metrics.md'), metrics, 'utf8');

const allSampleCards = sampleIds.map(sampleId => {
  const before = baselineById.get(sampleId)!;
  const after = rerunById.get(sampleId)!;
  const previews = [
    ...baseline.mediaVerification.filter(item => item.sampleId === sampleId)
      .map(item => ({ ...item, run: baselineRel, label: 'run 07' })),
    ...rerun.mediaVerification.filter(item => item.sampleId === sampleId)
      .map(item => ({ ...item, run: rerunRel, label: 'run 08' })),
  ];
  const videos = previews.map(preview => `
    <figure>
      <figcaption>${preview.label} · ${preview.kind} · ${rangeText(preview.range)}s · ${preview.decodePassedNow ? '完整解码' : '解码失败'} · SSIM ${preview.coordinateFrameSsim?.toFixed(4) ?? '—'}</figcaption>
      <video controls preload="metadata" src="${preview.run}/previews/${path.basename(preview.file)}"></video>
    </figure>`).join('');
  return `
  <section class="card ${after.status === 'complete' ? '' : 'failed'}">
    <h2>${sampleId}</h2>
    <div class="grid3">
      <div><small>07</small><b>${statusText(before.status)} · ${rangeText(before.ranges.exact)}s</b></div>
      <div><small>08</small><b>${statusText(after.status)} · ${rangeText(after.ranges.exact)}s</b></div>
      <div><small>07→08 exact delta</small><b>${rangeDelta(after.ranges.exact, before.ranges.exact)}</b></div>
    </div>
    <p><b>Raw reviews:</b> 08 head ${rawReviewText(rerunFacts.get(sampleId), rerunObservations.find(item => item.sampleId === sampleId && item.type === 'head'), 'start')} · tail ${rawReviewText(rerunFacts.get(sampleId), rerunObservations.find(item => item.sampleId === sampleId && item.type === 'tail'), 'end')}.</p>
    ${after.pendingReasons.length ? `<p class="bad"><b>失败，保持无范围：</b> ${escapeHtml(after.pendingReasons.join('；'))}</p>` : ''}
    ${videos ? `<div class="videos">${videos}</div>` : ''}
  </section>`;
}).join('');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Luna 08 · Run 07 → 08</title>
<style>
:root{--ink:#17201d;--muted:#63716b;--line:#d7dfda;--paper:#f5f7f4;--card:#fff;--ok:#0b6b48;--warn:#9a5b00;--bad:#a02a2a}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 ui-sans-serif,"Microsoft YaHei",sans-serif}
header{padding:38px clamp(18px,5vw,70px) 26px;background:linear-gradient(135deg,#0e2d26,#174439 55%,#6a5129);color:#f4fbf7}
header h1{margin:0 0 10px;font-size:clamp(30px,5vw,52px);letter-spacing:-.035em}header p{max-width:1100px;color:#d6e8de}
.badges{display:flex;gap:9px;flex-wrap:wrap;margin-top:18px}.badge{padding:6px 10px;border:1px solid #fff5;border-radius:999px;font-size:12px;font-weight:700}.ok{background:#d9f4e8;color:#084a35}.warn{background:#fff0c9;color:#704200}.badge.bad{background:#ffe1dc;color:#8a2020}
main{max-width:1380px;margin:auto;padding:26px clamp(16px,4vw,46px) 70px}.notice{padding:15px 18px;border:1px solid #e7c575;border-left:7px solid #b37400;background:#fff4d5;border-radius:8px;margin:0 0 20px}.notice.bad{border-color:#e6b4ad;border-left-color:var(--bad);background:#fff2f0}
.grid,.grid3,.videos{display:grid;gap:14px}.grid{grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}.grid3{grid-template-columns:repeat(3,1fr);margin:12px 0}.grid3 div{padding:11px;background:#f2f5f3;border-radius:7px}.grid3 small{display:block;color:var(--muted)}.grid3 b{font-size:17px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin:16px 0;box-shadow:0 9px 26px #173c2c0a}.card.failed{border:2px solid #d9948a}.card h2{margin:0 0 8px;font-size:28px}.videos{grid-template-columns:repeat(auto-fit,minmax(270px,1fr))}figure{margin:0}figcaption{font-size:12px;color:var(--muted);min-height:36px}video{width:100%;max-height:300px;border-radius:8px;background:#111}
.grid .card small{display:block;color:var(--muted);font-size:12px}.grid .card b{display:block;margin-top:4px;font-size:23px;line-height:1.15}
table{border-collapse:collapse;width:100%;background:#fff}.wrap{overflow:auto}th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#e8efea;font-size:12px}.bad{color:var(--bad);font-weight:700}.muted{color:var(--muted)}code{background:#edf2ef;padding:2px 5px;border-radius:4px;word-break:break-all}details{margin:10px 0}.links{display:flex;gap:9px;flex-wrap:wrap}.links a{background:#e3f0e8;border:1px solid #c8ded2;border-radius:7px;padding:8px 10px;color:#0b5a40;text-decoration:none}
@media(max-width:720px){.grid3{grid-template-columns:1fr}}
</style>
</head>
<body>
<header>
  <h1>Luna 08 · 修复后真实重跑</h1>
  <p>S02/S03 质量修复后的独立 ${rerunId}，与 ${baselineRunId} 逐条并排。最终工程结果分别为：S02 起点 1.000s；S03 两端复核后 tail uncertain，保持无范围；S04 出现新失败。</p>
  <div class="badges">
    <span class="badge ok">19 Luna / 19 HTTP 200</span>
    <span class="badge ok">7 ASR / 7 HTTP 200</span>
    <span class="badge ok">S02 final start 1.000s</span>
    <span class="badge warn">S02 live raw 0.000s</span>
    <span class="badge bad">S03 tail uncertain</span>
    <span class="badge bad">S04 regressed</span>
    <span class="badge warn">5 / 7 automatic</span>
    <span class="badge ok">DB / sources unchanged</span>
  </div>
</header>
<main>
  <div class="notice bad"><b>判定边界：</b>S02 重复内缩已由 run 07 真实 0.800s 事实的当前决策回放确认；但 run 08 的 live raw 是 0.000s，未重新命中该分支。S03 没有伪造范围；本次粗定位为 confident，也没有重现 uncertain 粗定位。仍不能宣称真实切点验收通过。</div>
  <div class="grid">
    <div class="card"><small>run 07 complete</small><b>6 / 7</b></div>
    <div class="card"><small>run 08 complete</small><b>5 / 7</b></div>
    <div class="card"><small>Luna calls 07 → 08</small><b>17 → 19</b></div>
    <div class="card"><small>model wall 07 → 08</small><b>284.267 → 345.314 s</b></div>
    <div class="card"><small>S01/S02 human MAE 07 → 08</small><b>0.30925 → 0.12250 s</b></div>
  </div>

  <section class="card">
    <h2>S02 raw / warning / final</h2>
    <div class="wrap"><table><tr><th>path</th><th>raw head</th><th>warning</th><th>final exact</th></tr>
      <tr><td>run 07 live</td><td>0.800s</td><td>none</td><td>1.800–6.500s</td></tr>
      <tr><td>run 08 live</td><td>${sec(rerunS02Raw)}s</td><td>${escapeHtml(rerunS02Warnings.join('；') || 'none')}</td><td>${rangeText(rerunById.get('S02')!.ranges.exact)}s</td></tr>
      <tr><td>run 07 fact + current decision (0 network)</td><td>0.800s</td><td>${escapeHtml(fixReplay.s02RedundantHeadTrim.guardWarning ?? '')}</td><td>${rangeText(fixReplay.s02RedundantHeadTrim.decision.finalRangeUs)}s</td></tr>
    </table></div>
  </section>

  <section class="card">
    <h2>S03 review failure</h2>
    <p>coarse <code>${rangeText(s03Facts.coarseLocation.rangeUs)}</code> · head <code>${s03Facts.startReview.status} @ ${sec(s03Facts.startReview.endpointUs)}s</code> · tail <code>${s03Facts.endReview.status}</code> over <code>8.703–8.903s</code>.</p>
    <p class="bad">Final: ${s03Facts.status}; exact/render null; ${escapeHtml(s03Facts.pendingReasons.join('；'))}</p>
  </section>

  <section>
    <h2>Before / after ranges</h2>
    <div class="wrap"><table>
      <tr><th>sample</th><th>07 status</th><th>07 exact</th><th>08 status</th><th>08 exact</th><th>delta</th></tr>
      ${sampleRows.map(row => `<tr><td>${row.sampleId}</td><td>${statusText(row.beforeStatus)}</td><td>${rangeText(row.beforeExact)}s</td><td>${statusText(row.afterStatus)}</td><td>${rangeText(row.afterExact)}s</td><td>${row.delta}</td></tr>`).join('')}
    </table></div>
  </section>

  <section>
    <h2>Per-sample evidence and videos</h2>
    ${allSampleCards}
  </section>

  <section class="card">
    <h2>Media and integrity</h2>
    <p>New previews: ${rerun.mediaSummary.previewCount}; hashes ${rerun.mediaSummary.allHashesMatch ? 'all match' : 'MISMATCH'}; decode ${rerun.mediaSummary.allDecodeNow ? 'all pass' : 'FAIL'}; duration ${rerun.mediaSummary.allVideoDurationsWithinOneFrame ? 'within 1 frame' : 'OUT OF RANGE'}; coordinate SSIM ${rerun.mediaSummary.allCoordinateFramesMatch ? 'all ≥0.95' : 'FAIL'}.</p>
    <p>Source hashes unchanged: <b>${rerun.integrity.currentSourceHashesUnchanged}</b>. Production DB unchanged: <b>${rerun.integrity.productionDbUnchangedDuringRun}</b>; current matches run end: <b>${rerun.integrity.productionDbStillMatchesRunEnd}</b>.</p>
    <p><code>${rerun.integrity.productionDbSha256Before}</code></p>
  </section>

  <section class="card">
    <h2>Evidence links</h2>
    <div class="links">
      <a href="${rerunRel}/before-after.json">before-after.json</a>
      <a href="${rerunRel}/before-after.csv">before-after.csv</a>
      <a href="${rerunRel}/fix-acceptance-replay.json">fix-acceptance-replay.json</a>
      <a href="${rerunRel}/comparison.json">comparison.json</a>
      <a href="${rerunRel}/network-calls.json">network-calls.json</a>
      <a href="${rerunRel}/stage-observations.json">stage-observations.json</a>
      <a href="${rerunRel}/readback.json">readback.json</a>
      <a href="${rerunRel}/provider-usage.json">provider-usage.json</a>
      <a href="${rerunRel}/generation-snapshot.json">generation-snapshot.json</a>
      <a href="${rerunRel}/sanitization.json">sanitization.json</a>
      <a href="${rerunRel}/authorization.md">authorization.md</a>
      <a href="${rerunRel}/html-smoke.json">html-smoke.json</a>
      <a href="${rerunRel}/html-smoke.png">html-smoke.png</a>
      <a href="report.md">report.md</a>
      <a href="metrics.md">metrics.md</a>
    </div>
  </section>
</main>
</body>
</html>
`;

fs.writeFileSync(path.join(evidenceRoot, 'index.html'), html.replace(/[ \t]+$/gm, ''), 'utf8');

console.log(JSON.stringify({
  baselineRunId,
  rerunId,
  baselineCompleted: baseline.samples.filter(sample => sample.status === 'complete').length,
  rerunCompleted: rerun.samples.filter(sample => sample.status === 'complete').length,
  rerunHumanMae,
  previews: rerun.mediaSummary.previewCount,
  htmlVideos: (html.match(/<video\b/g) ?? []).length,
  outputs: [
    path.join(evidenceRoot, 'report.md'),
    path.join(evidenceRoot, 'metrics.md'),
    path.join(evidenceRoot, 'index.html'),
    path.join(rerunRoot, 'before-after.json'),
    path.join(rerunRoot, 'before-after.csv'),
  ],
}, null, 2));
