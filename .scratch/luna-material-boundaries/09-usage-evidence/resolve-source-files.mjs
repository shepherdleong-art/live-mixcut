import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const root = '.scratch/luna-material-boundaries/09-usage-evidence';
const manifest = JSON.parse(fs.readFileSync(`${root}/samples.frozen.json`, 'utf8'));
const baseSamples = JSON.parse(fs.readFileSync(
  'I:/实拍混剪工作台-PUIKIN/outputs/verification/gemini-material-input-comparison/samples.json', 'utf8'));
const baseById = new Map(baseSamples.map(item => [item.assetId, item]));
const db = new Database(`${root}/db-snapshot/data/workbench.db`, { readonly: true, fileMustExist: true });
const dataRoot = 'I:/LiveMixcutData';

function resolveLocation(assetId) {
  const row = db.prepare('select locationJson, mediaJson from live_mixcut_assets where id = ?').get(assetId);
  if (!row) return null;
  const location = JSON.parse(row.locationJson || '{}');
  const media = JSON.parse(row.mediaJson || '{}');
  let absolutePath = null;
  if (location.kind === 'linked' && location.absolutePath) absolutePath = location.absolutePath;
  if (location.kind === 'managed' && location.relativePath) {
    absolutePath = path.resolve(dataRoot, location.relativePath.replaceAll('\\', '/'));
  }
  return { location, media, absolutePath };
}

const rows = manifest.samples.map(sample => {
  const base = baseById.get(sample.assetId);
  const resolved = resolveLocation(sample.assetId);
  const absolutePath = base?.path ?? resolved?.absolutePath ?? null;
  let stat = null;
  try { stat = absolutePath ? fs.statSync(absolutePath) : null; } catch { stat = null; }
  return {
    sampleId: sample.sampleId,
    code: sample.code,
    assetId: sample.assetId,
    contentFingerprint: sample.contentFingerprint,
    frozenMediaPathField: sample.mediaPath,
    resolvedAbsolutePath: absolutePath,
    locationKind: resolved?.location?.kind ?? (base ? 'experiment-proxy' : null),
    displayName: resolved?.media?.displayName ?? base?.media?.displayName ?? sample.sourceName,
    exists: Boolean(stat),
    bytes: stat?.size ?? null,
    mtimeMs: stat ? Math.round(stat.mtimeMs) : null,
  };
});
db.close();
const output = {
  generatedAt: new Date().toISOString(),
  note: 'Post-freeze path resolution only. It does not change any observation or speech input used by the frozen runs. The frozen manifest stores binding.sourcePath, which is a display-relative path for added samples.',
  dataRoot,
  samples: rows,
};
fs.writeFileSync(`${root}/source-files.json`, `${JSON.stringify(output, null, 2)}\n`);
console.log(JSON.stringify({
  total: rows.length,
  exists: rows.filter(row => row.exists).length,
  missing: rows.filter(row => !row.exists).map(row => ({ sampleId: row.sampleId, path: row.resolvedAbsolutePath })),
  kinds: rows.reduce((map, row) => {
    map[row.locationKind] = (map[row.locationKind] ?? 0) + 1;
    return map;
  }, {}),
}, null, 2));
