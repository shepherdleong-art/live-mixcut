import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('docs/verification/luna-08-real-material-validation');
const htmlPath = path.join(root, 'index.html');
const reportPath = path.join(root, 'report.md');
const comparisonPath = path.join(
  root,
  'real-run/authorized-luna08-20261117-08/comparison.json',
);
const baselineComparisonPath = path.join(
  root,
  'real-run/authorized-luna08-20261117-07/comparison.json',
);
const rerunRoot = path.join(root, 'real-run/authorized-luna08-20261117-08');
assert.equal(fs.existsSync(htmlPath), true, 'missing playable comparison HTML');
assert.equal(fs.existsSync(reportPath), true, 'missing ticket-08 report');
assert.equal(fs.existsSync(comparisonPath), true, 'missing accepted-run comparison evidence');
assert.equal(fs.existsSync(baselineComparisonPath), true, 'missing preserved run-07 evidence');

const html = fs.readFileSync(htmlPath, 'utf8');
const report = fs.readFileSync(reportPath, 'utf8');
const comparison = JSON.parse(fs.readFileSync(comparisonPath, 'utf8')) as {
  mediaSummary: { allDecodeNow: boolean; allVideoDurationsWithinOneFrame: boolean; allCoordinateFramesMatch: boolean };
  integrity: { currentSourceHashesUnchanged: boolean; productionDbUnchangedDuringRun: boolean };
  samples: Array<{
    sampleId: string;
    status: string;
    conflicts: string[];
    ranges: { exact: { startUs: number; endUs: number } | null };
    warnings: string[];
  }>;
};
const beforeAfter = JSON.parse(fs.readFileSync(path.join(rerunRoot, 'before-after.json'), 'utf8')) as {
  calls: { baseline: { modelHttpAttempts: number }; rerun: { modelHttpAttempts: number } };
  samples: Array<{
    sampleId: string;
    beforeExact: { startUs: number; endUs: number } | null;
    afterExact: { startUs: number; endUs: number } | null;
  }>;
};
const fixReplay = JSON.parse(fs.readFileSync(path.join(rerunRoot, 'fix-acceptance-replay.json'), 'utf8')) as {
  s02RedundantHeadTrim: {
    rawHeadEndpointUs: number;
    finalStartUs: number;
    guardWarning: string | null;
    checks: Record<string, boolean>;
  };
  s03ProvisionalRange: {
    checks: Record<string, boolean>;
    decision: { status: string; finalRangeUs: unknown; renderRangeUs: unknown; pendingReasons: string[] };
  };
};
const sanitization = JSON.parse(fs.readFileSync(path.join(rerunRoot, 'sanitization.json'), 'utf8')) as {
  passed: boolean;
  forbiddenTokensFound: string[];
};
assert.equal(comparison.mediaSummary.allDecodeNow, true);
assert.equal(comparison.mediaSummary.allVideoDurationsWithinOneFrame, true);
assert.equal(comparison.mediaSummary.allCoordinateFramesMatch, true);
assert.equal(comparison.integrity.currentSourceHashesUnchanged, true);
assert.equal(comparison.integrity.productionDbUnchangedDuringRun, true);
assert.equal(comparison.samples.find(sample => sample.sampleId === 'S03')?.status, 'needs_evidence');
assert.equal(comparison.samples.find(sample => sample.sampleId === 'S04')?.status, 'needs_evidence');
assert.deepEqual(comparison.samples.find(sample => sample.sampleId === 'S01')?.ranges.exact,
  { startUs: 1_000_000, endUs: 6_700_000 });
assert.deepEqual(comparison.samples.find(sample => sample.sampleId === 'S02')?.ranges.exact,
  { startUs: 1_000_000, endUs: 6_450_000 });
assert.equal(comparison.samples.find(sample => sample.sampleId === 'S03')?.ranges.exact, null);
assert.equal(beforeAfter.calls.baseline.modelHttpAttempts, 17);
assert.equal(beforeAfter.calls.rerun.modelHttpAttempts, 19);
assert.deepEqual(beforeAfter.samples.find(sample => sample.sampleId === 'S02')?.beforeExact,
  { startUs: 1_800_000, endUs: 6_500_000 });
assert.deepEqual(beforeAfter.samples.find(sample => sample.sampleId === 'S02')?.afterExact,
  { startUs: 1_000_000, endUs: 6_450_000 });
assert.equal(fixReplay.s02RedundantHeadTrim.rawHeadEndpointUs, 800_000);
assert.equal(fixReplay.s02RedundantHeadTrim.finalStartUs, 1_000_000);
assert.match(fixReplay.s02RedundantHeadTrim.guardWarning ?? '', /未超过强制 1 秒内缩/);
assert.ok(Object.values(fixReplay.s02RedundantHeadTrim.checks).every(Boolean));
assert.ok(Object.values(fixReplay.s03ProvisionalRange.checks).every(Boolean));
assert.equal(fixReplay.s03ProvisionalRange.decision.status, 'needs_evidence');
assert.equal(fixReplay.s03ProvisionalRange.decision.finalRangeUs, null);
assert.equal(fixReplay.s03ProvisionalRange.decision.renderRangeUs, null);
assert.equal(sanitization.passed, true);
assert.deepEqual(sanitization.forbiddenTokensFound, []);
assert.match(html, /S02 final start 1\.000s/);
assert.match(html, /S03 tail uncertain/);
assert.match(html, /S04 regressed/);
assert.match(html, /19 Luna \/ 19 HTTP 200/);
assert.match(html, /7 ASR \/ 7 HTTP 200/);
assert.ok((html.match(/<video\b/g) ?? []).length >= 22);
for (const media of html.matchAll(/src="((?:media|real-run)\/[^"]+\.mp4)"/g)) {
  assert.equal(fs.existsSync(path.join(root, media[1])), true,
    `HTML points to missing media: ${media[1]}`);
}
assert.match(report, /S01/);
assert.match(report, /S02/);
assert.match(report, /两条旧人工范围/);
assert.match(report, /0\.0725/);
assert.match(report, /0\.12250/);
assert.ok(report.includes('完成数由 6/7 降至 5/7'), 'missing before/after completion count');
assert.match(report, /S03/);
assert.match(report, /uncertain/);
assert.ok(report.includes('| S02 raw=0.800s → final=1.000s | **PASS（确定性回放）**'));
assert.ok(report.includes('**S04 从自动完成退化为 `needs_evidence`**'));
assert.match(report, /生产 DB/);
assert.match(report, /不.*普遍|not.*general/i);
assert.match(report, /新增人工标签.*0/);
assert.match(report, /N01/);
const stageText = fs.readFileSync(path.join(rerunRoot, 'stage-observations.json'), 'utf8');
assert.doesNotMatch(stageText, /"systemPrompt"|"userPrompt"/);

console.log('luna 08 report: before/after, fix replay, failures, media and sanitization present');
