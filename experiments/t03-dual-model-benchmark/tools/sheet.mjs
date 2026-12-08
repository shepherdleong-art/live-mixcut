/**
 * 联系表工具：按「编号@秒」抽帧并拼成一张图，供执行者回看画面证据。
 *
 * 用法：node experiments/t03-dual-model-benchmark/tools/sheet.mjs <输出文件> G01@4.7 G06@4.6 ...
 * 只读原片，产物写到传入路径（建议 I:\t03-runs\evidence\ 下）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { extractFrame, contactSheet } from '../lib/frames.mjs';
import { SAMPLES, samplePath } from '../../../experiments/offline-benchmark/lib/samples.mjs';

const [outPath, ...specs] = process.argv.slice(2);
if (!outPath || !specs.length) {
  console.error('用法：node tools/sheet.mjs <输出文件> <编号>@<秒> ...');
  process.exit(2);
}

const evidenceDir = path.join(path.dirname(outPath), 'frames');
fs.mkdirSync(evidenceDir, { recursive: true });

const items = [];
for (const spec of specs) {
  const [id, atRaw] = spec.split('@');
  const sample = SAMPLES.find(entry => entry.id === id);
  if (!sample) throw new Error(`未知编号：${id}`);
  const at = Number(atRaw);
  const image = path.join(evidenceDir, `${id}-${at}s.jpg`);
  extractFrame(samplePath(sample), at, image, 560);
  items.push({ image });
  console.log(`${id} @${at}s → ${image}`);
}
const sheet = contactSheet(items, outPath, Math.min(3, items.length));
console.log(JSON.stringify(sheet));
