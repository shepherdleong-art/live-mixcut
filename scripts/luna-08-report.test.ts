import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('docs/verification/luna-08-real-material-validation');
const runRoot = path.join(root, 'real-run/authorized-luna08-20261117-11');
const htmlPath = path.join(root, 'index.html');
const reportPath = path.join(root, 'report.md');
const metricsPath = path.join(root, 'metrics.md');
const comparisonPath = path.join(runRoot, 'comparison.json');
const beforeAfterPath = path.join(runRoot, 'before-after-5way.json');
const diagnosticsPath = path.join(runRoot, 'run11-diagnostics.json');

assert.equal(fs.existsSync(htmlPath), true, 'missing five-run HTML');
assert.equal(fs.existsSync(reportPath), true, 'missing run-11 report');
assert.equal(fs.existsSync(metricsPath), true, 'missing run-11 metrics');
assert.equal(fs.existsSync(comparisonPath), true, 'missing run-11 comparison');
assert.equal(fs.existsSync(beforeAfterPath), true, 'missing five-run comparison');
assert.equal(fs.existsSync(diagnosticsPath), true, 'missing run-11 diagnostics');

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
    s03ExpectedConservativeBranchObserved: boolean;
    s03CoherentFinalRange: boolean;
    s03FailedClosedWithoutInvalidRange: boolean;
    s01ExpectedConservativeBranchObserved: boolean;
    s01FailedClosedWithoutInvalidRange: boolean;
    s04Completed: boolean;
    s05ThroughS07Stable: boolean;
    contradictoryTrimFailClosed: boolean;
  };
  s01: {
    status: string;
    exactRangeUs: null;
    tail: {
      reportedUncertainUs: { startUs: number; endUs: number };
      observedUncertainUs: null;
      formalEndUs: number;
      releaseStartUs: number;
    };
    expectedConservativeExactRangeUs: { startUs: number; endUs: number };
    expectedConservativeRenderRangeUs: { startUs: number; endUs: number };
    diagnosticTransitionExactRangeUs: { startUs: number; endUs: number };
    diagnosticTransitionRenderRangeUs: { startUs: number; endUs: number };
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
    head: {
      reportedUncertainUs: { startUs: number; endUs: number };
      observedUncertainUs: { startUs: number; endUs: number };
    };
    tail: {
      reportedUncertainUs: { startUs: number; endUs: number };
      observedUncertainUs: { startUs: number; endUs: number };
      releaseStartUs: null;
    };
    expectedConservativeExactRangeUs: { startUs: number; endUs: number };
    expectedConservativeRenderRangeUs: { startUs: number; endUs: number };
    diagnosticBoundedExactRangeUs: { startUs: number; endUs: number };
    diagnosticBoundedRenderRangeUs: { startUs: number; endUs: number };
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
  };
  samples: Array<{
    sampleId: string;
    runs: Array<{
      status: string;
      exact: { startUs: number; endUs: number } | null;
      render: { startUs: number; endUs: number } | null;
    }>;
  }>;
  humanReference: {
    newHumanLabels: number;
    latestS02Mae: number;
  };
  media: {
    previewCount: number;
    allHashesMatch: boolean;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
    ssimMin: number;
    maxVideoDurationDeltaUs: number;
  };
  integrity: {
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbStillMatchesRunEnd: boolean;
  };
  preservation: {
    beforeFileCount: number;
    afterFileCount: number;
    beforeTotalBytes: number;
    unchanged: boolean;
  };
};
const diagnostics = JSON.parse(fs.readFileSync(diagnosticsPath, 'utf8')) as {
  runId: string;
  actualVersions: {
    endpointPrompt: string;
    parser: string;
    finalMethod: string;
    coarseMethod: string;
    sampling: string;
    motion: string;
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
    s03ExpectedConservativeBranchObserved: boolean;
    s03CoherentFinalRange: boolean;
    s03FailedClosedWithoutInvalidRange: boolean;
    s01ExpectedConservativeBranchObserved: boolean;
    s01FailedClosedWithoutInvalidRange: boolean;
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
  'luna08-20261117-11',
]);
assert.equal(diagnostics.runId, 'luna08-20261117-11');
assert.deepEqual(diagnostics.actualVersions, {
  endpointPrompt: 'luna-edge-prompt/3',
  parser: 'luna-boundary-parser/5',
  finalMethod: 'formula-luna-binding-final/5',
  coarseMethod: 'luna-coarse/1',
  sampling: 'luna-boundary-sampling/1',
  motion: 'luna-motion-block-ransac-partial-affine/1',
});
assert.deepEqual(diagnostics.modelIdentities, ['GPT-5-6-Luna-Standard']);

assert.equal(beforeAfter.callSummaries[2].completed, 7);
assert.equal(beforeAfter.callSummaries[4].completed, 5);
assert.equal(beforeAfter.callSummaries[4].modelHttpAttempts, 19);
assert.equal(beforeAfter.callSummaries[4].modelHttp200, 19);
assert.equal(beforeAfter.callSummaries[4].modelHttp502, 0);
assert.equal(beforeAfter.callSummaries[4].retriesAboveOneAttemptPerStage, 0);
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
assert.equal(beforeAfter.gates.s03ExpectedConservativeBranchObserved, false);
assert.equal(beforeAfter.gates.s03CoherentFinalRange, false);
assert.equal(beforeAfter.gates.s03FailedClosedWithoutInvalidRange, true);
assert.deepEqual(beforeAfter.s03.head.reportedUncertainUs, {
  startUs: 1_500_000,
  endUs: 1_800_000,
});
assert.deepEqual(beforeAfter.s03.head.observedUncertainUs, {
  startUs: 700_000,
  endUs: 1_500_000,
});
assert.deepEqual(beforeAfter.s03.tail.reportedUncertainUs, {
  startUs: 8_803_000,
  endUs: 8_903_000,
});
assert.deepEqual(beforeAfter.s03.tail.observedUncertainUs, {
  startUs: 8_803_000,
  endUs: 8_937_000,
});
assert.equal(beforeAfter.s03.tail.releaseStartUs, null);
assert.deepEqual(beforeAfter.s03.expectedConservativeExactRangeUs, {
  startUs: 1_000_000,
  endUs: 7_703_000,
});
assert.deepEqual(beforeAfter.s03.expectedConservativeRenderRangeUs, {
  startUs: 1_000_000,
  endUs: 7_680_000,
});
assert.deepEqual(beforeAfter.s03.diagnosticBoundedExactRangeUs, {
  startUs: 1_000_000,
  endUs: 7_803_000,
});
assert.deepEqual(beforeAfter.s03.diagnosticBoundedRenderRangeUs, {
  startUs: 1_000_000,
  endUs: 7_800_000,
});
assert.equal(diagnostics.gates.s03ExpectedConservativeBranchObserved, false);
assert.equal(diagnostics.gates.s03CoherentFinalRange, false);
assert.equal(diagnostics.gates.s03FailedClosedWithoutInvalidRange, true);

assert.equal(beforeAfter.s01.status, 'needs_evidence');
assert.equal(beforeAfter.s01.exactRangeUs, null);
assert.equal(beforeAfter.gates.s01ExpectedConservativeBranchObserved, false);
assert.equal(beforeAfter.gates.s01FailedClosedWithoutInvalidRange, true);
assert.deepEqual(beforeAfter.s01.tail.reportedUncertainUs, {
  startUs: 7_703_000,
  endUs: 7_803_000,
});
assert.equal(beforeAfter.s01.tail.observedUncertainUs, null);
assert.equal(beforeAfter.s01.tail.formalEndUs, 7_700_000);
assert.equal(beforeAfter.s01.tail.releaseStartUs, 7_700_000);
assert.deepEqual(beforeAfter.s01.expectedConservativeExactRangeUs, {
  startUs: 1_000_000,
  endUs: 6_703_000,
});
assert.deepEqual(beforeAfter.s01.expectedConservativeRenderRangeUs, {
  startUs: 1_000_000,
  endUs: 6_680_000,
});
assert.deepEqual(beforeAfter.s01.diagnosticTransitionExactRangeUs, {
  startUs: 1_000_000,
  endUs: 6_700_000,
});
assert.deepEqual(beforeAfter.s01.diagnosticTransitionRenderRangeUs, {
  startUs: 1_000_000,
  endUs: 6_680_000,
});
assert.equal(diagnostics.gates.s01ExpectedConservativeBranchObserved, false);
assert.equal(diagnostics.gates.s01FailedClosedWithoutInvalidRange, true);

assert.equal(beforeAfter.s04.status, 'complete');
assert.deepEqual(beforeAfter.s04.exactRangeUs, {
  startUs: 1_000_000,
  endUs: 4_802_000,
});
assert.deepEqual(beforeAfter.s04.renderRangeUs, {
  startUs: 1_000_000,
  endUs: 4_800_000,
});
assert.equal(beforeAfter.s04.head.decision, 'keep_edge');
assert.equal(beforeAfter.s04.head.endpointUs, 0);
assert.equal(beforeAfter.s04.tail.decision, 'trim');
assert.equal(beforeAfter.s04.tail.endpointUs, 5_802_000);
assert.equal(beforeAfter.s04.tail.resolution, 'bounded_uncertainty');

for (const sampleId of ['S05', 'S06', 'S07']) {
  const sample = beforeAfter.samples.find(item => item.sampleId === sampleId);
  for (let index = 1; index < 5; index += 1) {
    assert.equal(sample?.runs[index].status, 'complete');
    assert.deepEqual(sample?.runs[index].exact, sample?.runs[0].exact);
    assert.deepEqual(sample?.runs[index].render, sample?.runs[0].render);
  }
}

assert.equal(beforeAfter.gates.s02Start1000NoDoubleTrim, true);
assert.equal(beforeAfter.gates.s04Completed, true);
assert.equal(beforeAfter.gates.s05ThroughS07Stable, true);
assert.equal(beforeAfter.gates.contradictoryTrimFailClosed, true);
assert.equal(beforeAfter.humanReference.newHumanLabels, 0);
assert.equal(beforeAfter.humanReference.latestS02Mae, 0.0985);
assert.equal(comparison.mediaSummary.previewCount, 10);
assert.equal(comparison.mediaSummary.allHashesMatch, true);
assert.equal(comparison.mediaSummary.allDecodeNow, true);
assert.equal(comparison.mediaSummary.allVideoDurationsWithinOneFrame, true);
assert.equal(comparison.mediaSummary.allCoordinateFramesMatch, true);
assert.equal(beforeAfter.media.ssimMin, 0.997655);
assert.equal(beforeAfter.media.maxVideoDurationDeltaUs, 3000);
assert.equal(comparison.integrity.currentSourceHashesUnchanged, true);
assert.equal(comparison.integrity.productionDbUnchangedDuringRun, true);
assert.equal(comparison.integrity.productionDbStillMatchesRunEnd, true);
assert.equal(beforeAfter.preservation.beforeFileCount, 203);
assert.equal(beforeAfter.preservation.afterFileCount, 203);
assert.equal(beforeAfter.preservation.beforeTotalBytes, 30_478_703);
assert.equal(beforeAfter.preservation.unchanged, true);
assert.equal(sanitization.passed, true);
assert.deepEqual(sanitization.forbiddenTokensFound, []);

assert.match(html, /Run 07 → 08 → 09 → 10 → 11/);
assert.match(html, /19 Luna \/ 19 × 200/);
assert.match(html, /S02 final start 1\.000s/);
assert.match(html, /S03 expected branch not observed/);
assert.match(html, /S01 expected branch not observed/);
assert.match(html, /S04 1\.000–4\.802s/);
assert.match(html, /最终 live 验收/);
assert.equal((html.match(/<video\b/g) ?? []).length, 56);
for (const media of html.matchAll(/src="((?:real-run)\/[^"]+\.mp4)"/g)) {
  assert.equal(fs.existsSync(path.join(root, media[1])), true,
    `HTML points to missing media: ${media[1]}`);
}

assert.match(report, /S02 通过/);
assert.match(report, /S03 未通过本次预期分支/);
assert.match(report, /8\.803–8\.903s/);
assert.match(report, /8\.803–8\.937s/);
assert.match(report, /1\.000–7\.703s/);
assert.match(report, /1\.000–7\.680s/);
assert.match(report, /S04 通过自动完成/);
assert.match(report, /1\.000–4\.802s/);
assert.match(report, /1\.000–4\.800s/);
assert.match(report, /S01 未通过本次预期分支/);
assert.match(report, /7\.703–7\.803s/);
assert.match(report, /1\.000–6\.703s/);
assert.match(report, /1\.000–6\.680s/);
assert.match(report, /S05–S07 稳定/);
assert.match(report, /Ticket 08 保持 `Execution: claimed`/);
assert.match(report, /19 次 Luna HTTP 200/);
assert.match(report, /380000 micros/);
assert.match(report, /04–10 共 \*\*203\*\* 个证据文件/);
assert.match(metrics, /S03 expected conservative branch observed \| NOT OBSERVED/);
assert.match(metrics, /S03 coherent final range \| FAIL/);
assert.match(metrics, /S03 fail closed without invalid range \| PASS/);
assert.match(metrics, /S01 expected conservative branch observed \| NOT OBSERVED/);
assert.doesNotMatch(report, /S03 自动完成/);
assert.doesNotMatch(html, /人工切点验收通过/);

const stageText = fs.readFileSync(path.join(runRoot, 'stage-observations.json'), 'utf8');
assert.doesNotMatch(stageText, /"systemPrompt"|"userPrompt"/);
assert.doesNotMatch(stageText, /q-signature=|Authorization: Bearer/);

console.log('luna 08 run 11: five-run evidence, S02/S04 success, S01/S03 expected branches absent and fail-closed, media and preservation present');
