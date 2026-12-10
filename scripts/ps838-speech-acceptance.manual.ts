/**
 * PS838 真片：素材清单与真实原声识别（不需要画面理解模型）。
 *
 * 用真实素材目录跑「原路径登记 → 原片核验 → 真实 ASR」，把每条的实际台词和
 * 台词时间区间落到证据文件里。画面理解（皮面纹理、倚靠动作等）依赖视觉模型，
 * 不在这个脚本的范围。
 *
 * 用法：
 *   node scripts/ps838-speech-acceptance.manual.ts [--limit 90] [--root <隔离数据根>]
 *   PS838_DIR 指定素材目录，默认 H:\2026\十二月AI\20261204-PS838
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

const args = process.argv.slice(2);
function argOf(name: string): string | null {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
}

const sourceDir = process.env.PS838_DIR ?? 'H:\\2026\\十二月AI\\20261204-PS838';
const root = path.resolve(argOf('--root') ?? path.join('.cache', 'ps838-live'));
const limit = Number(argOf('--limit') ?? '90');
const appDataRoot = path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'LiveMixcut');

fs.mkdirSync(path.join(root, 'data'), { recursive: true });
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const envFile = path.join(appDataRoot, '.env.local');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}

const started = Date.now();
const log = (message: string): void => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${message}`);

const { getDb } = await import('../lib/db.ts');
const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { registerLinkedSource } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding, getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { analyzeFormulaSourceSpeech } = await import('../lib/live-mixcut/formula/source-speech.ts');
const { resolveFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');

const db = getDb();
db.pragma('foreign_keys=ON');
{
  const userDb = path.join(appDataRoot, 'data', 'workbench.db');
  if (fs.existsSync(userDb)) {
    db.prepare('ATTACH DATABASE ? AS userdb').run(userDb);
    try {
      for (const table of ['script_providers', 'live_mixcut_asr_providers', 'final_edit_tts_providers']) {
        const exists = db.prepare('SELECT 1 FROM userdb.sqlite_master WHERE type=? AND name=?').get('table', table);
        if (!exists) continue;
        const columns = (db.prepare(`PRAGMA userdb.table_info(${table})`).all() as Array<{ name: string }>)
          .map(column => column.name).join(',');
        db.prepare(`INSERT OR REPLACE INTO main.${table} (${columns}) SELECT ${columns} FROM userdb.${table}`).run();
      }
    } finally {
      db.prepare('DETACH DATABASE userdb').run();
    }
  }
}

const readiness = await checkBatchProductionReadiness({ ...schemaUpgradeRuntimePaths(root), db });
log(`schema ${readiness.schemaState} available=${readiness.available}`);

const projectId = 'ps838-live';
const now = new Date().toISOString();
db.prepare(`INSERT INTO live_mixcut_projects (id,name,productName,exportDirName,createdAt,updatedAt)
  VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
  .run(projectId, 'PS838 真片验收', '云朵沙发 PS838', 'PS838-真片验收', now, now);

// 已有批次就复用，避免每次重跑都新建一个空批次。
const existingBatch = db.prepare(`SELECT id FROM live_mixcut_productions WHERE projectId=? AND name=?
  ORDER BY createdAt DESC LIMIT 1`).get(projectId, 'PS838 真片验收') as { id: string } | undefined;
const batchId = existingBatch?.id
  ?? createBatchProduction(db, projectId, 'PS838 真片验收', undefined, { planningMode: 'formula' });
log(`batch ${batchId}`);

const files = fs.readdirSync(sourceDir).filter(name => /^IMG_\d+\.MP4$/i.test(name)).sort().slice(0, Math.max(1, limit));
log(`files ${files.length}`);

for (const fileName of files) {
  const absolutePath = path.join(sourceDir, fileName);
  const assetId = await registerLinkedSource(db, projectId, {
    filePath: absolutePath, displayName: fileName,
  });
  // 真实导入入口会给缺编号的原片分配稳定的软件编号（M1、M2…）。
  await registerFormulaAssetBinding(db, projectId, batchId, {
    assetId, sourcePath: fileName, assignDefaultCode: true,
  });
}

const { captureFormulaSpeechService } = await import('../lib/live-mixcut/formula/speech-provider.ts');
const capturedService = captureFormulaSpeechService();
const adapter = resolveFormulaSpeechService(capturedService);
log(`speech service ${adapter.configured ? 'configured' : 'NOT configured'}`);
const signal = new AbortController().signal;
const outcomes: Array<Record<string, unknown>> = [];
const freshIndex = getFormulaMaterialIndex(db, projectId, batchId);
log(`index bindings ${freshIndex.bindings.length}, with code ${freshIndex.bindings.filter(item => item.logicalCode).length}`);
const bindings = freshIndex.bindings
  .filter(binding => binding.logicalCode && !binding.excludedReason)
  .sort((left, right) => String(left.logicalCode).localeCompare(String(right.logicalCode), 'en', { numeric: true }));

for (const binding of bindings) {
  const sources = db.prepare(`SELECT id, locationJson FROM live_mixcut_asset_sources WHERE assetId=?`)
    .all(binding.assetId) as Array<{ id: string; locationJson: string }>;
  const sourceList = sources.map(source => ({ id: source.id, location: JSON.parse(source.locationJson) as never }));
  if (!sourceList.length) continue;
  const speechStarted = Date.now();
  try {
    const result = await analyzeFormulaSourceSpeech(db, projectId, {
      assetId: binding.assetId,
      contentFingerprint: binding.contentFingerprint,
      sources: sourceList,
      plannedLine: null,
    }, adapter, signal);
    outcomes.push({
      code: binding.logicalCode, fileName: binding.sourceName, status: result.status,
      reason: 'reason' in result ? (result as { reason?: string | null }).reason ?? null : null,
      message: 'message' in result ? (result as { message?: string | null }).message ?? null : null,
      text: 'text' in result ? (result as { text?: string | null }).text ?? null : null,
      words: 'words' in result
        ? ((result as unknown as { words?: Array<{ text: string; startUs: number; endUs: number }> }).words ?? [])
          .map(word => ({ text: word.text, startUs: word.startUs, endUs: word.endUs }))
        : null,
      mediaDurationUs: 'mediaDurationUs' in result
        ? (result as { mediaDurationUs?: number | null }).mediaDurationUs ?? null : null,
      speechMs: Date.now() - speechStarted,
    });
  } catch (error) {
    outcomes.push({ code: binding.logicalCode, fileName: binding.sourceName, status: 'threw',
      message: error instanceof Error ? error.message : String(error), speechMs: Date.now() - speechStarted });
  }
  const last = outcomes.at(-1)!;
  log(`${String(last.code).padEnd(5)} ${String(last.status).padEnd(16)} ${String(last.text ?? last.message ?? '').slice(0, 40)}`);
}

const spoken = outcomes.filter(item => item.status === 'transcribed');
const evidenceDir = path.join('.cache', 'ps838-live-evidence');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'speech-acceptance.json'), JSON.stringify({
  sourceDir, root, batchId, generatedAt: new Date().toISOString(),
  files: outcomes.length, transcribed: spoken.length,
  speechService: { configured: adapter.configured }, items: outcomes,
}, null, 2));

log(`transcribed ${spoken.length}/${outcomes.length}`);
console.log('\n--- 识别到台词的原片');
for (const item of spoken) {
  const words = (item.words as Array<{ startUs: number; endUs: number }> | null) ?? [];
  const range = words.length ? `${(words[0]!.startUs / 1e6).toFixed(2)}–${(words.at(-1)!.endUs / 1e6).toFixed(2)}s` : '';
  console.log(`${item.code}\t${item.fileName}\t${range}\t${item.text}`);
}
log('evidence .cache/ps838-live-evidence/speech-acceptance.json');
process.exit(0);

