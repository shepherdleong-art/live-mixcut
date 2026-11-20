/** 只读：导出批次 3 的制作/输入状态，决定「生成」前的起点。 */
import Database from 'better-sqlite3';
import path from 'node:path';

const snapshotDir = process.argv[2];
if (!snapshotDir) throw new Error('缺少快照目录');
const dbFile = path.join(snapshotDir, 'data', 'workbench.db');
const db = new Database(dbFile, { readonly: true });
const BATCH_ID = '70184a87-fc95-4f67-b660-bc220f02f799';
try {
  const batch = db.prepare(`SELECT b.id,b.name,b.status,b.controlState,b.currentVersionId,v.versionNumber,
      v.inputState,v.frozenAt
    FROM live_mixcut_productions b
    LEFT JOIN live_mixcut_production_versions v ON v.id=b.currentVersionId
    WHERE b.id=?`).get(BATCH_ID);
  console.log('批次：', JSON.stringify(batch, null, 1));

  const versions = db.prepare(`SELECT id,versionNumber,inputState,copyCount,createdAt,frozenAt
    FROM live_mixcut_production_versions WHERE batchId=? ORDER BY versionNumber`).all(BATCH_ID);
  console.log(`输入版本 ${versions.length} 个：`);
  for (const v of versions) console.log(`  v${v.versionNumber} ${v.inputState} copies=${v.copyCount} frozen=${v.frozenAt}`);

  const requests = db.prepare(`SELECT id,requestKey,inputRevision,rulesVersion,createdAt,batchVersionId
    FROM live_mixcut_formula_generation_requests WHERE batchId=? ORDER BY createdAt`).all(BATCH_ID);
  console.log(`生成请求 ${requests.length} 个：`);
  for (const r of requests) console.log(`  ${r.createdAt} · key=${r.requestKey} · rev=${r.inputRevision} · ${r.rulesVersion}`);

  const outputs = db.prepare(`SELECT o.scriptNumber,o.copyIndex,o.planId,o.requestId
    FROM live_mixcut_formula_generation_outputs o
    JOIN live_mixcut_formula_generation_requests r ON r.id=o.requestId
    WHERE r.batchId=? ORDER BY o.scriptNumber,o.copyIndex`).all(BATCH_ID);
  console.log(`已开工成片 ${outputs.length} 条：`,
    outputs.map(o => `${o.scriptNumber}#${o.copyIndex}`).join(', ') || '无');

  const settings = db.prepare(`SELECT s.revision,s.scriptsSessionId,s.contentJson
    FROM live_mixcut_formula_settings s
    JOIN live_mixcut_formula_collections c ON c.id=s.collectionId
    WHERE c.batchId=? ORDER BY s.revision DESC LIMIT 1`).get(BATCH_ID);
  if (settings) {
    const content = JSON.parse(settings.contentJson);
    console.log(`最新设置 rev=${settings.revision} 选择=${JSON.stringify(content.selections)}`);
    console.log(`  声音=${content.production?.audio?.mode} tts=${JSON.stringify(content.production?.audio?.tts)}`);
  } else {
    console.log('还没有保存过生成设置');
  }

  const collections = db.prepare(`SELECT id,revision,materialsSessionId,scriptsSessionId
    FROM live_mixcut_formula_collections WHERE batchId=?`).all(BATCH_ID);
  console.log('资料集合：', JSON.stringify(collections));
  const edits = db.prepare(`SELECT id,baseInputRevision,openedRevision FROM live_mixcut_formula_input_revisions
    WHERE batchId=? ORDER BY createdAt DESC LIMIT 3`).all(BATCH_ID);
  console.log('输入修订（修改输入）：', JSON.stringify(edits));

  const tts = db.prepare(`SELECT id,name,type,model,enabled,
      (CASE WHEN apiKey IS NOT NULL AND apiKey<>'' THEN 'inline' WHEN keyEnv IS NOT NULL THEN keyEnv ELSE '' END) AS keySource
    FROM final_edit_tts_providers`).all();
  console.log('配音供应商：', JSON.stringify(tts));
  const scriptProviders = db.prepare(`SELECT id,name,type,model,enabled,
      (CASE WHEN apiKey IS NOT NULL AND apiKey<>'' THEN 'inline' WHEN keyEnv IS NOT NULL THEN keyEnv ELSE '' END) AS keySource
    FROM script_providers`).all();
  console.log('文本模型供应商：', JSON.stringify(scriptProviders));

  // 素材来源：确认原片在数据根内（托管副本）还是外部链接。
  const sources = db.prepare(`SELECT s.sourceKind,s.locationJson,s.health,count(*) AS n
    FROM live_mixcut_asset_sources s
    JOIN live_mixcut_formula_asset_bindings f ON f.assetId=s.assetId
    JOIN live_mixcut_formula_collections c ON c.id=f.collectionId
    WHERE c.batchId=? GROUP BY s.sourceKind,s.health`).all(BATCH_ID);
  console.log('来源分布：', JSON.stringify(sources));
  const sample = db.prepare(`SELECT s.sourceKind,s.locationJson,s.health
    FROM live_mixcut_asset_sources s
    JOIN live_mixcut_formula_asset_bindings f ON f.assetId=s.assetId
    JOIN live_mixcut_formula_collections c ON c.id=f.collectionId
    WHERE c.batchId=? LIMIT 3`).all(BATCH_ID);
  for (const row of sample) console.log('  样例来源：', row.sourceKind, row.health, row.locationJson.slice(0, 200));
} finally {
  db.close();
}
