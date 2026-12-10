/**
 * PS838 真片：画面分析（用公司网关的 DeepSeek 视觉模型）。
 *
 * 用真实素材目录与真实公司网关跑「原路径登记 → 原片核验 → 画面分析」，
 * 把每条的说明、动作打点、有效片段和用途落到证据文件里。
 *
 * 用法：
 *   node scripts/ps838-live-acceptance.manual.ts [--files IMG_1026.MP4,IMG_1041.MP4]
 *   node scripts/ps838-live-acceptance.manual.ts [--limit 6]
 *   PS838_DIR 指定素材目录，默认 H:\2026\十二月AI\20261204-PS838
 *   PS838_GATEWAY 指定公司网关端口，默认 4001（工作台启动器监听的端口）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

// 直接跑 .ts 时按 Next 的 `@/` 别名解析模块，和测试脚本同一套 loader。
register('./typescript-extension-loader.mjs', import.meta.url);

const args = process.argv.slice(2);
function argOf(name: string): string | null {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? null : null;
}

const sourceDir = process.env.PS838_DIR ?? 'H:\\2026\\十二月AI\\20261204-PS838';
const root = path.resolve(argOf('--root') ?? path.join('.cache', 'ps838-live'));
const limit = Number(argOf('--limit') ?? '6');
const wanted = argOf('--files');
const gatewayPort = process.env.PS838_GATEWAY ?? '4001';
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

// 数据根布局和桌面端一致：<root>/data/workbench.db + <root>/storage。
// 用应用自己的 getDb()，应用级表（供应商、配乐、爆文模板）才和正式运行同构。
const { getDb } = await import('../lib/db.ts');
const db = getDb();
db.pragma('foreign_keys=ON');

const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { registerLinkedSource } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { organizeFormulaMaterialNotes, readFormulaMaterialNotes } = await import('../lib/live-mixcut/formula/material-notes.ts');
const { resolveVideoContentModel, listVideoContentModels } = await import('../lib/media-core/adapters/video-analysis.ts');
const { resolveLunaBoundaryStages } = await import('../lib/media-core/luna-boundary/service.ts');
const { loadFormulaLunaStageCache } = await import('../lib/live-mixcut/formula/material-luna-boundary-store.ts');

const readiness = await checkBatchProductionReadiness({ ...schemaUpgradeRuntimePaths(root), db });
log(`schema ${readiness.schemaState ?? '?'} available=${readiness.available}`);

/**
 * 隔离数据根里只有内置供应商的空壳。真跑要用用户已经配好的识别、配音和模板配置，
 * 所以只把这些配置表拷过来；项目、批次、素材和成片一律不拷。
 */
{
  const userDb = path.join(appDataRoot, 'data', 'workbench.db');
  if (fs.existsSync(userDb)) {
    db.prepare('ATTACH DATABASE ? AS userdb').run(userDb);
    try {
      for (const table of ['script_providers', 'live_mixcut_asr_providers', 'final_edit_tts_providers',
        'live_mixcut_viral_template_libraries', 'live_mixcut_viral_template_entries']) {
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

/**
 * 公司网关的 DeepSeek 视觉模型。
 *
 * 工作台里对应「公司 DeepSeek」那一行，但它走 company scope：需要
 * `<数据根>/config.yaml` 和 `storage/run/stack.json` 都在，验收用的隔离数据根没有这两份。
 * 这里按直连方式登记同一台本机网关（external scope，图片内联 base64），
 * 模型名和端口都与启动器一致，分析结果照样是真实模型输出。
 */
const gatewayBase = `http://127.0.0.1:${gatewayPort}`;
const deepseekModel = process.env.PS838_DEEPSEEK_MODEL ?? 'DeepSeek-V4-1-Flash-OpenAi';
db.prepare(`INSERT INTO script_providers
  (id,name,type,apiStyle,baseUrl,apiKey,model,keyEnv,baseUrlEnv,modelEnv,defaultBaseUrl,defaultModel,
   maxTokens,enabled,isBuiltin,supportsVision,visionCostPerRequest,executionScope)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,1,0,'external')
  ON CONFLICT(id) DO UPDATE SET baseUrl=excluded.baseUrl, apiKey=excluded.apiKey, model=excluded.model,
    maxTokens=excluded.maxTokens, enabled=1, supportsVision=1, executionScope='external'`)
  .run('deepseek', '公司 DeepSeek（PS838 验收直连）', 'openai-compatible', 'openai-compatible',
    gatewayBase, 'litellm-local', deepseekModel, 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL',
    gatewayBase, deepseekModel, 16_384);
log(`seeded provider deepseek → ${gatewayBase} ${deepseekModel}`);

const available = await listVideoContentModels();
log(`available vision models: ${available.map(item => `${item.id}:${item.model}`).join(', ') || '(none)'}`);

const projectId = 'ps838-live';
{
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_projects (id,name,productName,exportDirName,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    .run(projectId, 'PS838 真片验收', '云朵沙发 PS838', 'PS838-真片验收', now, now);
}
// 画面分析按批次推进，一个个素材排队等模型；只放这次要验的几条进去，
// 才能在一次运行里跑完，也免得把 90 条真片全排一遍。
const BATCH_NAME = 'PS838 画面验收';
const existingBatch = db.prepare(`SELECT id FROM live_mixcut_productions WHERE projectId=? AND name=?
  ORDER BY createdAt DESC LIMIT 1`).get(projectId, BATCH_NAME) as { id: string } | undefined;
const batchId = existingBatch?.id
  ?? createBatchProduction(db, projectId, BATCH_NAME, undefined, { planningMode: 'formula' });
log(`batch ${batchId}`);

const allFiles = fs.readdirSync(sourceDir).filter(name => /^IMG_\d+\.MP4$/i.test(name)).sort();
const picked = wanted
  ? wanted.split(',').map(item => item.trim()).filter(Boolean)
  : allFiles.slice(0, Math.max(1, limit));
log(`picked ${picked.length}: ${picked.join(', ')}`);

for (const fileName of picked) {
  const absolutePath = path.join(sourceDir, fileName);
  const assetId = await registerLinkedSource(db, projectId, { filePath: absolutePath, displayName: fileName });
  registerFormulaAssetBinding(db, projectId, batchId, { assetId, sourcePath: fileName, assignDefaultCode: true });
}

const providerId = process.env.PS838_VISION_PROVIDER ?? 'deepseek';
const model = await resolveVideoContentModel(providerId);
log(`vision model ${model.name} · ${model.model}`);

const before = readFormulaMaterialNotes(db, projectId, batchId);
const analysisStarted = Date.now();
// 有效片段要按新规矩定下来：分析走完还要跑 Luna 首尾复核，产物才是「已确认的有效片段」。
// 不接这一段，边界只会停在 automatic，生成入口会拦住要求先补有效片段。
const lunaStages = await resolveLunaBoundaryStages(providerId, {
  loadStage: async identity => loadFormulaLunaStageCache(db, projectId, identity),
});
log(`luna boundary stages ready (${providerId})`);
const notes = await organizeFormulaMaterialNotes(db, projectId, batchId,
  { expectedRevision: before.revision, lunaBoundary: { stages: lunaStages } }, model);
log(`analysis run ${notes.run?.state} in ${((Date.now() - analysisStarted) / 1000).toFixed(1)}s`);

if (notes.run?.state !== 'completed') {
  log(`errors: ${JSON.stringify(notes.run?.errors ?? []).slice(0, 1200)}`);
}

const rows = notes.items
  .filter(item => picked.includes(item.source.filename))
  .map(item => ({
    fileName: item.source.filename,
    code: item.source.logicalCode,
    description: item.analysis?.description ?? null,
    durationUs: item.analysis?.durationUs ?? null,
    usable: item.analysis ? [item.analysis.usableInUs, item.analysis.usableOutUs] : null,
    action: item.analysis?.action ?? null,
    folders: item.folders ?? null,
    speech: item.speech?.text ?? null,
    boundary: item.automaticBoundary?.status ?? null,
  }));

for (const row of rows) {
  console.log(`\n${row.code} ${row.fileName}`);
  console.log(`  说明：${String(row.description ?? '(无)').slice(0, 200)}`);
  console.log(`  时长：${row.durationUs ? (row.durationUs / 1e6).toFixed(3) : '?'}s，有效片段：${row.usable ? `${(row.usable[0] / 1e6).toFixed(2)}–${(row.usable[1] / 1e6).toFixed(2)}s` : '无'}`);
  console.log(`  动作：${row.action ? `seen=${row.action.seen} ${(row.action.startUs / 1e6).toFixed(2)}–${(row.action.endUs / 1e6).toFixed(2)}s（做完 ${row.action.doneUs === null ? '未记录' : `${(row.action.doneUs / 1e6).toFixed(2)}s`}）` : '未记录'}`);
  console.log(`  用途：${(row.folders ?? []).join('、') || '未分类'}｜边界：${row.boundary ?? '?'}`);
  console.log(`  台词：${row.speech ?? '(无)'}`);
}

const evidenceDir = path.join('.cache', 'ps838-live-evidence');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'vision-acceptance.json'), JSON.stringify({
  sourceDir, root, batchId, generatedAt: new Date().toISOString(),
  provider: { id: providerId, baseUrl: gatewayBase, model: model.model },
  run: notes.run, items: rows,
}, null, 2));
log('evidence .cache/ps838-live-evidence/vision-acceptance.json');
process.exit(notes.run?.state === 'completed' ? 0 : 1);
