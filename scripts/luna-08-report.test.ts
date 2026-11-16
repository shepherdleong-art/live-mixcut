import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('docs/verification/luna-08-real-material-validation');
const htmlPath = path.join(root, 'index.html');
const reportPath = path.join(root, 'report.md');
assert.equal(fs.existsSync(htmlPath), true, 'missing playable comparison HTML');
assert.equal(fs.existsSync(reportPath), true, 'missing ticket-08 report');

const html = fs.readFileSync(htmlPath, 'utf8');
const report = fs.readFileSync(reportPath, 'utf8');
assert.match(html, /工程回放/);
assert.match(html, /真实效果/);
assert.match(html, /仍未解决|UNRESOLVED/);
assert.ok((html.match(/<video\b/g) ?? []).length >= 7);
assert.ok((html.match(/<video controls\b/g) ?? []).length >= 7);
for (const media of html.matchAll(/src="media\/([^"]+\.mp4)"/g)) {
  assert.equal(fs.existsSync(path.join(root, 'media', media[1])), true,
    `HTML points to missing media: ${media[1]}`);
}
assert.match(report, /S01/);
assert.match(report, /S02/);
assert.match(report, /只有两条|only two/i);
assert.match(report, /0\.0725/);
assert.match(report, /不.*普遍|not.*general/i);
assert.match(report, /10 fps/);
assert.match(report, /新增.*独立样本.*0/);
assert.match(report, /N01/);

console.log('luna 08 report: playable comparison and explicit unresolved sections present');
