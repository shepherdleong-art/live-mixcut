/**
 * PS838 鐪熺墖楠屾敹锛堟墜鍔ㄨ窇锛屼笉鍦ㄨ嚜鍔ㄥ寲娴嬭瘯闆嗛噷锛夈€? *
 * 鐢ㄧ湡瀹炵礌鏉愮洰褰曚笌鐪熷疄杈呭姪 AI 鏈嶅姟璺戙€屽噯澶囩礌鏉?鈫?閫愬彞閰嶉暅 鈫?鎺掓椂闂淬€嶏紝
 * 鍙妸鏁版嵁鏍归殧绂诲埌鏈湴缂撳瓨锛屼笉纰扮敤鎴风殑 %APPDATA% 鏁版嵁銆? *
 * 鐢ㄦ硶锛? *   node scripts/ps838-live-acceptance.manual.ts [--root <闅旂鏁版嵁鏍?] [--limit <绱犳潗鏁?]
 *   PS838_DIR 鎸囧畾绱犳潗鐩綍锛岄粯璁?H:\2026\鍗佷簩鏈圓I\20261204-PS838
 *
 * 鐪熻皟妯″瀷浼氫骇鐢熻垂鐢紱鑴氭湰姣忎竴姝ラ兘鎶婅€楁椂涓庤皟鐢ㄦ鏁版墦鍗板嚭鏉ャ€? */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

// 鐩存帴璺?.ts 鏃舵寜 Next 鐨?`@/` 鍒悕瑙ｆ瀽妯″潡锛屽拰娴嬭瘯鑴氭湰鍚屼竴濂?loader銆?register('./typescript-extension-loader.mjs', import.meta.url);

const args = process.argv.slice(2);
function argOf(name: string): string | null {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
}

const sourceDir = process.env.PS838_DIR ?? 'H:\\2026\\鍗佷簩鏈圓I\\20261204-PS838';
const root = path.resolve(argOf('--root') ?? path.join('.cache', 'ps838-live'));
const limit = Number(argOf('--limit') ?? '3');
const appDataRoot = path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'LiveMixcut');

// 闅旂鏁版嵁鏍癸細鐪熷疄鏈嶅姟鍑嵁浠嶄粠鐢ㄦ埛鐜版湁鐨?.env.local 璇伙紝涓嶅鍒躲€佷笉钀界洏銆?fs.mkdirSync(root, { recursive: true });
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
delete process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const envFile = path.join(appDataRoot, '.env.local');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}

const started = Date.now();
function logStep(message: string): void {
  console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${message}`);
}

// 鏁版嵁鏍瑰竷灞€鍜屾闈㈢涓€鑷达細<root>/data/workbench.db + <root>/storage銆?// 鐢ㄥ簲鐢ㄨ嚜宸辩殑 getDb()锛岃繖鏍峰簲鐢ㄧ骇琛紙渚涘簲鍟嗐€侀厤涔愩€佺垎鏂囨ā鏉匡級鍜屾寮忚繍琛屽畬鍏ㄥ悓鏋勩€?fs.mkdirSync(path.join(root, 'data'), { recursive: true });
const { getDb } = await import('../lib/db.ts');
const db = getDb();

const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { registerLinkedSource } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
const { resolveVideoContentModel, listVideoContentModels } = await import('../lib/media-core/adapters/video-analysis.ts');

const readiness = await checkBatchProductionReadiness({ ...schemaUpgradeRuntimePaths(root), db });
logStep(`schema ${readiness.schemaState ?? '?'} available=${readiness.available}`);

/**
 * 闅旂鏁版嵁鏍归噷鍙湁鍐呯疆渚涘簲鍟嗙殑绌哄３銆傜湡璺戣鐢ㄧ敤鎴峰凡缁忛厤濂界殑妯″瀷銆佽瘑鍒拰閰嶉煶鏈嶅姟锛? * 鎵€浠ュ彧鎶婅繖浜涢厤缃〃鎷疯繃鏉ワ紱椤圭洰銆佹壒娆°€佺礌鏉愬拰鎴愮墖涓€寰嬩笉鎷凤紝楠屾敹鏁版嵁浠嶇劧鍙湪鏈洰褰曘€? */
function copyProviderSettings(): void {
  const userDb = path.join(appDataRoot, 'data', 'workbench.db');
  if (!fs.existsSync(userDb)) { logStep('user db missing, skip provider copy'); return; }
  db.prepare('ATTACH DATABASE ? AS userdb').run(userDb);
  try {
    const tables = ['script_providers', 'live_mixcut_asr_providers', 'final_edit_tts_providers',
      'live_mixcut_viral_template_libraries', 'live_mixcut_viral_template_entries'];
    for (const table of tables) {
      const exists = db.prepare('SELECT 1 FROM userdb.sqlite_master WHERE type=? AND name=?').get('table', table);
      if (!exists) continue;
      const columns = (db.prepare(`PRAGMA userdb.table_info(${table})`).all() as Array<{ name: string }>)
        .map(column => column.name);
      const list = columns.join(',');
      db.prepare(`INSERT OR REPLACE INTO main.${table} (${list}) SELECT ${list} FROM userdb.${table}`).run();
      logStep(`copied ${table}`);
    }
  } finally {
    db.prepare('DETACH DATABASE userdb').run();
  }
}
copyProviderSettings();

const available = await listVideoContentModels();
logStep(`available vision models: ${available.map(item => `${item.id}:${item.model}`).join(', ') || '(none)'}`);

const projectId = 'ps838-live';
{
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_projects (id,name,productName,exportDirName,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    .run(projectId, 'PS838 鐪熺墖楠屾敹', '浜戞湹娌欏彂 PS838', 'PS838-鐪熺墖楠屾敹', now, now);
}
const batchId = createBatchProduction(db, projectId, 'PS838 鐪熺墖楠屾敹', undefined, { planningMode: 'formula' });
logStep(`batch ${batchId}`);

const files = fs.readdirSync(sourceDir)
  .filter(name => /^IMG_\d+\.MP4$/i.test(name))
  .sort()
  // 瑙勬牸鐐瑰悕鐨?IMG_1074 蹇呴』杩涙牱鏈紱鍏朵綑鎸夐『搴忓彇澶?limit 鏉°€?  .sort((left, right) => Number(left.includes('1074') ? -1 : 1) - Number(right.includes('1074') ? -1 : 1));
const picked = files.slice(0, Math.max(1, limit));
logStep(`picked ${picked.length}: ${picked.join(', ')}`);

const bindings: Array<{ fileName: string; assetId: string; bindingId: string }> = [];
for (const fileName of picked) {
  const absolutePath = path.join(sourceDir, fileName);
  const assetId = await registerLinkedSource(db, projectId, { filePath: absolutePath, displayName: fileName });
  // 编号公式按素材编号取用：原路径登记负责真实位置，绑定只记素材库里的相对名。
  const binding = registerFormulaAssetBinding(db, projectId, batchId, { assetId, sourcePath: fileName, assignDefaultCode: true });
  bindings.push({ fileName, assetId, bindingId: binding.id });
}
logStep(`registered ${bindings.length} linked sources`);

const providerId = process.env.PS838_VISION_PROVIDER ?? 'gpt';
const model = await resolveVideoContentModel(providerId);
logStep(`vision model ${model.name} 路 ${model.model}`);

const before = readFormulaMaterialNotes(db, projectId, batchId);
const analysisStarted = Date.now();
const notes = await organizeFormulaMaterialNotes(db, projectId, batchId,
  { expectedRevision: before.revision }, model);
logStep(`analysis run ${notes.run?.state} in ${((Date.now() - analysisStarted) / 1000).toFixed(1)}s`);

for (const item of notes.items) {
  const analysis = item.analysis;
  console.log(JSON.stringify({
    fileName: item.source.filename,
    code: item.source.logicalCode,
    description: analysis?.description?.slice(0, 120) ?? null,
    durationUs: analysis?.durationUs ?? null,
    usable: analysis ? [analysis.usableInUs, analysis.usableOutUs] : null,
    action: analysis?.action ?? null,
    folders: item.folders ?? null,
    speech: item.speech?.text ?? null,
    boundary: item.automaticBoundary?.status ?? null,
  }));
}

const report = {
  root, sourceDir, batchId,
  provider: { id: providerId, model: model.model },
  run: notes.run,
  items: notes.items.map(item => ({
    fileName: item.source.filename, code: item.source.logicalCode,
    description: item.analysis?.description ?? null,
    durationUs: item.analysis?.durationUs ?? null,
    usableInUs: item.analysis?.usableInUs ?? null, usableOutUs: item.analysis?.usableOutUs ?? null,
    action: item.analysis?.action ?? null, folders: item.folders ?? null,
    speechText: item.speech?.text ?? null, automaticBoundary: item.automaticBoundary ?? null,
  })),
  evidenceHash: createHash('sha256').update(JSON.stringify(notes.items.map(item => item.source.filename))).digest('hex').slice(0, 16),
};
const evidenceDir = path.join('.cache', 'ps838-live-evidence');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, `probe-${limit}.json`), JSON.stringify(report, null, 2));
logStep(`evidence .cache/ps838-live-evidence/probe-${limit}.json`);
db.close();


