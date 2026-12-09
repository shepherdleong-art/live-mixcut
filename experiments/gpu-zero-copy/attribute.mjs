/**
 * 代价归因（不是主计时，仅用于拆开「哪一步把时间吃掉了」）：
 *   current-nopkg      现行链去掉包装叠加（封面 geq 是 30s 全程 CPU geq）
 *   gpu-norot          原型跳过旋转回传（画面朝向错误，仅计时；量化 transform 回传代价）
 *   gpu-nolut          原型跳过 LUT 回传（同上）
 *   gpu-nocover        原型去掉封面层/淡出（量化全画幅透明层上传代价）
 */
import fs from 'node:fs';
import path from 'node:path';
import { evidenceRoot } from './lib/util.mjs';
import { renderOnce, loadManifest } from './render.mjs';
import { loadProductionOverlayFilter, sampleDir } from './lib/graph.mjs';

await loadProductionOverlayFilter();
const manifest = loadManifest();
const outDir = path.join(evidenceRoot(), 'attribute');
fs.mkdirSync(outDir, { recursive: true });

async function measure(label, pipeline, mutate, options = {}) {
  const local = JSON.parse(JSON.stringify(manifest));
  mutate?.(local);
  const outPath = path.join(outDir, `${label}.mp4`);
  // 直接复用 renderOnce 的计时口径，但允许传入变体 graph 参数
  const result = await renderOnce({ manifest: local, pipeline, outPath, graphOptions: options });
  console.log(`[attribute] ${label}: ${result.elapsedMs} ms (frames=${result.verification.frames} ok=${result.verification.ok})`);
  return { label, pipeline, elapsedMs: result.elapsedMs, frames: result.verification.frames, options };
}

const results = [];
results.push(await measure('current-nopkg', 'current', null, { packaging: false }));
results.push(await measure('gpu-norot', 'gpu', null, { skipRotationReadback: true }));
results.push(await measure('gpu-nolut', 'gpu', (m) => { m.clips.forEach((clip) => { clip.lut = false; }); m.colorFragments.on = m.colorFragments.off; }));
results.push(await measure('gpu-nocover', 'gpu', (m) => {
  m.cover.fade.frames = [];
  m.cover.layerPng = path.join(sampleDir(), 'assets', 'subtitles', path.basename(m.subtitles[0].pngPath));
  m.cover.layerBytes = 0;
}));

const report = {
  schemaVersion: 'gpu-zero-copy-attribute/1',
  measuredAt: new Date().toISOString(),
  note: '归因用变体，产物画质不正确（gpu-norot 方向错、current-nopkg 少包装），只看时间差',
  baseline: {
    current: JSON.parse(fs.readFileSync(path.join(evidenceRoot(), 'bench', 'current-cold.json'), 'utf8')).items[0].elapsedMs,
    gpu: JSON.parse(fs.readFileSync(path.join(evidenceRoot(), 'bench', 'gpu-cold.json'), 'utf8')).items[0].elapsedMs,
  },
  results,
};
fs.writeFileSync(path.join(outDir, 'attribute.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(JSON.stringify(report, null, 2));
