import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('docs/verification/luna-08-real-material-validation');
const htmlPath = path.join(root, 'index.html');
const reportPath = path.join(root, 'report.md');
const comparisonPath = path.join(
  root,
  'real-run/authorized-luna08-20261117-09/run09-retry1/combined/comparison.json',
);
const runRoot = path.join(
  root,
  'real-run/authorized-luna08-20261117-09/run09-retry1/combined',
);
const retryRoot = path.join(
  root,
  'real-run/authorized-luna08-20261117-09/run09-retry1',
);
const beforeAfterPath = path.join(runRoot, 'before-after-3way.json');
const diagnosticsPath = path.join(runRoot, 'run09-diagnostics.json');

assert.equal(fs.existsSync(htmlPath), true, 'missing playable comparison HTML');
assert.equal(fs.existsSync(reportPath), true, 'missing ticket-08 report');
assert.equal(fs.existsSync(comparisonPath), true, 'missing run-09 comparison');
assert.equal(fs.existsSync(beforeAfterPath), true, 'missing three-run comparison');
assert.equal(fs.existsSync(diagnosticsPath), true, 'missing run-09 diagnostics');

const html = fs.readFileSync(htmlPath, 'utf8');
const report = fs.readFileSync(reportPath, 'utf8');
const comparison = JSON.parse(fs.readFileSync(comparisonPath, 'utf8')) as {
  mediaSummary: {
    previewCount: number;
    allDecodeNow: boolean;
    allVideoDurationsWithinOneFrame: boolean;
    allCoordinateFramesMatch: boolean;
  };
  integrity: {
    currentSourceHashesUnchanged: boolean;
    productionDbUnchangedDuringRun: boolean;
    productionDbStillMatchesRunEnd: boolean;
  };
  samples: Array<{
    sampleId: string;
    status: string;
    ranges: { exact: { startUs: number; endUs: number } | null };
  }>;
};
const beforeAfter = JSON.parse(fs.readFileSync(beforeAfterPath, 'utf8')) as {
  runs: string[];
  callSummaries: Array<{
    modelHttpAttempts: number;
    modelHttp200: number;
    modelHttp502: number;
    retriesAboveOneAttemptPerStage: number;
  }>;
  s02: { rawHeadEndpointUs: number; exactStartUs: number; noDoubleTrim: boolean };
  s03: {
    actualExactRangeUs: { startUs: number; endUs: number };
    expectedConservativeExactRangeUs: { startUs: number; endUs: number };
    expectedConservativeRenderRangeUs: { startUs: number; endUs: number };
    boundedBranchApplied: boolean;
    boundedBranchRejectedBecause: string[];
  };
  s04: {
    status: string;
    headStatus: string;
    finalRangeUs: { startUs: number; endUs: number } | null;
    renderRangeUs: { startUs: number; endUs: number } | null;
    failClosedWithoutFabricatedRange: boolean;
    recoveredBy: string;
    retry: {
      success: boolean;
      headDecision: string | null;
      headEndpointUs: number | null;
    };
    headTransition: {
      setupStartUs: number;
      setupEndUs: number;
      formalStartUs: number;
      formalEndUs: number;
      hasUncertainObservation: boolean;
    };
    expectedConditionalBoundedRangeUs: {
      exactRangeUs: { startUs: number; endUs: number };
      renderRangeUs: { startUs: number; endUs: number };
      applicable: boolean;
    };
  };
  humanReference: { latestExactMae: number; newHumanLabels: number };
  priorEvidencePreservation: { unchanged: boolean };
};
const diagnostics = JSON.parse(fs.readFileSync(diagnosticsPath, 'utf8')) as {
  s03: {
    transition: {
      before: { state: string; endUs: number };
      uncertain: { startUs: number; endUs: number };
      after: { state: string; startUs: number };
    };
    tail: { decision: string; uncertaintyUs: { startUs: number; endUs: number } };
  };
  s04: {
    initialHeadFailure: { code: string; message: string };
    recoveredBy: string;
    retry: {
      headDecision: string | null;
      headObservations: Array<{ state: string; startUs: number; endUs: number }>;
    };
  };
};
const sanitization = JSON.parse(fs.readFileSync(path.join(runRoot, 'sanitization.json'), 'utf8')) as {
  passed: boolean;
  forbiddenTokensFound: string[];
};

assert.deepEqual(beforeAfter.runs, [
  'luna08-20261117-07',
  'luna08-20261117-08',
  'luna08-20261117-09',
]);
assert.equal(comparison.mediaSummary.previewCount, 14);
assert.equal(comparison.mediaSummary.allDecodeNow, true);
assert.equal(comparison.mediaSummary.allVideoDurationsWithinOneFrame, true);
assert.equal(comparison.mediaSummary.allCoordinateFramesMatch, true);
assert.equal(comparison.integrity.currentSourceHashesUnchanged, true);
assert.equal(comparison.integrity.productionDbUnchangedDuringRun, true);
assert.equal(comparison.integrity.productionDbStillMatchesRunEnd, true);

const s02 = comparison.samples.find(sample => sample.sampleId === 'S02');
const s03 = comparison.samples.find(sample => sample.sampleId === 'S03');
const s04 = comparison.samples.find(sample => sample.sampleId === 'S04');
assert.deepEqual(s02?.ranges.exact, { startUs: 1_000_000, endUs: 6_503_000 });
assert.deepEqual(s03?.ranges.exact, { startUs: 1_000_000, endUs: 7_803_000 });
assert.equal(s04?.status, 'complete');
assert.deepEqual(s04?.ranges.exact, { startUs: 1_000_000, endUs: 5_403_000 });

assert.equal(beforeAfter.callSummaries[2].modelHttpAttempts, 20);
assert.equal(beforeAfter.callSummaries[2].modelHttp200, 19);
assert.equal(beforeAfter.callSummaries[2].modelHttp502, 1);
assert.equal(beforeAfter.callSummaries[2].retriesAboveOneAttemptPerStage, 0);
assert.equal(beforeAfter.s02.rawHeadEndpointUs, 0);
assert.equal(beforeAfter.s02.exactStartUs, 1_000_000);
assert.equal(beforeAfter.s02.noDoubleTrim, true);
assert.deepEqual(beforeAfter.s03.actualExactRangeUs, { startUs: 1_000_000, endUs: 7_803_000 });
assert.deepEqual(beforeAfter.s03.expectedConservativeExactRangeUs, {
  startUs: 1_000_000,
  endUs: 7_703_000,
});
assert.deepEqual(beforeAfter.s03.expectedConservativeRenderRangeUs, {
  startUs: 1_000_000,
  endUs: 7_680_000,
});
assert.equal(beforeAfter.s03.boundedBranchApplied, false);
assert.ok(beforeAfter.s03.boundedBranchRejectedBecause.some(reason => /decision is trim/.test(reason)));
assert.ok(beforeAfter.s03.boundedBranchRejectedBecause.some(reason => /differs from boundary/.test(reason)));
assert.equal(diagnostics.s03.transition.before.state, 'formal');
assert.equal(diagnostics.s03.transition.uncertain.startUs, 8_703_000);
assert.equal(diagnostics.s03.transition.uncertain.endUs, 8_803_000);
assert.equal(diagnostics.s03.transition.after.state, 'release');
assert.deepEqual(diagnostics.s03.tail.uncertaintyUs, { startUs: 8_803_000, endUs: 8_903_000 });
assert.equal(diagnostics.s03.tail.decision, 'trim');
assert.equal(beforeAfter.s04.headStatus, 'complete');
assert.deepEqual(beforeAfter.s04.finalRangeUs, { startUs: 1_000_000, endUs: 5_403_000 });
assert.deepEqual(beforeAfter.s04.renderRangeUs, { startUs: 1_000_000, endUs: 5_400_000 });
assert.equal(beforeAfter.s04.failClosedWithoutFabricatedRange, false);
assert.equal(beforeAfter.s04.recoveredBy, 'run09-retry1');
assert.equal(beforeAfter.s04.retry.success, true);
assert.equal(beforeAfter.s04.retry.headDecision, 'trim');
assert.equal(beforeAfter.s04.retry.headEndpointUs, 1_000_000);
assert.deepEqual(beforeAfter.s04.headTransition, {
  setupStartUs: 0,
  setupEndUs: 1_000_000,
  formalStartUs: 1_000_000,
  formalEndUs: 3_000_000,
  hasUncertainObservation: false,
});
assert.deepEqual(beforeAfter.s04.expectedConditionalBoundedRangeUs.exactRangeUs, {
  startUs: 1_900_000,
  endUs: 5_303_000,
});
assert.deepEqual(beforeAfter.s04.expectedConditionalBoundedRangeUs.renderRangeUs, {
  startUs: 1_920_000,
  endUs: 5_280_000,
});
assert.equal(beforeAfter.s04.expectedConditionalBoundedRangeUs.applicable, false);
assert.match(diagnostics.s04.initialHeadFailure.message, /HTTP 502/);
assert.equal(diagnostics.s04.recoveredBy, 'run09-retry1');
assert.equal(diagnostics.s04.retry.headDecision, 'trim');
assert.equal(diagnostics.s04.retry.headObservations.some(item => item.state === 'uncertain'), false);
assert.ok(Math.abs(beforeAfter.humanReference.latestExactMae - 0.08425) < 1e-9);
assert.equal(beforeAfter.humanReference.newHumanLabels, 0);
assert.equal(beforeAfter.priorEvidencePreservation.unchanged, true);
assert.equal(sanitization.passed, true);
assert.deepEqual(sanitization.forbiddenTokensFound, []);

assert.match(html, /Run 07 → 08 → 09/);
assert.match(html, /20 Luna attempts · 19 × 200/);
assert.match(html, /S02 final start 1\.000s/);
assert.match(html, /S03 actual 1\.000–7\.803s/);
assert.match(html, /S04 recovered 1\.000–5\.403s/);
assert.match(html, /S04 child retry recovery/);
assert.match(html, /本次不是人工切点验收通过/);
assert.equal((html.match(/<video\b/g) ?? []).length, 36);
for (const media of html.matchAll(/src="((?:media|real-run)\/[^"]+\.mp4)"/g)) {
  assert.equal(fs.existsSync(path.join(root, media[1])), true,
    `HTML points to missing media: ${media[1]}`);
}

assert.match(report, /Run 07 → 08 → 09/);
assert.match(report, /S02 最终精确起点为 `1\.000s`/);
assert.match(report, /S03 自动完成，但 live 模型没有走预期的有界不确定合成/);
assert.match(report, /8\.703–8\.803s/);
assert.match(report, /8\.803–8\.903s/);
assert.match(report, /1\.000–7\.803s/);
assert.match(report, /1\.000–7\.703s/);
assert.match(report, /1\.000–7\.680s/);
assert.match(report, /1\.900–5\.303s/);
assert.match(report, /1\.920–5\.280s/);
assert.match(report, /S04 已由同一隔离项目内的 `run09-retry1` 恢复/);
assert.match(report, /S04 子尝试/);
assert.match(report, /1\.000–5\.403s/);
assert.match(report, /1\.000–5\.400s/);
assert.match(report, /HTTP 502/);
assert.match(report, /0\.08425/);
assert.match(report, /两条旧人工范围/);
assert.match(report, /新增人工标签：\*\*0\*\*/);
assert.match(report, /不能把本次写成“真实切点验收通过”/);
assert.match(report, /生产 DB/);
assert.match(report, /04–08 的 72 个证据文件/);

const stageText = fs.readFileSync(path.join(runRoot, 'stage-observations.json'), 'utf8');
assert.doesNotMatch(stageText, /"systemPrompt"|"userPrompt"/);
assert.doesNotMatch(stageText, /q-signature=|Authorization: Bearer/);
assert.equal(
  JSON.parse(fs.readFileSync(path.join(retryRoot, 'retry-result.json'), 'utf8')).success,
  true,
);

console.log('luna 08 run 09: three-run ranges, S02/S03/S04 diagnosis, media and preservation present');
