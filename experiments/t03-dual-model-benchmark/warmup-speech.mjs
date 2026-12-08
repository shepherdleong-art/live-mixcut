/**
 * 原声缓存补齐：G05–G10 在生产库里没有可冻结的在线识别缓存行。
 *
 * 纪律：
 *   1. 只为这 6 条各跑**一次**在线识别（走仓库现有 ASR 适配器），不重复、不每组各跑；
 *   2. 结果写进一个一次性项目，再按内容指纹照抄到四个组项目里，四组缓存完全一致；
 *   3. 补齐后把新增行追加进冻结文件，并更新冻结摘要，保证四组用的是同一份缓存。
 *
 * 用法：node --import ./experiments/offline-benchmark/lib/alias-hook.mjs \
 *        experiments/t03-dual-model-benchmark/warmup-speech.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { applyEnv } from './lib/env.mjs';
import { DOCS_FROZEN_DIR, FROZEN_DIR, OUTPUT_DIR } from './lib/paths.mjs';
import { SAMPLES, samplePath } from '../../experiments/offline-benchmark/lib/samples.mjs';

applyEnv();
const root = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, 'groups.json'), 'utf8'));
process.env.LIVE_MIXCUT_DATA_ROOT = root.dataRoot;
process.env.CREATIVE_STUDIO_DATA_ROOT = root.dataRoot;
process.env.CREATIVE_STUDIO_LITELLM_PORT = '4011';

const log = message => console.log(`[speech] ${message}`);
const frozen = JSON.parse(fs.readFileSync(path.join(FROZEN_DIR, 'asr-cache.json'), 'utf8'));
const missing = frozen.missing ?? [];
if (!missing.length) {
  log('冻结缓存已完整，无需补齐');
  process.exit(0);
}

const { getDb } = await import('../../lib/db.ts');
const projects = await import('../../lib/live-mixcut/projects.ts');
const batches = await import('../../lib/live-mixcut/batches.ts');
const mediaCatalog = await import('../../lib/live-mixcut/media-catalog.ts');
const bindingsLib = await import('../../lib/live-mixcut/formula/material-bindings.ts');
const { verifyFormulaCandidateCached } = await import('../../lib/live-mixcut/formula/candidate-cache.ts');
const { analyzeFormulaSourceSpeech } = await import('../../lib/live-mixcut/formula/source-speech.ts');
const { captureFormulaSpeechService, resolveFormulaSpeechService } = await import('../../lib/live-mixcut/formula/speech-provider.ts');
const { saveFormulaSourceSpeechCache } = await import('../../lib/live-mixcut/formula/speech-cache.ts');

const db = getDb();
const service = captureFormulaSpeechService();
if (!service.configured) throw new Error('原声识别服务未配置');
const identityJson = JSON.stringify(service.identity);
log(`语音服务身份已捕获（configured=true）`);

// 一次性项目：只做 ASR 补齐，不参与四组计分。
let projectId = db.prepare("SELECT id FROM live_mixcut_projects WHERE name LIKE '%ASR-WARMUP%' ORDER BY createdAt DESC LIMIT 1").get()?.id;
if (!projectId) {
  const project = projects.createLiveMixcutProject(db, { storeCode: 'B店', productCode: 'XM1A-ASR-WARMUP', editorName: 'T03-Agent' });
  projectId = project.id;
}
const batch = batches.createLiveMixcutBatch(db, projectId, { name: 'T03 ASR warmup', copyInputs: false });
const adapter = resolveFormulaSpeechService(service);
const controller = new AbortController();

for (const sampleId of missing) {
  const sample = SAMPLES.find(entry => entry.id === sampleId);
  const file = samplePath(sample);
  const name = path.basename(file);
  const existing = db.prepare(`SELECT contentFingerprint FROM live_mixcut_assets WHERE projectId=? AND id IN
    (SELECT assetId FROM live_mixcut_asset_sources WHERE sourceKind='linked')`).all(projectId);
  const assetId = await mediaCatalog.registerLinkedFile(db, projectId, file, name);
  const binding = db.transaction(() => bindingsLib.registerFormulaAssetBinding(db, projectId, batch.id, {
    assetId, sourcePath: bindingsLib.normalizeFormulaSourcePath(name), assignDefaultCode: true,
  })).immediate();
  const candidate = await verifyFormulaCandidateCached(db, projectId, binding.assetId, binding.contentFingerprint,
    mediaCatalog.listAssetSources(db, binding.assetId).map(source => ({ id: source.id, location: source.locationJson })),
    controller.signal, { fast: true });
  if (!candidate) throw new Error(`${sampleId} 原片无法核验`);
  const started = Date.now();
  const result = await analyzeFormulaSourceSpeech(db, projectId, {
    assetId: binding.assetId,
    contentFingerprint: binding.contentFingerprint,
    sources: [{ id: candidate.sourceId, location: candidate.location }],
    candidate,
  }, {
    ...adapter,
    transcribe: input => adapter.transcribe({ ...input, retryDelaysMs: [] }),
  }, controller.signal);
  const saved = saveFormulaSourceSpeechCache(db, projectId, {
    contentFingerprint: binding.contentFingerprint, serviceIdentityJson: identityJson, result,
  });
  log(`${sampleId} → status=${saved?.status ?? result.status} ${Date.now() - started}ms fp=${binding.contentFingerprint.slice(0, 14)} asset=${existing.length}条既有素材`);
}

// 新增行：从一次性项目读回来，追加进冻结清单。
const added = [];
for (const sampleId of missing) {
  const sample = SAMPLES.find(entry => entry.id === sampleId);
  const fp = db.prepare(`SELECT contentFingerprint FROM live_mixcut_assets a WHERE a.projectId=? AND EXISTS (
    SELECT 1 FROM live_mixcut_asset_sources s WHERE s.assetId=a.id AND s.sourceKind='linked')`).all(projectId);
  void fp;
  const bindingRow = db.prepare(`SELECT b.contentFingerprint FROM live_mixcut_formula_asset_bindings b
    JOIN live_mixcut_formula_collections c ON c.id=b.collectionId
    WHERE c.projectId=? AND b.sourceName=?`).get(projectId, path.basename(samplePath(sample)));
  if (!bindingRow) { log(`${sampleId} 绑定缺失，跳过`); continue; }
  const row = db.prepare(`SELECT projectId,contentFingerprint,serviceIdentityJson,mediaDurationUs,status,transcriptJson,createdAt
    FROM live_mixcut_formula_source_speech_cache WHERE projectId=? AND contentFingerprint=?`).get(projectId, bindingRow.contentFingerprint);
  if (!row) { log(`${sampleId} 缓存未写入，跳过`); continue; }
  added.push({ id: sampleId, sourceProjectId: row.projectId, contentFingerprint: row.contentFingerprint,
    serviceIdentityJson: row.serviceIdentityJson, mediaDurationUs: row.mediaDurationUs, status: row.status,
    transcriptJson: row.transcriptJson, createdAt: row.createdAt, origin: 't03_asr_warmup' });
}

frozen.rows.push(...added);
frozen.missing = frozen.missing.filter(id => !added.some(row => row.id === id));
frozen.provenance = {
  ...(frozen.provenance ?? {}),
  warmup: 'G05–G10 在生产库没有缓存行，由 warmup-speech.mjs 在一次在线识别后写入并冻结（6 次 ASR 调用，四组共用）',
};
for (const dir of [FROZEN_DIR, DOCS_FROZEN_DIR]) {
  fs.writeFileSync(path.join(dir, 'asr-cache.json'), `${JSON.stringify(frozen, null, 2)}\n`, 'utf8');
}

// 把 6 条缓存照抄进四个组项目（四组缓存必须完全一致）。
const groupRows = Object.values(root.groups);
let copied = 0;
const insert = db.prepare(`INSERT INTO live_mixcut_formula_source_speech_cache
  (id,projectId,contentFingerprint,serviceIdentityJson,mediaDurationUs,status,transcriptJson,createdAt)
  VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(projectId,contentFingerprint,serviceIdentityJson) DO NOTHING`);
db.transaction(() => {
  for (const group of groupRows) {
    for (const row of added) {
      insert.run(crypto.randomUUID(), group.projectId, row.contentFingerprint, row.serviceIdentityJson,
        row.mediaDurationUs, row.status, row.transcriptJson, new Date().toISOString());
      copied += 1;
    }
  }
})();

// 更新冻结摘要里的哈希与计数。
const summaryPath = path.join(DOCS_FROZEN_DIR, 'freeze-summary.json');
const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
const asrPath = path.join(DOCS_FROZEN_DIR, 'asr-cache.json');
summary.artifacts = summary.artifacts.map(item => item.file === 'asr-cache.json'
  ? { file: item.file, sha256: crypto.createHash('sha256').update(fs.readFileSync(asrPath)).digest('hex'), bytes: fs.statSync(asrPath).size }
  : item);
summary.counts.asrCacheRows = frozen.rows.length;
summary.counts.asrCacheMissing = frozen.missing;
summary.counts.asrWarmupCalls = added.length;
summary.counts.asrWarmupSamples = added.map(row => row.id);
fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
fs.copyFileSync(summaryPath, path.join(FROZEN_DIR, 'freeze-summary.json'));
console.log(JSON.stringify({ ok: true, added: added.map(row => ({ id: row.id, status: row.status })), copiedIntoGroups: copied }, null, 2));
