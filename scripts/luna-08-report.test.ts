import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('docs/verification/luna-08-real-material-validation');
const htmlPath = path.join(root, 'index.html');
const reportPath = path.join(root, 'report.md');
const comparisonPath = path.join(
  root,
  'real-run/authorized-luna08-20261117-07/comparison.json',
);
assert.equal(fs.existsSync(htmlPath), true, 'missing playable comparison HTML');
assert.equal(fs.existsSync(reportPath), true, 'missing ticket-08 report');
assert.equal(fs.existsSync(comparisonPath), true, 'missing accepted-run comparison evidence');

const html = fs.readFileSync(htmlPath, 'utf8');
const report = fs.readFileSync(reportPath, 'utf8');
const comparison = JSON.parse(fs.readFileSync(comparisonPath, 'utf8')) as {
  mediaSummary: { allDecodeNow: boolean; allVideoDurationsWithinOneFrame: boolean; allCoordinateFramesMatch: boolean };
  integrity: { currentSourceHashesUnchanged: boolean; productionDbUnchangedDuringRun: boolean };
  samples: Array<{ sampleId: string; status: string; conflicts: string[] }>;
};
assert.equal(comparison.mediaSummary.allDecodeNow, true);
assert.equal(comparison.mediaSummary.allVideoDurationsWithinOneFrame, true);
assert.equal(comparison.mediaSummary.allCoordinateFramesMatch, true);
assert.equal(comparison.integrity.currentSourceHashesUnchanged, true);
assert.equal(comparison.integrity.productionDbUnchangedDuringRun, true);
assert.equal(comparison.samples.find(sample => sample.sampleId === 'S03')?.status, 'needs_evidence');
assert.match(html, /工程回放/);
assert.match(html, /真实效果/);
assert.match(html, /仍未解决|UNRESOLVED/);
assert.match(html, /17 \/ 17 HTTP 200/);
assert.match(html, /7 \/ 7 HTTP 200/);
assert.match(html, /S03 NEEDS EVIDENCE/);
assert.match(html, /头部误裁 0\.800s/);
assert.ok((html.match(/<video\b/g) ?? []).length >= 7);
assert.ok((html.match(/<video controls\b/g) ?? []).length >= 7);
for (const media of html.matchAll(/src="((?:media|real-run)\/[^"]+\.mp4)"/g)) {
  assert.equal(fs.existsSync(path.join(root, media[1])), true,
    `HTML points to missing media: ${media[1]}`);
}
assert.match(report, /S01/);
assert.match(report, /S02/);
assert.match(report, /只有两条|only two/i);
assert.match(report, /0\.0725/);
assert.match(report, /0\.30925/);
assert.match(report, /6\/7/);
assert.match(report, /S03/);
assert.match(report, /uncertain/);
assert.match(report, /生产 DB/);
assert.match(report, /不.*普遍|not.*general/i);
assert.match(report, /10 fps/);
assert.match(report, /新增.*独立样本.*0/);
assert.match(report, /N01/);

console.log('luna 08 report: playable comparison and explicit unresolved sections present');
