import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('docs/verification/luna-08-real-material-validation');
const runRoot = path.join(root, 'real-run/authorized-luna08-20261117-10');
const htmlPath = path.join(root, 'index.html');
const reportPath = path.join(root, 'report.md');
const metricsPath = path.join(root, 'metrics.md');
const comparisonPath = path.join(runRoot, 'comparison.json');
const beforeAfterPath = path.join(runRoot, 'before-after-4way.json');
const diagnosticsPath = path.join(runRoot, 'run10-diagnostics.json');

assert.equal(fs.existsSync(htmlPath), true, 'missing four-run HTML');
assert.equal(fs.existsSync(reportPath), true, 'missing run-10 report');
assert.equal(fs.existsSync(metricsPath), true, 'missing run-10 metrics');
assert.equal(fs.existsSync(comparisonPath), true, 'missing run-10 comparison');
assert.equal(fs.existsSync(beforeAfterPath), true, 'missing four-run comparison');
assert.equal(fs.existsSync(diagnosticsPath), true, 'missing run-10 diagnostics');

const html = fs.readFileSync(htmlPath, 'utf8');
const report = fs.readFileSync(reportPath, 'utf8');
const metrics = fs.readFileSync(metricsPath, 'utf8');
const comparison = JSON.parse(fs.readFileSync(comparisonPath, 'utf8')) as {
  mediaSummary: {
    previewCount: number;
    allHashesMatch: boolean;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
  };
  integrity: {
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbStillMatchesRunEnd: boolean;
  };
};
const beforeAfter = JSON.parse(fs.readFileSync(beforeAfterPath, 'utf8')) as {
  runs: string[];
  callSummaries: Array<{
    runId: string;
    completed: number;
    modelHttpAttempts: number;
    modelHttp200: number;
    modelHttp502: number;
    retriesAboveOneAttemptPerStage: number;
  }>;
  gates: {
    s02Start1000NoDoubleTrim: boolean;
    s03CoherentFinalRange: boolean;
    s03FailedClosedWithoutInvalidRange: boolean;
    s04Completed: boolean;
    s05ThroughS07Stable: boolean;
  };
  s02: {
    rawHeadEndpointUs: number;
    exactRangeUs: { startUs: number; endUs: number };
    renderRangeUs: { startUs: number; endUs: number };
    noDoubleTrim: boolean;
  };
  s03: {
    status: string;
    exactRangeUs: null;
    renderRangeUs: null;
    boundedBranchApplied: boolean;
    tail: {
      uncertaintyUs: { startUs: number; endUs: number };
      observedUncertainUs: { startUs: number; endUs: number };
    };
    expectedConservativeExactRangeUs: { startUs: number; endUs: number };
    expectedConservativeRenderRangeUs: { startUs: number; endUs: number };
  };
  s04: {
    status: string;
    exactRangeUs: { startUs: number; endUs: number };
    renderRangeUs: { startUs: number; endUs: number };
    head: { decision: string; endpointUs: number };
    tail: {
      decision: string;
      endpointUs: number;
      resolution: string;
    };
    conditionalBoundedHead: { applicable: boolean };
  };
  samples: Array<{
    sampleId: string;
    runs: Array<{
      status: string;
      exact: { startUs: number; endUs: number } | null;
      render: { startUs: number; endUs: number } | null;
    }>;
  }>;
  humanReference: { newHumanLabels: number };
  media: {
    previewCount: number;
    allHashesMatch: boolean;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
    ssimMin: number;
  };
  integrity: {
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbStillMatchesRunEnd: boolean;
  };
  preservation: {
    beforeFileCount: number;
    afterFileCount: number;
    unchanged: boolean;
  };
};
const diagnostics = JSON.parse(fs.readFileSync(diagnosticsPath, 'utf8')) as {
  runId: string;
  actualVersions: {
    endpointPrompt: string;
    parser: string;
    finalMethod: string;
  };
  modelIdentities: string[];
  calls: {
    modelHttpAttempts: number;
    modelHttp200: number;
    modelHttp502: number;
    asrHttpAttempts: number;
    asrHttp200: number;
    modelCostMicros: number;
  };
  gates: {
    s03CoherentFinalRange: boolean;
    s03FailedClosedWithoutInvalidRange: boolean;
  };
  s01: {
    status: string;
    exactRangeUs: null;
    tail: {
      reportedUncertainUs?: unknown;
      uncertaintyUs: { startUs: number; endUs: number };
    };
  };
  s03: {
    acceptance: string;
  };
  s04: {
    initialHeadFailure: null;
    retry: null;
  };
};
const sanitization = JSON.parse(
  fs.readFileSync(path.join(runRoot, 'sanitization.json'), 'utf8'),
) as {
  passed: boolean;
  forbiddenTokensFound: string[];
};

assert.deepEqual(beforeAfter.runs, [
  'luna08-20261117-07',
  'luna08-20261117-08',
  'luna08-20261117-09',
  'luna08-20261117-10',
]);
assert.equal(diagnostics.runId, 'luna08-20261117-10');
assert.deepEqual(diagnostics.actualVersions, {
  endpointPrompt: 'luna-edge-prompt/3',
  parser: 'luna-boundary-parser/4',
  finalMethod: 'formula-luna-binding-final/4',
  coarseMethod: 'luna-coarse/1',
  sampling: 'luna-boundary-sampling/1',
  motion: 'luna-motion-block-ransac-partial-affine/1',
});
assert.deepEqual(diagnostics.modelIdentities, ['GPT-5-6-Luna-Standard']);

assert.equal(beforeAfter.callSummaries[2].completed, 7);
assert.equal(beforeAfter.callSummaries[3].completed, 5);
assert.equal(beforeAfter.callSummaries[3].modelHttpAttempts, 19);
assert.equal(beforeAfter.callSummaries[3].modelHttp200, 19);
assert.equal(beforeAfter.callSummaries[3].modelHttp502, 0);
assert.equal(beforeAfter.callSummaries[3].retriesAboveOneAttemptPerStage, 0);
assert.equal(diagnostics.calls.asrHttpAttempts, 7);
assert.equal(diagnostics.calls.asrHttp200, 7);
assert.equal(diagnostics.calls.modelCostMicros, 380000);

assert.equal(beforeAfter.s02.rawHeadEndpointUs, 0);
assert.equal(beforeAfter.s02.noDoubleTrim, true);
assert.deepEqual(beforeAfter.s02.exactRangeUs, {
  startUs: 1_000_000,
  endUs: 6_403_000,
});
assert.deepEqual(beforeAfter.s02.renderRangeUs, {
  startUs: 1_000_000,
  endUs: 6_400_000,
});

assert.equal(beforeAfter.s03.status, 'needs_evidence');
assert.equal(beforeAfter.s03.exactRangeUs, null);
assert.equal(beforeAfter.s03.renderRangeUs, null);
assert.equal(beforeAfter.s03.boundedBranchApplied, false);
assert.deepEqual(beforeAfter.s03.tail.uncertaintyUs, {
  startUs: 8_703_000,
  endUs: 8_903_000,
});
assert.deepEqual(beforeAfter.s03.tail.observedUncertainUs, {
  startUs: 8_703_000,
  endUs: 8_803_000,
});
assert.deepEqual(beforeAfter.s03.expectedConservativeExactRangeUs, {
  startUs: 1_000_000,
  endUs: 7_703_000,
});
assert.deepEqual(beforeAfter.s03.expectedConservativeRenderRangeUs, {
  startUs: 1_000_000,
  endUs: 7_680_000,
});
assert.equal(beforeAfter.gates.s03CoherentFinalRange, false);
assert.equal(beforeAfter.gates.s03FailedClosedWithoutInvalidRange, true);
assert.equal(diagnostics.s03.acceptance, 'failed_safe_fail_closed_no_coherent_range');

assert.equal(beforeAfter.s04.status, 'complete');
assert.deepEqual(beforeAfter.s04.exactRangeUs, {
  startUs: 1_000_000,
  endUs: 5_303_000,
});
assert.deepEqual(beforeAfter.s04.renderRangeUs, {
  startUs: 1_000_000,
  endUs: 5_280_000,
});
assert.equal(beforeAfter.s04.head.decision, 'keep_edge');
assert.equal(beforeAfter.s04.head.endpointUs, 0);
assert.equal(beforeAfter.s04.tail.decision, 'trim');
assert.equal(beforeAfter.s04.tail.endpointUs, 6_303_000);
assert.equal(beforeAfter.s04.tail.resolution, 'bounded_uncertainty');
assert.equal(beforeAfter.s04.conditionalBoundedHead.applicable, false);
assert.equal(diagnostics.s04.initialHeadFailure, null);
assert.equal(diagnostics.s04.retry, null);

const s01 = beforeAfter.samples.find(sample => sample.sampleId === 'S01');
assert.equal(s01?.runs[3].status, 'needs_evidence');
assert.equal(s01?.runs[3].exact, null);
assert.equal(diagnostics.s01.status, 'needs_evidence');
assert.deepEqual(diagnostics.s01.tail.uncertaintyUs, {
  startUs: 7_700_000,
  endUs: 7_900_000,
});

for (const sampleId of ['S05', 'S06', 'S07']) {
  const sample = beforeAfter.samples.find(item => item.sampleId === sampleId);
  assert.equal(sample?.runs[2].status, 'complete');
  assert.equal(sample?.runs[3].status, 'complete');
  assert.deepEqual(sample?.runs[3].exact, sample?.runs[2].exact);
  assert.deepEqual(sample?.runs[3].render, sample?.runs[2].render);
}

assert.equal(beforeAfter.gates.s02Start1000NoDoubleTrim, true);
assert.equal(beforeAfter.gates.s04Completed, true);
assert.equal(beforeAfter.gates.s05ThroughS07Stable, true);
assert.equal(beforeAfter.humanReference.newHumanLabels, 0);
assert.equal(comparison.mediaSummary.previewCount, 10);
assert.equal(comparison.mediaSummary.allHashesMatch, true);
assert.equal(comparison.mediaSummary.allDecodeNow, true);
assert.equal(comparison.mediaSummary.allVideoDurationsWithinOneFrame, true);
assert.equal(comparison.mediaSummary.allCoordinateFramesMatch, true);
assert.equal(beforeAfter.media.ssimMin, 0.997655);
assert.equal(comparison.integrity.currentSourceHashesUnchanged, true);
assert.equal(comparison.integrity.productionDbUnchangedDuringRun, true);
assert.equal(comparison.integrity.productionDbStillMatchesRunEnd, true);
assert.equal(beforeAfter.preservation.beforeFileCount, 167);
assert.equal(beforeAfter.preservation.afterFileCount, 167);
assert.equal(beforeAfter.preservation.unchanged, true);
assert.equal(sanitization.passed, true);
assert.deepEqual(sanitization.forbiddenTokensFound, []);

assert.match(html, /Run 07 → 08 → 09 → 10/);
assert.match(html, /19 Luna \/ 19 × 200/);
assert.match(html, /S02 final start 1\.000s/);
assert.match(html, /S03 no final range/);
assert.match(html, /S01 no final range/);
assert.match(html, /S04 1\.000–5\.303s/);
assert.match(html, /本次验收不能算通过/);
assert.equal((html.match(/<video\b/g) ?? []).length, 46);
for (const media of html.matchAll(/src="((?:real-run)\/[^"]+\.mp4)"/g)) {
  assert.equal(fs.existsSync(path.join(root, media[1])), true,
    `HTML points to missing media: ${media[1]}`);
}

assert.match(report, /S02 通过/);
assert.match(report, /S03 未满足“产生连贯最终范围”的验收/);
assert.match(report, /8\.703–8\.903s/);
assert.match(report, /8\.703–8\.803s/);
assert.match(report, /1\.000–7\.703s/);
assert.match(report, /1\.000–7\.680s/);
assert.match(report, /S04 通过自动完成/);
assert.match(report, /1\.000–5\.303s/);
assert.match(report, /1\.000–5\.280s/);
assert.match(report, /S01 也变为 fail closed/);
assert.match(report, /S01 稳定 \| \*\*FAIL\*\*/);
assert.match(report, /Ticket 08 保持 `Execution: claimed`/);
assert.match(report, /19 次 Luna HTTP 200/);
assert.match(report, /380000 micros/);
assert.match(report, /04–09 共 \*\*167\*\* 个证据文件/);
assert.match(metrics, /S03 coherent final range \| FAIL/);
assert.match(metrics, /S03 fail closed without invalid range \| PASS/);
assert.doesNotMatch(report, /S03 自动完成/);
assert.doesNotMatch(html, /人工切点验收通过/);

const stageText = fs.readFileSync(path.join(runRoot, 'stage-observations.json'), 'utf8');
assert.doesNotMatch(stageText, /"systemPrompt"|"userPrompt"/);
assert.doesNotMatch(stageText, /q-signature=|Authorization: Bearer/);

console.log('luna 08 run 10: four-run evidence, S02/S04 success, S01/S03 fail-closed findings, media and preservation present');
