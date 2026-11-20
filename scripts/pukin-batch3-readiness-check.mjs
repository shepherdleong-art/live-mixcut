/**
 * 只读核对：在用户真实数据根的**快照副本**上，按正式就绪规则算批次 3 的计数。
 *
 * 用法：
 *   node scripts/pukin-batch3-readiness-check.mjs "<快照目录>"
 *
 * 快照目录里要有 workbench.db（把真实数据根整目录复制过来；不要直接指向真实数据根）。
 * 脚本只读打开，不写任何表；数字全部由 `readFormulaMaterialReadiness` 和
 * `readFormulaScriptReadiness` 现算，不是写死的样本值。
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const snapshotDir = process.argv[2];
if (!snapshotDir) throw new Error('缺少快照目录');
// 兼容两种布局：直接放 workbench.db，或 data/workbench.db（数据根原样复制）。
const dbPath = fs.existsSync(path.join(snapshotDir, 'workbench.db'))
  ? path.join(snapshotDir, 'workbench.db')
  : path.join(snapshotDir, 'data', 'workbench.db');
if (!fs.existsSync(dbPath)) throw new Error(`找不到 ${dbPath}`);

process.env.CREATIVE_STUDIO_DATA_ROOT = snapshotDir;
process.env.LIVE_MIXCUT_DATA_ROOT = snapshotDir;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';

// 「20261116-B店-1111-实拍混剪-222」下的「批次 3」。
const PROJECT_ID = '8c77d886-e71a-4fc7-aa84-455d17fd3752';
const BATCH_ID = '70184a87-fc95-4f67-b660-bc220f02f799';

const db = new Database(dbPath, { readonly: true });
try {
  const { readFormulaMaterialReadiness } = await import('../lib/live-mixcut/formula/material-readiness.ts');
  const { readFormulaScriptReadiness } = await import('../lib/live-mixcut/formula/script-readiness.ts');
  const { readFormulaScriptReview } = await import('../lib/live-mixcut/formula/script-review.ts');

  const batch = db.prepare('SELECT name,projectId FROM live_mixcut_productions WHERE id=?').get(BATCH_ID);
  console.log(`批次：${batch?.name ?? '不存在'} · project=${batch?.projectId}`);

  // 1. 整批计数与最近一次分析（工单 03 的 T1 素材部分）。
  const readiness = readFormulaMaterialReadiness(db, PROJECT_ID, BATCH_ID);
  console.log(`整批：total=${readiness.counts.total} ready=${readiness.counts.ready}`
    + ` pending=${readiness.counts.pending} disabled=${readiness.counts.disabled}`);
  console.log(`最近一次分析：${readiness.lastRun ? JSON.stringify({
    state: readiness.lastRun.state, total: readiness.lastRun.total,
    succeeded: readiness.lastRun.succeeded, failed: readiness.lastRun.failed,
    skipped: readiness.lastRun.skipped, codes: readiness.lastRun.codes,
  }) : '无'}`);

  // 2. 待处理按原因归类，并逐段列出编号、文件名、原因、引用脚本。
  const byKind = new Map();
  for (const asset of readiness.assets) {
    if (asset.disabled || asset.ready) continue;
    byKind.set(asset.kind, (byKind.get(asset.kind) ?? 0) + 1);
  }
  console.log('待处理按原因：', Object.fromEntries(byKind));
  console.log('待处理明细：');
  for (const asset of readiness.assets) {
    if (asset.disabled || asset.ready) continue;
    console.log(`  ${asset.codes.join('/') || '(无编号)'} · ${asset.sourceNames.join('、')}`
      + ` · ${asset.label} · ${asset.reasons.join('；')}`
      + ` · 引用=${asset.referencedScripts.join(',') || '无'}`);
  }
  console.log('已停用：', readiness.assets.filter(asset => asset.disabled)
    .map(asset => `${asset.codes.join('/')} ${asset.sourceNames.join('、')}`).join(' | ') || '无');

  // 3. 有人工片段的素材应当优先被判就绪。
  const manualRows = db.prepare(`SELECT r.assetId,r.contentJson FROM live_mixcut_formula_asset_ranges r
    JOIN live_mixcut_formula_collections c ON c.id=r.collectionId WHERE c.batchId=?`).all(BATCH_ID);
  console.log(`有人工片段的素材 ${manualRows.length} 段：`);
  for (const row of manualRows) {
    const asset = readiness.assets.find(item => item.assetId === row.assetId);
    const ranges = JSON.parse(row.contentJson).ranges ?? [];
    console.log(`  ${asset?.codes.join('/') ?? row.assetId.slice(0, 8)} · ${asset?.label ?? '不在视图'}`
      + ` · ready=${asset?.ready} · ranges=${ranges.map(range => `${range.inUs}-${range.outUs}`).join(',') || '空'}`);
  }

  // 4. 分析运行记录：确认「最近一次只跑 M98」。
  const runs = db.prepare(`SELECT r.state,r.total,r.succeeded,r.skipped,r.errorsJson,r.startedAt,r.message,r.inputJson
    FROM live_mixcut_formula_material_organize_runs r
    JOIN live_mixcut_formula_collections c ON c.id=r.collectionId
    WHERE c.batchId=? ORDER BY r.startedAt DESC LIMIT 3`).all(BATCH_ID);
  console.log(`最近 ${runs.length} 次分析运行：`);
  for (const run of runs) {
    let bindingIds = [];
    try {
      const input = JSON.parse(run.inputJson);
      bindingIds = Array.isArray(input) ? input.map(item => item?.bindingId).filter(Boolean)
        : Array.isArray(input?.bindingIds) ? input.bindingIds : [];
    } catch { /* 忽略坏记录 */ }
    const codes = bindingIds.map(id => db.prepare('SELECT logicalCode FROM live_mixcut_formula_asset_bindings WHERE id=?')
      .get(id)?.logicalCode).filter(Boolean);
    let errorCount = 0;
    try { errorCount = JSON.parse(run.errorsJson).length; } catch { /* 忽略 */ }
    console.log(`  ${run.startedAt} · ${run.state} · total=${run.total} succeeded=${run.succeeded}`
      + ` · codes=${codes.join(',') || '—'} · errors=${errorCount}`);
  }

  // 5. 所选脚本的就绪（工单 06 的 T1 所选部分）。
  const review = readFormulaScriptReview(db, PROJECT_ID, BATCH_ID);
  const scripts = readFormulaScriptReadiness(db, PROJECT_ID, BATCH_ID, review.scripts.map(script => script.key));
  console.log(`脚本：${review.scripts.length} 条 · 全选时 selected=${scripts.counts.selected}`
    + ` ready=${scripts.counts.ready} blocked=${scripts.counts.blocked}`
    + ` missingSources=${scripts.missingSources} affectedScripts=${scripts.affectedScripts}`);
  const referenced = new Map();
  for (const script of scripts.scripts) {
    for (const gap of script.gaps) referenced.set(gap.code, (referenced.get(gap.code) ?? 0) + 1);
  }
  console.log('缺口编号（被几条脚本引用）：', Object.fromEntries(
    [...referenced].sort((left, right) => left[0].localeCompare(right[0], 'en', { numeric: true }))));
  console.log('逐条：');
  for (const script of scripts.scripts) {
    console.log(`  ${script.scriptNumber} · ${script.state}`
      + (script.gaps.length ? ` · ${script.gaps.map(gap => gap.code).join(',')}` : '')
      + (script.scriptReasons.length ? ` · ${script.scriptReasons.join('；')}` : ''));
  }
} finally {
  db.close();
}
