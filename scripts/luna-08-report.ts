import fs from 'node:fs';
import path from 'node:path';

interface RangeUs {
  startUs: number;
  endUs: number;
}

interface Metric {
  inSignedErrorSec: number;
  outSignedErrorSec: number;
  inAbsoluteErrorSec: number;
  outAbsoluteErrorSec: number;
  endpointMeanAbsoluteErrorSec: number;
  headResidueSec: number;
  tailResidueSec: number;
  falseHeadTrimSec: number;
  falseTailTrimSec: number;
}

interface ComparisonSample {
  sampleId: string;
  route: string | null;
  status: string;
  voiceType: string | null;
  pendingReasons: string[];
  warnings: string[];
  failure: unknown;
  source: {
    path: string;
    sha256: string;
    videoDurationUs: number;
    visualAnalysisDurationUs: number | null;
    asrMediaDurationUs: number | null;
    asrMinusVideoDurationUs: number | null;
  };
  visualObservation: {
    durationUs: number;
    summary: string;
    speechObservation: { onCamera: string; reason: string } | null;
    action: Record<string, unknown> | null;
    qualityIssues: string[];
  } | null;
  asr: {
    status: string;
    mediaDurationUs: number;
    transcript: { text: string; words: Array<{ text: string; startUs: number; endUs: number }> };
    transcriptSha256: string;
  } | null;
  asrComparison: {
    statusChanged: boolean;
    textEqual: boolean;
    textContentEqual: boolean;
    wordsEqual: boolean;
  } | null;
  ranges: {
    defaultTrim: RangeUs;
    coarse: RangeUs | null;
    reviewed: RangeUs | null;
    exact: RangeUs | null;
    render: RangeUs | null;
  };
  priorRanges: {
    defaultTrim: RangeUs;
    coarse: RangeUs;
    reviewed: RangeUs | null;
    exact: RangeUs;
    render: RangeUs;
  };
  humanReference: {
    inUs: number;
    outUs: number;
    recordId: string;
    savedAt: string;
  } | null;
  metrics: Record<string, Metric | null> | null;
  priorMetricsAgainstHuman: Record<string, Metric> | null;
  actualVersusPriorExact: { startDeltaUs: number; endDeltaUs: number } | null;
  fullOutputFrames: number | null;
  conflicts: string[];
  corrections: Array<{ type: string; message: string }>;
  manualAdjustmentNeed: string;
  severeFailure: string | null;
}

interface Comparison {
  runId: string;
  runState: string;
  runErrors: Array<{ stage: string; phase?: string; message: string }>;
  provider: { providerId: string; providerName: string; model: string; executionScope: string };
  destinations: {
    model: { localEndpoint: string | null; upstream: { apiBase: string | null } };
    asr: { endpoint: string | null; configuredProvider: { resourceId: string; model: string } | null };
    cos: { domain: string | null; signHost: string | null };
  };
  speechService: { configured: boolean; identity: Record<string, unknown> };
  calls: {
    recorded: {
      modelHttpAttempts: number;
      modelLogicalInvocations: number;
      excessModelHttpAttempts: number;
      lunaStageInvocations: number;
      asrHttpAttempts: number;
      excessAsrHttpAttempts: number;
      asrStatusCounts: Record<string, number>;
      usageEventRows: number;
      usageLedgerRows: number;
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
      byEndpoint: Record<string, number>;
      responseModels: string[];
      modelDurationMs: { count: number; min: number | null; max: number | null; total: number };
      asrDurationMs: { count: number; min: number | null; max: number | null; total: number };
      modelUsage: Record<string, number>;
    };
  };
  integrity: {
    runSourceHashesBeforeUnchanged: boolean;
    runSourceHashesAfterUnchanged: boolean;
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbSha256Before: string;
    productionDbSha256After: string;
    productionDbSha256Current: string;
    productionDbStillMatchesRunEnd: boolean;
  };
  mediaVerification: Array<{
    sampleId: string;
    kind: 'exact' | 'render';
    range: RangeUs;
    file: string;
    sha256: string;
    exists: boolean;
    hashMatches: boolean;
    videoDurationUs: number | null;
    formatDurationUs: number | null;
    audioDurationUs: number | null;
    expectedVideoDurationUs: number;
    videoDurationDeltaUs: number | null;
    videoDurationWithinOneFrame: boolean;
    decodePassedNow: boolean;
    coordinateFrameSsim: number | null;
    coordinateFramePassed: boolean;
  }>;
  mediaSummary: {
    previewCount: number;
    allExist: boolean;
    allHashesMatch: boolean;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
  };
  samples: ComparisonSample[];
  interpretationLimits: string[];
}

const root = path.resolve(
  process.env.LUNA08_EVIDENCE_DIR ?? 'docs/verification/luna-08-real-material-validation',
);
const acceptedRunId = process.env.LUNA08_ACCEPTED_RUN_ID ?? 'luna08-20261117-07';
const acceptedRunRel = `real-run/authorized-${acceptedRunId}`;
const acceptedRunPath = path.join(root, acceptedRunRel);
const replay = JSON.parse(fs.readFileSync(path.join(root, 'replay/results.json'), 'utf8')) as {
  generatedAt: string;
  samples: Array<{
    sampleId: string;
    route: string;
    reviewedRangeUs: RangeUs | null;
    finalRangeUs: RangeUs;
    renderRangeUs: RangeUs;
    fullOutputFrames: number;
    warnings: string[];
  }>;
  rows: Array<{
    sampleId: string;
    humanReference: { inUs: number; outUs: number } | null;
    metrics: Record<string, Metric> | null;
  }>;
};
const freeze = JSON.parse(fs.readFileSync(path.join(root, 'frozen/freeze-summary.json'), 'utf8')) as {
  originalMedia: { count: number; bytesHashed: number; allStatsMatched: boolean; allUnchangedDuringHash: boolean };
  asr: { samplesWithMatchingCache: number; totalMatchingCaches: number };
  prompts: { artifactsHashed: number; stageArtifactsHashed: number };
  frames: Record<string, { checked: number; matched: number; mismatched: number; missing: number }>;
  humanReferences: { count: number; entries: Array<{ sampleId: string; inSec: number; outSec: number; recordId: string }> };
};
const historicalMedia = JSON.parse(fs.readFileSync(path.join(root, 'media-verification.json'), 'utf8')) as {
  sources: Array<{ sampleId: string; fullDecodePassed: boolean; sha256Unchanged: boolean; statUnchanged: boolean }>;
  previews: Array<{
    sampleId: string;
    name: string;
    evidencePath: string;
    rangeSec: [number, number] | null;
    fullDecodePassed: boolean;
    copiedSha256: string;
  }>;
  summary: { allSourcesValid: boolean; allPreviewsCopied: boolean; previewCount: number };
};
const annotation = JSON.parse(fs.readFileSync(path.join(root, 'annotation/missing-labels.json'), 'utf8')) as {
  humanLabelCount: number;
  items: Array<{ sampleId: string; label: string; requirement: string; candidatePointers: Array<{ path: string | null }> }>;
};
const blocked = fs.readFileSync(path.join(root, 'real-run/blocked.txt'), 'utf8');
const comparison = JSON.parse(fs.readFileSync(
  path.join(acceptedRunPath, 'comparison.json'),
  'utf8',
)) as Comparison;
const acceptanceSummary = JSON.parse(fs.readFileSync(
  path.join(acceptedRunPath, 'comparison-summary.json'),
  'utf8',
)) as {
  actualHumanExactMae: number;
  priorHumanExactMae: number;
  completedBoundaries: number;
  modelCalls: number;
  asrCalls: number;
  modelCostMicros: number;
};

const sec = (us: number | null | undefined) => us === null || us === undefined
  ? '—' : (us / 1_000_000).toFixed(3);
const signed = (value: number | null | undefined) => value === null || value === undefined
  ? '—' : `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
const fixed = (value: number | null | undefined, digits = 3) => value === null || value === undefined
  ? '—' : value.toFixed(digits);
const escapeHtml = (value: unknown) => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');
const rangeText = (range: RangeUs | null | undefined, digits = 2) => range
  ? `${(range.startUs / 1_000_000).toFixed(digits)}–${(range.endUs / 1_000_000).toFixed(digits)}`
  : '未生成';
const rangeWithSeconds = (range: RangeUs | null | undefined, digits = 2) => range
  ? `${rangeText(range, digits)}s` : '未生成';
const humanText = (range: { inUs: number; outUs: number } | null | undefined, digits = 2) => range
  ? `${(range.inUs / 1_000_000).toFixed(digits)}–${(range.outUs / 1_000_000).toFixed(digits)}`
  : '缺';
const metricValue = (metric: Metric | null | undefined) => metric
  ? metric.endpointMeanAbsoluteErrorSec.toFixed(4) : '—';
const statusLabel: Record<string, string> = {
  complete: '自动完成',
  needs_evidence: '证据不足',
  failed: '失败',
};
const conflictLabel: Record<string, string> = {
  'voice=yes but visual observation says no on-camera speech': '口播标签为是，但视觉观察未看到对镜说话',
  'voice=no but visual observation says on-camera speech': '口播标签为否，但视觉观察看到对镜说话',
  'voice=no but ASR found speech; whether it is off-camera/background is unverified without listening':
    '非口播标签下 ASR 检出人声；是否画外/背景需人耳确认',
  'voice=yes but ASR reported no speech': '口播标签为是，但 ASR 未检出人声',
  'full-clip visual action says continuous from 0s, but endpoint review found a later formal start':
    '全片视觉动作称从 0s 连续，但端点复核找到更晚的正式起点',
  'coarse visual stage returned uncertain; no candidate range or endpoint calls were generated':
    '视觉粗定位明确返回 uncertain，未生成候选范围，也未调用端点复核',
};
const manualAdjustmentLabel: Record<string, string> = {
  required_missing_automatic_evidence: '需要人工设置：自动证据缺失',
  required_to_reproduce_saved_human_range_without_an_established_tolerance:
    '需人工调整才能复现保存人工范围；尚无人工可接受容差',
  undetermined_no_human_reference: '无法判定：缺人工参考',
};
const sampleById = new Map(comparison.samples.map(sample => [sample.sampleId, sample]));
const replayRowBySample = new Map(replay.rows.map(row => [row.sampleId, row]));
const previewBySample = new Map<string, Comparison['mediaVerification']>();
for (const preview of comparison.mediaVerification) {
  const list = previewBySample.get(preview.sampleId) ?? [];
  list.push(preview);
  previewBySample.set(preview.sampleId, list);
}
const historicalBySample = new Map<string, typeof historicalMedia.previews>();
for (const preview of historicalMedia.previews) {
  const list = historicalBySample.get(preview.sampleId) ?? [];
  list.push(preview);
  historicalBySample.set(preview.sampleId, list);
}
const historicalLabels: Record<string, string> = {
  'preview-coarse': '历史粗定位',
  'preview-refined': '历史密集复核',
  'preview-trim': '历史复核后内缩',
  'preview-speech': '历史 ASR 范围',
  'preview-manual': '人工参考（只评分）',
};

const actualTableRows = comparison.samples.map(sample => `
  <tr>
    <td>${sample.sampleId}</td>
    <td>${escapeHtml(sample.route ?? '—')}</td>
    <td class="${sample.status === 'complete' ? '' : 'bad-text'}">${escapeHtml(statusLabel[sample.status] ?? sample.status)}</td>
    <td>${rangeText(sample.ranges.exact, 3)}</td>
    <td>${rangeText(sample.ranges.render, 3)}</td>
    <td>${sample.fullOutputFrames ?? '—'}</td>
    <td>${rangeText(sample.priorRanges.exact, 2)}</td>
    <td>${sample.humanReference ? `${sec(sample.humanReference.inUs)}–${sec(sample.humanReference.outUs)}` : '缺'}</td>
    <td>${sample.metrics?.exact ? `${signed(sample.metrics.exact.inSignedErrorSec)} / ${signed(sample.metrics.exact.outSignedErrorSec)}` : '—'}</td>
  </tr>`).join('');

const actualCards = comparison.samples.map(sample => {
  const previews = (previewBySample.get(sample.sampleId) ?? []).map(preview => `
    <figure>
      <figcaption>${preview.kind === 'exact' ? '真实精确决策' : '真实 25 fps 渲染'} · ${rangeText(preview.range, 3)}s
        · ${preview.decodePassedNow ? '完整解码通过' : '解码失败'}
        · 首帧 SSIM ${fixed(preview.coordinateFrameSsim, 4)}
      </figcaption>
      <video controls preload="metadata" src="${escapeHtml(`${acceptedRunRel}/${preview.file}`)}"></video>
    </figure>`).join('');
  const human = sample.humanReference;
  const exactMetric = sample.metrics?.exact;
  const renderMetric = sample.metrics?.render;
  const humanBlock = human ? `
    <div class="split">
      <div><b>人工参考</b><br>${sec(human.inUs)}–${sec(human.outUs)}s</div>
      <div><b>真实精确误差</b><br>入 ${signed(exactMetric?.inSignedErrorSec)}s · 出 ${signed(exactMetric?.outSignedErrorSec)}s</div>
      <div><b>真实残留</b><br>头 ${fixed(exactMetric?.headResidueSec)}s · 尾 ${fixed(exactMetric?.tailResidueSec)}s</div>
      <div><b>真实误裁</b><br>头 ${fixed(exactMetric?.falseHeadTrimSec)}s · 尾 ${fixed(exactMetric?.falseTailTrimSec)}s</div>
    </div>` : '';
  const conflictBlock = sample.conflicts.length ? `
    <div class="warning-box"><b>识别/观察冲突</b><ul>${sample.conflicts.map(item =>
      `<li>${escapeHtml(conflictLabel[item] ?? item)}</li>`).join('')}</ul></div>` : '';
  const correctionBlock = sample.corrections.length ? `
    <div class="warning-box"><b>程序修正</b><ul>${sample.corrections.map(item =>
      `<li>${escapeHtml(item.type)}: ${escapeHtml(item.message)}</li>`).join('')}</ul></div>` : '';
  const failureBlock = sample.status === 'complete' ? '' : `
    <div class="failure-box">
      <b>没有生成自动有效片段。</b>
      <p>${escapeHtml(sample.pendingReasons.join('；') || '状态失败，需人工设置')}</p>
    </div>`;
  return `
  <section class="card ${sample.status === 'complete' ? '' : 'card-failed'}">
    <div class="card-head">
      <h2>${sample.sampleId}</h2>
      <span class="route">${escapeHtml(sample.route ?? '—')} · ${escapeHtml(statusLabel[sample.status] ?? sample.status)}</span>
    </div>
    <div class="numbers">
      <div><small>真实精确决策</small><b>${rangeWithSeconds(sample.ranges.exact, 3)}</b></div>
      <div><small>真实渲染范围</small><b>${rangeWithSeconds(sample.ranges.render, 3)}</b></div>
      <div><small>完整输出帧</small><b>${sample.fullOutputFrames ?? '—'}</b></div>
      <div><small>原历史精确</small><b>${rangeWithSeconds(sample.priorRanges.exact, 2)}</b></div>
    </div>
    ${humanBlock}
    ${renderMetric ? `<p class="fine">渲染相对人工：入 ${signed(renderMetric.inSignedErrorSec)}s，出 ${signed(renderMetric.outSignedErrorSec)}s，端点 MAE ${renderMetric.endpointMeanAbsoluteErrorSec.toFixed(4)}s。</p>` : ''}
    <div class="content-block">
      <p><b>视觉观察：</b>${escapeHtml(sample.visualObservation?.summary ?? '无')}</p>
      <p><b>口播/声音：</b>${sample.asr
        ? `${escapeHtml(sample.asr.status)} · ${escapeHtml(sample.asr.transcript.text || '（无人声）')}`
        : '没有 ASR 结果'}</p>
      <p><b>人工调整判断：</b>${escapeHtml(manualAdjustmentLabel[sample.manualAdjustmentNeed] ?? sample.manualAdjustmentNeed)}</p>
    </div>
    ${failureBlock}
    ${conflictBlock}
    ${correctionBlock}
    ${previews ? `<div class="previews">${previews}</div>` : ''}
  </section>`;
}).join('');

const historicalCards = replay.samples.map(sample => {
  const row = replayRowBySample.get(sample.sampleId);
  const human = row?.humanReference;
  const finalMetric = row?.metrics?.final;
  const previews = (historicalBySample.get(sample.sampleId) ?? []).map(preview => `
    <figure>
      <figcaption>${escapeHtml(historicalLabels[preview.name] ?? preview.name)}
        ${preview.rangeSec ? ` · ${preview.rangeSec[0].toFixed(2)}–${preview.rangeSec[1].toFixed(2)}s` : ''}
      </figcaption>
      <video controls preload="metadata" src="${escapeHtml(`media/${sample.sampleId}/${preview.name}.mp4`)}"></video>
    </figure>`).join('');
  return `
  <section class="card historical">
    <div class="card-head">
      <h2>${sample.sampleId}</h2>
      <span class="route">历史固定回放 · ${escapeHtml(sample.route)}</span>
    </div>
    <div class="numbers">
      <div><small>历史精确决策</small><b>${rangeText(sample.finalRangeUs, 2)}s</b></div>
      <div><small>历史渲染范围</small><b>${rangeText(sample.renderRangeUs, 2)}s</b></div>
      <div><small>历史完整帧</small><b>${sample.fullOutputFrames}</b></div>
      <div><small>人工参考</small><b>${human ? `${sec(human.inUs)}–${sec(human.outUs)}s` : '缺'}</b></div>
    </div>
    ${human && finalMetric ? `<p class="fine">历史精确相对人工：入 ${signed(finalMetric.inSignedErrorSec)}s，出 ${signed(finalMetric.outSignedErrorSec)}s；头/尾误裁 ${fixed(finalMetric.falseHeadTrimSec)} / ${fixed(finalMetric.falseTailTrimSec)}s。</p>` : ''}
    <div class="previews">${previews}</div>
  </section>`;
}).join('');

const humanComparisonRows = comparison.samples.filter(sample => sample.humanReference).map(sample => {
  const actual = sample.metrics;
  const prior = sample.priorMetricsAgainstHuman;
  return `| ${sample.sampleId} | ${humanText(sample.humanReference, 2)} | ${metricValue(prior?.defaultTrim)} | ${metricValue(prior?.coarse)} | ${metricValue(prior?.reviewed)} | ${metricValue(prior?.final)} | ${metricValue(actual?.coarse)} | ${metricValue(actual?.reviewed)} | ${metricValue(actual?.exact)} | ${metricValue(actual?.render)} | ${signed(actual?.exact?.inSignedErrorSec)} / ${signed(actual?.exact?.outSignedErrorSec)} | ${fixed(actual?.exact?.headResidueSec)} / ${fixed(actual?.exact?.tailResidueSec)} | ${fixed(actual?.exact?.falseHeadTrimSec)} / ${fixed(actual?.exact?.falseTailTrimSec)} |`;
}).join('\n');

const allSampleRangeRows = comparison.samples.map(sample =>
  `| ${sample.sampleId} | ${escapeHtml(sample.route ?? '—')} | ${escapeHtml(statusLabel[sample.status] ?? sample.status)} | ${rangeText(sample.ranges.coarse, 3)} | ${rangeText(sample.ranges.reviewed, 3)} | ${rangeText(sample.ranges.exact, 3)} | ${rangeText(sample.ranges.render, 3)} | ${sample.fullOutputFrames ?? '—'} | ${rangeText(sample.priorRanges.exact, 2)} | ${sample.actualVersusPriorExact ? `${signed(sample.actualVersusPriorExact.startDeltaUs / 1_000_000)} / ${signed(sample.actualVersusPriorExact.endDeltaUs / 1_000_000)}` : '—'} |`).join('\n');

const conflictsMarkdown = comparison.samples.filter(sample => sample.conflicts.length).map(sample =>
  `- **${sample.sampleId}**：${sample.conflicts.map(item => conflictLabel[item] ?? item).join('；')}`).join('\n');
const correctionsMarkdown = comparison.samples.filter(sample => sample.corrections.length).map(sample =>
  `- **${sample.sampleId}**：${sample.corrections.map(item => `${item.type} — ${item.message}`).join('；')}`).join('\n');
const durationConflicts = comparison.samples.filter(sample =>
  sample.source.asrMinusVideoDurationUs !== null && Math.abs(sample.source.asrMinusVideoDurationUs) > 50_000)
  .map(sample => `- ${sample.sampleId}：Luna 视频流 ${(sample.source.videoDurationUs / 1_000_000).toFixed(6)}s；ASR/画面分析容器 ${(sample.source.asrMediaDurationUs! / 1_000_000).toFixed(6)}s；差 ${signed(sample.source.asrMinusVideoDurationUs! / 1_000_000)}s。`)
  .join('\n');
const stageTimingRows = Object.entries(comparison.calls.recorded.stageTiming).map(([stage, timing]) =>
  `| ${stage} | ${timing.invocations} | ${timing.completed} | ${timing.failed} | ${(timing.totalMs / 1000).toFixed(1)} | ${(timing.maxMs / 1000).toFixed(1)} |`).join('\n');

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Luna 08 · 真实素材验收</title>
<style>
:root{color-scheme:light;--ink:#17201d;--muted:#65716c;--line:#d8dfdb;--paper:#f5f7f4;--card:#fff;--ok:#0b6b48;--warn:#9a5b00;--bad:#a02a2a}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 ui-sans-serif,"Microsoft YaHei",sans-serif}
header{padding:42px clamp(18px,5vw,72px) 28px;background:linear-gradient(135deg,#102f27,#183f34 55%,#69542e);color:#f6fbf8}
header h1{font-size:clamp(30px,5vw,55px);line-height:1.04;margin:0 0 12px;letter-spacing:-.035em}header p{max-width:980px;color:#d7e6df}
.badges{display:flex;gap:10px;flex-wrap:wrap;margin-top:20px}.badge{padding:7px 11px;border-radius:999px;border:1px solid #ffffff50;font-weight:700;font-size:12px}
.badge.ok{background:#d6f3e6;color:#084b35}.badge.bad{background:#ffe0dc;color:#8a1f1f}.badge.warn{background:#fff0c9;color:#714300}
main{max-width:1380px;margin:auto;padding:28px clamp(18px,4vw,48px) 70px}.notice{background:#fff4d5;border:1px solid #e7c775;border-left:7px solid #b37400;padding:16px 18px;border-radius:8px;margin:0 0 22px}
.danger{background:#fff2f0;border-color:#e7b8b1;border-left-color:var(--bad)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:18px}.panel,.card{background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:0 9px 30px #173c2c0a}
.panel{padding:20px}.panel h2{margin-top:0}.metric{font-size:30px;font-weight:800;letter-spacing:-.03em}.muted{color:var(--muted)}code{background:#eef2ef;padding:2px 5px;border-radius:4px;word-break:break-all}
table{border-collapse:collapse;width:100%;background:#fff;border:1px solid var(--line);border-radius:10px;overflow:hidden}th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#e9efeb;font-size:12px;text-transform:uppercase;letter-spacing:.04em}tr:last-child td{border-bottom:0}
.table-wrap{overflow:auto}.bad-text{color:var(--bad);font-weight:800}.card{overflow:hidden;align-self:start}.card-failed{border:2px solid var(--bad)}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:18px 20px 8px}.card-head h2{margin:0;font-size:30px}.route{font:12px ui-monospace,monospace;color:var(--muted);background:#edf2ef;padding:5px 8px;border-radius:5px;text-align:right}
.numbers,.split{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.numbers div,.split div{background:#fff;padding:11px 13px;min-width:0}.numbers small{display:block;color:var(--muted)}.numbers b{font-size:17px}
.missing,.failure-box{color:var(--bad);font-weight:700;padding:14px 20px;background:#fff2f0}.failure-box p{margin:.4em 0 0;font-weight:500}.warning-box{margin:14px 20px;padding:12px 15px;background:#fff7e8;border:1px solid #e9c886;border-radius:8px}.warning-box ul{margin:.4em 0 0;padding-left:1.3em}
.fine,.content-block{padding:0 20px;color:var(--muted);font-size:13px}.content-block p{margin:.45em 0}.previews{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;padding:18px 20px 22px}figure{margin:0}figcaption{font-size:12px;color:var(--muted);margin-bottom:6px}video{width:100%;max-height:310px;background:#111;border-radius:8px}
.section{margin-top:34px}.section h2{font-size:26px;letter-spacing:-.02em}.links{display:flex;gap:10px;flex-wrap:wrap}.links a{color:#0b5a40;background:#e3f0e8;padding:8px 11px;border-radius:7px;text-decoration:none;border:1px solid #c8ded2}.historical{opacity:.94}
pre{white-space:pre-wrap;background:#16221e;color:#e5f3ec;padding:17px;border-radius:9px;overflow:auto}
@media(max-width:720px){.numbers,.split{grid-template-columns:1fr 1fr}.card-head{align-items:flex-start;flex-direction:column}header{padding-top:28px}}
</style>
</head>
<body>
<header>
  <h1>Luna 08 · 真实素材验收</h1>
  <p>授权后的真实 Luna/Volc ASR 隔离运行，以及历史固定回放、人工参考和失败证据。真实调用成功不等于切点验收通过：S03 没有自动结果，S02 相对旧人工参考出现 0.800 秒头部误裁。</p>
  <div class="badges">
    <span class="badge ok">工程回放 PASS</span>
    <span class="badge ok">真实 Luna 17 / 17 HTTP 200</span>
    <span class="badge ok">真实 ASR 7 / 7 HTTP 200</span>
    <span class="badge warn">自动边界 6 / 7</span>
    <span class="badge warn">真实效果 PARTIAL / UNRESOLVED</span>
    <span class="badge bad">S03 NEEDS EVIDENCE</span>
    <span class="badge bad">S02 头部误裁 0.800s</span>
    <span class="badge ok">原片 / 生产库未变</span>
  </div>
</header>
<main>
  <div class="notice danger"><b>结论边界：</b>真实运行完成 ${acceptanceSummary.modelCalls} 次模型调用和 ${acceptanceSummary.asrCalls} 次 ASR 调用，但只完成 ${acceptanceSummary.completedBoundaries}/7 条自动边界。S01/S02 的真实精确端点 MAE 从历史 ${acceptanceSummary.priorHumanExactMae.toFixed(4)} 增至 ${acceptanceSummary.actualHumanExactMae.toFixed(4)} 秒；S03 粗定位为 <code>uncertain</code>；S04–S07 没有人工边界真值。不能把这次运行宣称为默认策略已通过。</div>

  <div class="grid">
    <div class="panel"><h2>真实调用</h2><div class="metric">${acceptanceSummary.modelCalls} + ${acceptanceSummary.asrCalls}</div><p class="muted">Luna + Volc ASR，均为 HTTP 200；模型重试 0，ASR 重试 0。</p></div>
    <div class="panel"><h2>自动边界</h2><div class="metric">${acceptanceSummary.completedBoundaries} / 7</div><p class="muted">S03 模型粗定位明确返回 uncertain，未伪造范围或端点。</p></div>
    <div class="panel"><h2>真实片段</h2><div class="metric">${comparison.mediaSummary.previewCount}</div><p class="muted">全部哈希一致、完整解码、视频流时长在一帧内、首帧坐标 SSIM 通过。</p></div>
    <div class="panel"><h2>记录成本</h2><div class="metric">${(comparison.calls.recorded.modelCostMicros / 1_000_000).toFixed(2)}</div><p class="muted">usage ledger 的 0.34 “计费单位”；账本没有编码币种。ASR 成本未记录。</p></div>
  </div>

  <section class="section">
    <h2>真实运行结果</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>样本</th><th>分流</th><th>状态</th><th>真实精确 s</th><th>真实渲染 s</th><th>帧</th><th>历史精确 s</th><th>人工参考 s</th><th>入/出误差 s</th></tr></thead>
      <tbody>${actualTableRows}</tbody>
    </table></div>
    <p class="fine">真实调用：<code>${escapeHtml(comparison.provider.providerId)} / ${escapeHtml(comparison.provider.model)} / ${escapeHtml(comparison.provider.executionScope)}</code>，本地端点 <code>${escapeHtml(comparison.destinations.model.localEndpoint ?? '—')}</code>，LiteLLM 上游 <code>${escapeHtml(comparison.destinations.model.upstream.apiBase ?? '—')}</code>。ASR：<code>${escapeHtml(comparison.destinations.asr.endpoint ?? '—')}</code>，Resource-Id <code>${escapeHtml(comparison.destinations.asr.configuredProvider?.resourceId ?? '—')}</code>，模型 <code>${escapeHtml(comparison.destinations.asr.configuredProvider?.model ?? '—')}</code>。</p>
  </section>

  <section class="section"><h2>真实逐条结果</h2><div class="grid">${actualCards}</div></section>

  <section class="section">
    <h2>有保存人工参考的误差</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>样本</th><th>人工</th><th>旧基线 MAE</th><th>旧粗定位 MAE</th><th>旧复核 MAE</th><th>旧内缩 MAE</th><th>新粗定位 MAE</th><th>新复核 MAE</th><th>新精确 MAE</th><th>新渲染 MAE</th><th>新入/出误差</th><th>新头/尾残留</th><th>新头/尾误裁</th></tr></thead>
      <tbody>${humanComparisonRows}</tbody>
    </table></div>
    <p class="fine">S01/S02 四个端点平均精确 MAE：旧 <b>${acceptanceSummary.priorHumanExactMae.toFixed(4)}s</b>，真实 <b>${acceptanceSummary.actualHumanExactMae.toFixed(4)}s</b>。两值都来自同样的两条旧人工范围，且一秒规则是在看过后提出的，不是独立留出测试，不能外推普遍精度。</p>
  </section>

  <section class="section">
    <h2>调用、耗时与重试</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>阶段</th><th>逻辑调用</th><th>完成</th><th>失败</th><th>累计耗时 s</th><th>最长 s</th></tr></thead>
      <tbody>${stageTimingRows}</tbody>
    </table></div>
    <p class="fine">网络层实际：Luna POST 17（${comparison.calls.network.modelDurationMs.min}–${comparison.calls.network.modelDurationMs.max} ms，总 ${(comparison.calls.network.modelDurationMs.total / 1000).toFixed(3)}s）；ASR POST 7（${comparison.calls.network.asrDurationMs.min}–${comparison.calls.network.asrDurationMs.max} ms，总 ${(comparison.calls.network.asrDurationMs.total / 1000).toFixed(3)}s）；COS 648 次（288 次 GET 206、180 次 GET 404、180 次 PUT 200）；健康检查 18 次。模型返回身份全部为 <code>${comparison.calls.network.responseModels.map(escapeHtml).join(', ')}</code>。Token：输入 ${comparison.calls.network.modelUsage.prompt_tokens ?? '—'}，输出 ${comparison.calls.network.modelUsage.completion_tokens ?? '—'}。</p>
  </section>

  <section class="section">
    <h2>冲突与失败</h2>
    <div class="panel">
      <p class="bad-text"><b>S03：Luna 粗定位明确返回 uncertain。</b>模型看见门框遮挡的建立段和末端仍持续推进，但拒绝给出内部候选范围；因此没有入/出点复核，也没有片段。这是保守失败，不是伪造成功。</p>
      <p><b>S02：</b>真实入点 1.800s，保存人工 1.000s；头部误裁 0.800s。出点 6.500s，人工 6.600s，尾部误裁 0.100s。</p>
      <p><b>S01：</b>真实出点 6.703s，人工 7.040s；尾部误裁 0.337s。模型原始返回把数值型充分裁切标成 <code>keep_edge</code>，解析器保留了原始响应并纠正为裁切。</p>
      <p><b>机器观察：</b>${escapeHtml(conflictsMarkdown || '无')}</p>
      <p><b>程序修正：</b>${escapeHtml(correctionsMarkdown || '无')}</p>
      <p><b>时长差异：</b>S02/S03/S04 的 ASR/全片画面分析使用容器（含更长音轨）时长，Luna 使用视频流时长。边界由视频流证据决定，ASR 词时间没有越过视频末尾；但这仍是观察口径不一致。</p>
    </div>
  </section>

  <section class="section">
    <h2>媒体与哈希完整性</h2>
    <div class="panel">
      <p>冻结输入 ${freeze.originalMedia.count} 条、${(freeze.originalMedia.bytesHashed / 1024 / 1024).toFixed(1)} MiB；历史抽帧复核粗定位 ${freeze.frames.coarse.matched}/${freeze.frames.coarse.checked}，密集复核 ${freeze.frames.dense.matched}/${freeze.frames.dense.checked}；人工参考仍只有 ${freeze.humanReferences.count} 条。</p>
      <p>真实片段 ${comparison.mediaSummary.previewCount} 个：存在 ${comparison.mediaSummary.allExist ? '全部通过' : '有缺失'}；哈希 ${comparison.mediaSummary.allHashesMatch ? '全部一致' : '有不一致'}；完整解码 ${comparison.mediaSummary.allDecodeNow ? '全部通过' : '有失败'}；视频流时长 ${comparison.mediaSummary.allVideoDurationsWithinOneFrame ? '全部在一帧内' : '有超出'}；首帧坐标 SSIM ${comparison.mediaSummary.allCoordinateFramesMatch ? '全部 ≥ 0.95' : '有失败'}。</p>
      <p>七条原片运行前、运行后和当前复核哈希均未变。生产 DB 主库运行前后 SHA-256 均为 <code>${comparison.integrity.productionDbSha256Before}</code>；当前仍与运行结束相同：<b>${comparison.integrity.productionDbStillMatchesRunEnd}</b>。WAL 为 0 字节；SHM 内容哈希相同、mtime 变化。</p>
    </div>
  </section>

  <section class="section">
    <h2>历史固定回放（保留）</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>样本</th><th>分流</th><th>历史精确 s</th><th>历史渲染 s</th><th>历史帧</th><th>人工</th></tr></thead>
      <tbody>${replay.samples.map(sample => `<tr><td>${sample.sampleId}</td><td>${escapeHtml(sample.route)}</td><td>${rangeText(sample.finalRangeUs, 2)}</td><td>${rangeText(sample.renderRangeUs, 2)}</td><td>${sample.fullOutputFrames}</td><td>${replayRowBySample.get(sample.sampleId)?.humanReference ? '有（旧）' : '缺'}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="grid" style="margin-top:18px">${historicalCards}</div>
  </section>

  <section class="section">
    <h2>仍缺的人工证据</h2>
    <div class="panel">
      <p>N01–N10 的人类标签数：<b>${annotation.humanLabelCount}</b>。S03–S07 没有人工边界；S05–S07 没有人工听看签认。</p>
      <p>虽然 S05/S06/S07 的 ASR 与“对镜说话”视觉观察一致，ASR 本身不能证明正式台词完整或被清洗的话术一定正确。必须由人听看。</p>
      <p>${annotation.items.map(item => `<b>${item.sampleId}</b> ${escapeHtml(item.label)}`).join(' · ')}</p>
    </div>
  </section>

  <section class="section">
    <h2>证据入口</h2>
    <div class="links">
      <a href="${acceptedRunRel}/run.json">真实 run.json</a>
      <a href="${acceptedRunRel}/comparison.json">真实对照 JSON</a>
      <a href="${acceptedRunRel}/comparison.csv">真实对照 CSV</a>
      <a href="${acceptedRunRel}/network-calls.json">调用明细</a>
      <a href="${acceptedRunRel}/stage-observations.json">阶段事实</a>
      <a href="${acceptedRunRel}/readback.json">回读</a>
      <a href="${acceptedRunRel}/provider-usage.json">用量账本</a>
      <a href="${acceptedRunRel}/generation-snapshot.json">生成快照</a>
      <a href="verification/real-run-checks.txt">真实运行校验</a>
      <a href="report.md">验收报告</a>
      <a href="replay/results.json">历史回放</a>
      <a href="frozen/references.frozen.json">人工参考冻结</a>
      <a href="annotation/missing-labels.csv">N01–N10 标注包</a>
    </div>
  </section>

  <section class="section">
    <h2>历史阻断原文（已被本次授权运行取代）</h2>
    <pre>${escapeHtml(blocked)}</pre>
  </section>
</main>
</body>
</html>
`;
fs.writeFileSync(path.join(root, 'index.html'), html.replace(/[ \t]+$/gm, ''), 'utf8');

const historicalRangeRows = replay.samples.map(sample => {
  const row = replayRowBySample.get(sample.sampleId);
  return `| ${sample.sampleId} | ${sample.route} | ${rangeText(sample.finalRangeUs, 2)} | ${rangeText(sample.renderRangeUs, 2)} | ${sample.fullOutputFrames} | ${row?.humanReference ? `${sec(row.humanReference.inUs)}–${sec(row.humanReference.outUs)}` : '缺'} |`;
}).join('\n');

fs.writeFileSync(path.join(root, 'metrics.md'), `# Luna 08 metrics

## Accepted real run

| item | value |
| --- | ---: |
| run | \`${acceptedRunId}\` |
| state | \`${comparison.runState}\` |
| complete automatic boundaries | ${acceptanceSummary.completedBoundaries} / 7 |
| model HTTP attempts | ${comparison.calls.recorded.modelHttpAttempts} |
| ASR HTTP attempts | ${comparison.calls.recorded.asrHttpAttempts} |
| excess model / ASR attempts | ${comparison.calls.recorded.excessModelHttpAttempts} / ${comparison.calls.recorded.excessAsrHttpAttempts} |
| recorded model cost | ${comparison.calls.recorded.modelCostMicros} micros |
| previews | ${comparison.mediaSummary.previewCount} |

## Real ranges

| 样本 | 分流 | 状态 | 真实粗定位 s | 真实复核 s | 真实精确 s | 真实渲染 s | 帧 | 历史精确 s | 历史→真实入/出差 s |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${allSampleRangeRows}

## Human-reference comparison (S01/S02 only)

| 样本 | 人工 s | 旧基线 MAE | 旧粗定位 MAE | 旧复核 MAE | 旧内缩 MAE | 新粗定位 MAE | 新复核 MAE | 新精确 MAE | 新渲染 MAE | 新入/出误差 s | 新头/尾残留 s | 新头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${humanComparisonRows}

真实 S01/S02 精确端点平均 MAE 为 \`${acceptanceSummary.actualHumanExactMae.toFixed(5)}\` 秒；历史同一计算为 \`${acceptanceSummary.priorHumanExactMae.toFixed(4)}\` 秒。真实结果更差。两值都来自两条旧人工范围，不是独立留出评估，不能外推为普遍精度。

## Call timing

| stage | invocations | completed | failed | total s | max s |
| --- | ---: | ---: | ---: | ---: | ---: |
${stageTimingRows}

Luna HTTP POST: ${comparison.calls.network.modelDurationMs.count}，总 ${(comparison.calls.network.modelDurationMs.total / 1000).toFixed(3)}s。ASR HTTP POST: ${comparison.calls.network.asrDurationMs.count}，总 ${(comparison.calls.network.asrDurationMs.total / 1000).toFixed(3)}s。

## Media verification

- preview count: ${comparison.mediaSummary.previewCount}
- all hashes match: ${comparison.mediaSummary.allHashesMatch}
- all full-decoded: ${comparison.mediaSummary.allDecodeNow}
- all video-stream durations within one frame: ${comparison.mediaSummary.allVideoDurationsWithinOneFrame}
- all first-frame coordinate SSIM ≥ 0.95: ${comparison.mediaSummary.allCoordinateFramesMatch}
- source hashes unchanged before/after/current: ${comparison.integrity.currentSourceHashesUnchanged}
- production DB unchanged during run: ${comparison.integrity.productionDbUnchangedDuringRun}

## Historical replay

| 样本 | 分流 | 历史精确 s | 历史渲染 s | 历史帧 | 人工参考 s |
| --- | --- | ---: | ---: | ---: | ---: |
${historicalRangeRows}
`, 'utf8');

const report = `# Luna 08 · 真实 Luna/ASR 隔离验收与人工证据

日期：2026-11-17\\
分支：\`spec/luna-08-real\`\\
基线：\`82bb241\`\\
接受运行：\`${acceptedRunId}\`\\
证据目录：\`docs/verification/luna-08-real-material-validation/${acceptedRunRel}/\`

## 结论

**授权后的真实调用已执行。** 隔离项目使用 provider \`${escapeHtml(comparison.provider.providerId)}\` 和 \`${escapeHtml(comparison.provider.model)}\`，得到 ${comparison.calls.recorded.modelHttpAttempts} 次 Luna HTTP 200；Volc Flash ASR 得到 ${comparison.calls.recorded.asrHttpAttempts} 次 HTTP 200。模型请求重试 ${comparison.calls.recorded.excessModelHttpAttempts} 次，ASR 重试 ${comparison.calls.recorded.excessAsrHttpAttempts} 次。所有返回模型身份为 \`${comparison.calls.network.responseModels.join(', ')}\`。

**自动边界只完成 ${acceptanceSummary.completedBoundaries}/7。** S01 \`${rangeText(sampleById.get('S01')!.ranges.exact, 3)}\`、S02 \`${rangeText(sampleById.get('S02')!.ranges.exact, 3)}\`、S04 \`${rangeText(sampleById.get('S04')!.ranges.exact, 3)}\`、S05 \`${rangeText(sampleById.get('S05')!.ranges.exact, 3)}\`、S06 \`${rangeText(sampleById.get('S06')!.ranges.exact, 3)}\`、S07 \`${rangeText(sampleById.get('S07')!.ranges.exact, 3)}\` 秒。S03 的粗定位明确返回 \`uncertain\`，没有生成端点或片段。

**真实效果没有整体变好。** S01 相对保存人工出点少 \`0.337\` 秒；S02 入点晚 \`0.800\` 秒、出点早 \`0.100\` 秒。两条旧人工参考上的精确端点平均 MAE 从历史 \`${acceptanceSummary.priorHumanExactMae.toFixed(4)}\` 增至真实 \`${acceptanceSummary.actualHumanExactMae.toFixed(5)}\` 秒。S04–S07 没有人工作为真值的边界或听看签认，不能判“通过”。

**不建议以“已验收默认”启用。** 没有发现未解释的网络/供应商崩溃；S03 是模型明确保守失败，S02 的 0.800 秒头部误裁则是可解释但未修正的真实质量反例。二者足以阻止宣称自动切点已普遍可用。人工设置仍是必要兜底。

## 授权、隔离与环境

- 用户明确授权把 S01–S07 的本地抽帧和音频发送到当时配置的 GPT-5-6-Luna-Standard provider 和 Volc ASR。
- 本运行复制生产 DB 到 \`.cache/luna08-runs/${acceptedRunId}\`，创建独立项目/批次；源片只读登记，不复制、不改名。
- 冻结输入仍为 ${freeze.originalMedia.count} 条、${(freeze.originalMedia.bytesHashed / 1024 / 1024).toFixed(1)} MiB；历史抽帧粗定位 ${freeze.frames.coarse.matched}/${freeze.frames.coarse.checked}、密集复核 ${freeze.frames.dense.matched}/${freeze.frames.dense.checked}，0 缺失/0 不匹配；人工参考只有 ${freeze.humanReferences.count} 条。
- 模型：\`${escapeHtml(comparison.provider.providerId)} / ${escapeHtml(comparison.provider.model)} / ${escapeHtml(comparison.provider.executionScope)}\`。
- 本地端点：\`${escapeHtml(comparison.destinations.model.localEndpoint ?? '—')}\`。
- LiteLLM 上游：\`${escapeHtml(comparison.destinations.model.upstream.apiBase ?? '—')}\`。
- ASR：\`${escapeHtml(comparison.destinations.asr.endpoint ?? '—')}\`，Resource-Id \`${escapeHtml(comparison.destinations.asr.configuredProvider?.resourceId ?? '—')}\`，模型 \`${escapeHtml(comparison.destinations.asr.configuredProvider?.model ?? '—')}\`。
- COS 传输：\`${escapeHtml(comparison.destinations.cos.domain ?? '—')}\`，签名 Host \`${escapeHtml(comparison.destinations.cos.signHost ?? '—')}\`。HTTP 证据只保存方法、origin/path、状态、耗时和脱敏元数据，不保存 headers、签名、请求体、图片或音频。

第一次 \`04\` 在本地模块解析阶段失败，0 次外传；\`05\` 成功调用 7 次 ASR，但 7 条画面分析在 HTTP 前被“尚未配置公司供应商”拒绝，随后 post-processing 又遇到错误的 \`usage_call_events\` 列查询；\`06\` 的硬预检在 0 次外传时正确报告 \`runtime_not_configured\`。三次失败均单独保存，未覆盖。

## 真实调用身份、次数与耗时

| 项目 | 结果 |
| --- | ---: |
| Luna 模型 POST | ${comparison.calls.recorded.modelHttpAttempts} |
| Luna 逻辑调用 | ${comparison.calls.recorded.modelLogicalInvocations} |
| Luna 阶段（coarse/head/tail） | ${comparison.calls.recorded.lunaStageInvocations} |
| 模型重试 | ${comparison.calls.recorded.excessModelHttpAttempts} |
| ASR POST | ${comparison.calls.recorded.asrHttpAttempts} |
| ASR 状态 | 5 transcribed / 2 no_speech |
| ASR 重试 | ${comparison.calls.recorded.excessAsrHttpAttempts} |
| COS | 648 requests（180 PUT，288 GET 206，180 GET 404） |
| LiteLLM health | 18 GET 200 |
| 模型 wall time | ${comparison.calls.network.modelDurationMs.total} ms，17 次并发调用 |
| ASR wall time | ${comparison.calls.network.asrDurationMs.total} ms |
| 记录成本 | ${comparison.calls.recorded.modelCostMicros} micros（0.34 计费单位；币种未编码） |
| Token | 输入 ${comparison.calls.network.modelUsage.prompt_tokens ?? '—'} / 输出 ${comparison.calls.network.modelUsage.completion_tokens ?? '—'} |

阶段耗时：

| 阶段 | 调用 | 完成 | 失败 | 累计 ms | 最长 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
${stageTimingRows}

## 逐条真实结果与历史对照

| 样本 | 分流 | 状态 | 真实粗定位 s | 真实复核 s | 真实精确 s | 真实渲染 s | 帧 | 历史精确 s | 历史→真实入/出差 s |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${allSampleRangeRows}

- S01、S02、S04、S05、S06、S07 自动完成；S03 为 \`needs_evidence\`。
- S05–S07 沿用 ASR 清洗范围；S05 实际删除“三二一开始”“好”“OK”，S06 删除“三二一开始”“OK”，S07 没有口令词，仅保留台词前后 0.2 秒。
- S05、S06、S07 与历史精确值逐项相同；S01 出点少 0.097 秒；S02 入点晚 0.800 秒、出点早 0.050 秒；S04 入点晚 1.200 秒、出点早 0.597 秒。

## 人工参考误差、残留和误裁

保存人工边界只有两条旧参考（S01/S02）；其余没有人工真值。

| 样本 | 人工 s | 旧基线 MAE | 旧粗定位 MAE | 旧复核 MAE | 旧内缩 MAE | 新粗定位 MAE | 新复核 MAE | 新精确 MAE | 新渲染 MAE | 新入/出误差 s | 新头/尾残留 s | 新头/尾误裁 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${humanComparisonRows}

- S01：真实入点与人工相同；出点少 0.337 秒，尾部残留 0、尾部误裁 0.337 秒；渲染后尾部误裁 0.360 秒（旧内缩渲染尾部误裁为 0.240 秒）。
- S02：真实入点晚 0.800 秒、出点早 0.100 秒；头部/尾部误裁为 0.800 / 0.100 秒；渲染后为 0.800 / 0.120 秒。新精确范围比人工少 0.900 秒，整片 117 帧，而人工范围对应约 140 帧。
- S01/S02 的真实精确端点平均 MAE 为 \`${acceptanceSummary.actualHumanExactMae.toFixed(5)}\` 秒；旧内缩为 \`${acceptanceSummary.priorHumanExactMae.toFixed(4)}\` 秒。此比较不是独立留出测试；10 fps（约 0.1 秒）观察粒度也不能宣称逐帧精度。
- 没有新增带人工参考的独立样本：新增数量 **0**。人工手动修正只适用于 S01/S02 的保存范围；其他样本是否需要调整无法由模型输出自证。
- S04 的真实精确范围比旧内缩晚入 \`1.200\` 秒、早出 \`0.597\` 秒；没有人工参考，不能把这些差值判成残留或误裁，但必须先由人看片段确认是否过度保守。

## 真实/ASR/视觉冲突

${conflictsMarkdown || '- 本次没有记录到规则级冲突。'}

${correctionsMarkdown || '- 本次没有解析修正。'}

时长口径：

${durationConflicts || '- 无超过 50ms 的时长差异。'}

这些差异不改变本次边界对视频流坐标的使用，但说明“全片画面分析/ASR 容器时长”和“Luna 视频流时长”并非同一个口径，后续需由领域规则明确。

## S03 失败

S03 粗定位返回 HTTP 200，但模型状态是 \`uncertain\`：

- 开头约 1.75–2.50 秒处仍在大面积门框遮挡、快速建立构图；
- 尾巴仍处于持续推进，缺少实际退出证据；
- 模型没有给出可用的内部范围，所以管线上没有造假候选，也没有调用入/出点复核。

该条状态 \`needs_evidence\`，需要人工设置有效片段。现有自动重试只针对可重试限流，不应对确定性的 \`uncertain\` 盲目重复付费调用。

## 媒体与完整性

- 真实视频 ${comparison.mediaSummary.previewCount} 个，S03 因无自动范围没有片段。
- 全部片段存在、SHA-256 与 \`run.json\` 一致、当前再次完整解码通过。
- 全部 12 个片段的视频流时长与请求范围相差 ≤ 1 帧（最大 0.013667 秒）；容器/音轨可因 AAC padding 略长。
- 每个片段首帧与源片对应入点的 SSIM 为 0.9976–0.9995，坐标对照通过。
- 七条原片运行前、运行后、当前复算 SHA-256 / size / mtime 均与冻结值一致。
- 生产 DB 主库运行前后 SHA-256 均为 \`${comparison.integrity.productionDbSha256Before}\`；当前仍一致：\`${comparison.integrity.productionDbStillMatchesRunEnd}\`。WAL 为 0 字节；SHM 哈希相同、mtime 变化。
- 既有历史片段 ${historicalMedia.summary.previewCount} 个仍在原目录，全部可解码；没有覆盖或删除 blocked 证据。

## ASR 核对

- S01、S03 的 ASR 与历史缓存逐字和逐词相同；但画面观察均判定无对镜说话，ASR 可能是画外/背景人声，需人工听看。
- S02、S04 均为 \`no_speech\`，与历史相同。
- S05、S07 文本和词时间与历史相同；S06 只多一个逗号，词时间不变。
- S05 尾巴删除“好 / OK”，S06 删除“OK”，S07 无额外口令内缩。
- 以上只是机器转写事实，不等于人工听看通过。N01–N10 人类标签数仍为 ${annotation.humanLabelCount}。

## 默认启用判断

**本次不把新默认标记为验收通过。** 明确原因不是“执行策略阻断”，而是：

1. S03 真实模型明确无法给出自动范围，当前完成率 6/7；
2. S02 有保存人工参考，但真实结果出现 0.800 秒头部误裁，超过 0.5 秒；
3. S03–S07 仍缺人工边界，S05–S07 仍缺人工听看。

没有发现供应商请求故障、身份漂移或服务端崩溃；也没有重试掩盖失败。上述是模型/数据证据不足与真实质量反例，不是基础设施异常。

## 执行记录

\`\`\`powershell
$env:LUNA08_RUN_ID='luna08-20261117-07'
$env:LUNA08_REAL_RUN_OUTPUT='docs/verification/luna-08-real-material-validation/${acceptedRunRel}'
$env:LUNA08_ISOLATED_ROOT='I:\\实拍混剪工作台-PUIKIN\\.cache\\luna08-runs\\${acceptedRunId}'
$env:CREATIVE_STUDIO_APPLICATION_ROOT='I:\\LiveMixcutData'
node --experimental-loader ./scripts/typescript-extension-loader.mjs scripts/luna-08-real-run.ts
node scripts/luna-08-real-evidence.ts
node scripts/luna-08-report.ts
\`\`\`

合并当前集成分支：

\`\`\`powershell
git fetch origin spec/luna-material-boundaries
# origin 没有该远程 ref
git merge --no-ff spec/luna-material-boundaries
# Already up to date；本地 tip 为 82bb241
\`\`\`

合并后重新执行 \`npm run typecheck\`、定向 ESLint 和 5 个定向测试，结果均为通过。

## 文件

- \`${acceptedRunRel}/run.json\`：项目/批次、供应商/ASR、调用、预检、生产 DB 前后证明、媒体完整解码。
- \`${acceptedRunRel}/network-calls.json\`、\`network-calls.jsonl\`：每次实际 HTTP 尝试，不含 headers、body、签名或 secrets。
- \`${acceptedRunRel}/stage-observations.json\`、\`.jsonl\`：每个视觉/Luna 阶段耗时、状态、原始事实和失败。
- \`${acceptedRunRel}/readback.json\`、\`binding-decisions.json\`、\`generation-snapshot.json\`：持久化结果。
- \`${acceptedRunRel}/comparison.json\`、\`comparison.csv\`、\`comparison-summary.json\`：历史/人工/真实对照、媒体验证。
- \`verification/real-run-checks.txt\`：本地证据校验、5 个定向测试、TypeScript 和 HTML 冒烟结果。
- \`${acceptedRunRel}/previews/\`：真实精确范围与渲染范围片段，含 S03 缺失事实。
- \`${acceptedRunRel}/analysis-frames/\`：判断边界的有序抽帧图。
- \`real-run/authorized-luna08-20261117-04/bootstrap-failure.md\`、\`...-05/partial-failure.md\`、\`...-06/gate-failure.md\`：未掩盖的失败尝试。
- \`real-run/blocked.txt\`：授权前的历史阻断原文，保持原样。
`;
fs.writeFileSync(path.join(root, 'report.md'), report, 'utf8');

console.log(JSON.stringify({
  html: path.join(root, 'index.html'),
  report: path.join(root, 'report.md'),
  metrics: path.join(root, 'metrics.md'),
  videoCount: (html.match(/<video\b/g) ?? []).length,
  acceptedRunId,
  completedBoundaries: acceptanceSummary.completedBoundaries,
}, null, 2));
