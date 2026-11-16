import fs from 'node:fs';
import Database from 'better-sqlite3';

const db = new Database('.scratch/luna-material-boundaries/09-usage-evidence/db-snapshot/data/workbench.db',
  { readonly: true, fileMustExist: true });
const sourceCache = db.prepare(`select * from live_mixcut_formula_source_speech_cache
  where projectId = ? and contentFingerprint = ? order by createdAt desc limit 1`);

const classificationRows = db.prepare(`select c.*, col.projectId
  from live_mixcut_formula_material_folder_classifications c
  left join live_mixcut_formula_collections col on col.id = c.collectionId`).all();
const shape = (row) => ({
  collectionId: row.collectionId,
  assetId: row.assetId,
  projectId: row.projectId,
  contentFingerprint: row.contentFingerprint,
  source: row.source,
  method: row.method,
  status: row.status,
  folders: JSON.parse(row.foldersJson || '[]'),
  providerId: row.providerId,
  model: row.model,
  updatedAt: row.updatedAt,
});

const by = (rows, key) => {
  const map = new Map();
  for (const row of rows) {
    const value = typeof key === 'function' ? key(row) : row[key];
    map.set(value, (map.get(value) ?? 0) + 1);
  }
  return Object.fromEntries([...map.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
};

const currentVision = classificationRows.filter(row => row.source === 'vision' && row.method === 'folders/2');
const cachedObservation = classificationRows.filter(row => row.source === 'cached_observation');
const legacyVision = classificationRows.filter(row => row.source === 'vision' && row.method === 'folders/1');
const allVision = classificationRows.filter(row => row.source === 'vision');

function profileFor(row) {
  const binding = db.prepare(`select id, sourceName from live_mixcut_formula_asset_bindings
    where collectionId = ? and assetId = ?`).get(row.collectionId, row.assetId);
  const profile = binding ? db.prepare(`select sourceJson, contentJson from live_mixcut_formula_material_profiles
    where collectionId = ? and bindingId = ? order by revision desc limit 1`).get(row.collectionId, binding.id) : null;
  let source = {};
  try { source = profile ? JSON.parse(profile.sourceJson) : {}; } catch { /* ignore */ }
  return { binding, profile, source };
}

function speechFor(row) {
  const entry = sourceCache.get(row.projectId, row.contentFingerprint);
  if (!entry) return { status: 'missing', text: null, words: 0 };
  let parsed = {};
  try { parsed = JSON.parse(entry.transcriptJson); } catch { /* ignore */ }
  return { status: entry.status, text: parsed.text ?? null, words: parsed.words?.length ?? 0 };
}

const visionRows = currentVision.map(row => {
  const { source } = profileFor(row);
  const filename = source.filename ?? '';
  return {
    ...shape(row),
    plannedLine: source.voLine ?? null,
    filenameHasQuotedLine: /[“"](.+?)[”"]/.test(filename) || source.voLine !== null,
    materialFields: Boolean(source.table),
  };
});
const allVisionRows = allVision.map(row => {
  const { source } = profileFor(row);
  const filename = source.filename ?? '';
  return {
    ...shape(row),
    plannedLine: source.voLine ?? null,
    filenameHasQuotedLine: /[“"](.+?)[”"]/.test(filename) || source.voLine !== null,
  };
});
const cachedRows = cachedObservation.map(row => {
  const { source } = profileFor(row);
  return {
    ...shape(row),
    plannedLine: source.voLine ?? null,
    speech: speechFor(row),
  };
});

const manualSets = db.prepare(`select s.collectionId, s.assetId, s.revision, s.updatedAt,
  group_concat(f.folder, ',') as folders, b.sourceName, b.logicalCode
  from live_mixcut_formula_material_folder_sets s
  left join live_mixcut_formula_material_folders f
    on f.collectionId = s.collectionId and f.assetId = s.assetId
  left join live_mixcut_formula_asset_bindings b
    on b.collectionId = s.collectionId and b.assetId = s.assetId
  where s.origin = 'manual'
  group by s.collectionId, s.assetId`).all();

const speechRefs = db.prepare(`select source, plannedLine, actualText
  from live_mixcut_formula_material_speech_references`).all();
const plannedActual = speechRefs.filter(row => row.plannedLine?.trim() && row.actualText?.trim());
const differing = plannedActual.filter(row =>
  row.plannedLine.trim().replace(/[，。！？、,.!?\s]/g, '') !== row.actualText.trim().replace(/[，。！？、,.!?\s]/g, ''));

const report = {
  generatedAt: new Date().toISOString(),
  dbSnapshot: {
    path: 'ignored experiment snapshot (.scratch/.../db-snapshot/data/workbench.db)',
    sourceDbSha256: '01BDF10D7886A15F1246A15DCD0DD0F68D7AB5B363C0904DC1629D0F012062A1',
  },
  analyses: db.prepare(`select json_extract(analysisJson, '$.method') as method, count(*) as n
    from live_mixcut_formula_material_analysis group by method`).all(),
  classifications: {
    total: classificationRows.length,
    bySourceMethodStatus: by(classificationRows, row => `${row.source}/${row.method}/${row.status}`),
    currentVisionFolders2: visionRows.length,
    currentVisionFolders2WithPlannedLineInFilename: visionRows.filter(row => row.filenameHasQuotedLine).length,
    allVision: allVisionRows.length,
    allVisionWithPlannedLineInFilename: allVisionRows.filter(row => row.filenameHasQuotedLine).length,
    allVisionByMethod: by(allVisionRows, 'method'),
    allVisionByProviderModel: by(allVisionRows, row => `${row.providerId ?? 'null'}/${row.model ?? 'null'}`),
    cachedObservation: cachedRows.length,
    cachedObservationWithTranscribedSpeech: cachedRows.filter(row => row.speech.status === 'transcribed'
      && row.speech.words > 0).length,
    cachedObservationWithNoSpeech: cachedRows.filter(row => row.speech.status === 'no_speech').length,
    cachedObservationMissingSpeech: cachedRows.filter(row => row.speech.status === 'missing').length,
    cachedObservationAssignedWithTranscribedSpeech: cachedRows.filter(row => row.status === 'assigned'
      && row.speech.status === 'transcribed' && row.speech.words > 0).length,
    legacyVisionFolders1: legacyVision.length,
  },
  manualFolderSets: {
    count: manualSets.length,
    rows: manualSets,
  },
  speechCache: db.prepare(`select status, count(*) as n from live_mixcut_formula_source_speech_cache group by status`).all(),
  speechReferences: {
    total: speechRefs.length,
    bySource: by(speechRefs, 'source'),
    plannedAndActual: plannedActual.length,
    differingIgnoringPunctuation: differing.length,
  },
};
fs.writeFileSync('.scratch/luna-material-boundaries/09-usage-evidence/audit.json',
  `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
db.close();
