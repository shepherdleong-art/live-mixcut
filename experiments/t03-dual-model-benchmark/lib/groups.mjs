/**
 * 四组隔离任务副本：每组一个项目 + 一个空白批次 + 24 条 linked 原片 + 24 条原声缓存。
 *
 * 为什么要四个项目：`live_mixcut_formula_material_analysis` 的写入是
 * upsert on (projectId, contentFingerprint)，会把 provider/model/analysisJson 整体覆盖。
 * 共用项目时第二组会直接命中第一组的缓存、一次模型都不调，测出来的耗时与调用次数就是假的。
 *
 * 卖点库在素材分析阶段**必须为空**（本模块只在 `attachFrozenViral` 里灌入），
 * 保证「先在空卖点库下分析素材，再导入详情页」的顺序纪律。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { DATA_ROOT, LIVE_DATA_ROOT } from './paths.mjs';
import { SAMPLES, samplePath } from '../../../experiments/offline-benchmark/lib/samples.mjs';

function sha256Json(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** 项目名带组 id：库里一眼能认出来，也避免与生产项目混淆。 */
let libs = null;
export async function loadLibs() {
  if (libs) return libs;
  const projects = await import('../../../lib/live-mixcut/projects.ts');
  const batches = await import('../../../lib/live-mixcut/batches.ts');
  const mediaCatalog = await import('../../../lib/live-mixcut/media-catalog.ts');
  const bindings = await import('../../../lib/live-mixcut/formula/material-bindings.ts');
  const detailPage = await import('../../../lib/live-mixcut/viral/detail-page.ts');
  libs = { projects, batches, mediaCatalog, bindings, detailPage };
  return libs;
}

/**
 * 建组：项目 + 批次 + 按固定顺序登记 24 条原片 + 灌入 24 条原声缓存。
 * @returns {{ groupId: string, projectId: string, batchId: string, bindings: Array<{sampleId: string, bindingId: string, logicalCode: string, contentFingerprint: string}>, speechCopied: number, speechMissing: string[] }}
 */
export async function createGroup(db, group, frozen) {
  const { batches, mediaCatalog, bindings } = await loadLibs();
  const { createLiveMixcutProject } = (await loadLibs()).projects;
  const project = createLiveMixcutProject(db, {
    storeCode: 'B店',
    productCode: `XM1A-${group.id}`,
    editorName: 'T03-Agent',
  });
  const batch = batches.createLiveMixcutBatch(db, project.id, { name: `T03 ${group.id}`, copyInputs: false });
  const out = [];
  for (const sample of SAMPLES) {
    const file = samplePath(sample);
    const name = path.basename(file);
    const assetId = await mediaCatalog.registerLinkedFile(db, project.id, file, name);
    const sourcePath = bindings.normalizeFormulaSourcePath(name);
    const binding = db.transaction(() => bindings.registerFormulaAssetBinding(db, project.id, batch.id, {
      assetId, sourcePath, assignDefaultCode: true,
    })).immediate();
    out.push({
      sampleId: sample.id,
      bindingId: binding.id,
      logicalCode: binding.logicalCode,
      contentFingerprint: binding.contentFingerprint,
      assetId,
    });
  }
  // 原声缓存：按内容指纹照抄冻结行，避免每组重跑在线 ASR。
  let copied = 0;
  const missing = [];
  const insert = db.prepare(`INSERT INTO live_mixcut_formula_source_speech_cache
    (id,projectId,contentFingerprint,serviceIdentityJson,mediaDurationUs,status,transcriptJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(projectId,contentFingerprint,serviceIdentityJson) DO NOTHING`);
  for (const row of frozen.asrCache.rows) {
    const binding = out.find(item => item.sampleId === row.id);
    if (!binding) continue;
    try {
      insert.run(crypto.randomUUID(), project.id, binding.contentFingerprint, row.serviceIdentityJson,
        row.mediaDurationUs, row.status, row.transcriptJson, new Date().toISOString());
      copied += 1;
    } catch (error) {
      missing.push(`${row.id}: ${error.message}`);
    }
  }
  for (const row of frozen.asrCache.missing ?? []) missing.push(`${row}: 冻结缓存缺失`);
  return { groupId: group.id, projectId: project.id, batchId: batch.id, bindings: out, speechCopied: copied, speechMissing: missing };
}

export function assertCleanProject(db, projectId) {
  const analysis = db.prepare('SELECT count(*) c FROM live_mixcut_formula_material_analysis WHERE projectId=?').get(projectId);
  const comparisons = db.prepare('SELECT count(*) c FROM live_mixcut_viral_comparisons WHERE projectId=?').get(projectId);
  const libraries = db.prepare('SELECT count(*) c FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?').get(projectId);
  const details = db.prepare('SELECT count(*) c FROM live_mixcut_viral_detail_images WHERE projectId=?').get(projectId);
  return { analysisRows: analysis.c, comparisonRows: comparisons.c, libraryRows: libraries.c, detailImageRows: details.c };
}

/**
 * 素材分析全部跑完后才调用：把**同一组**冻结详情页 + 冻结卖点清单灌进本组项目。
 *
 * 详情页走生产导入函数（复制文件 + 算内容指纹），卖点库按冻结清单逐条插入，
 * 并校验四组 points 规范化哈希完全相等。
 */
export async function attachFrozenViral(db, projectId, frozen) {
  const { detailPage } = await loadLibs();
  const imported = [];
  for (const image of frozen.detailPages.images) {
    // 快照只拷了数据库，详情页原图仍在生产数据根的 storage/live-mixcut 下（只读读取，再经生产导入函数复制进隔离根）。
    const relative = image.storagePath.split('/').join(path.sep);
    const candidates = [
      path.join(LIVE_DATA_ROOT, 'storage', 'live-mixcut', relative),
      path.join(DATA_ROOT, 'storage', 'live-mixcut', relative),
      path.join(LIVE_DATA_ROOT, 'storage', relative),
    ].filter(candidate => fs.existsSync(candidate));
    const file = candidates[0];
    if (!file) throw new Error(`冻结详情页原图缺失：${image.storagePath}`);
    const result = await detailPage.importDetailPageImage(db, projectId, { sourceName: image.sourceName, bytes: fs.readFileSync(file) });
    imported.push({ sourceName: image.sourceName, contentFingerprint: result.image.contentFingerprint, reused: result.reused, source: file });
  }
  const sourceFingerprint = detailPage.detailPageSourceFingerprint(db, projectId);
  const libraryId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const points = frozen.sellingPoints.points;
  db.transaction(() => {
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt)
      VALUES (?,?,1,?,?, 'ready', ?, ?)`).run(libraryId, projectId, sourceFingerprint,
      JSON.stringify(frozen.sellingPoints.modelJson),
      JSON.stringify(frozen.sellingPoints.reportJson), createdAt);
    const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,detail,evidence,limitsJson,checked,createdAt,factText)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const point of points) {
      insertPoint.run(crypto.randomUUID(), libraryId, point.ordinal, point.title, point.detail ?? '',
        point.evidence ?? '', point.limitsJson ?? '[]', point.checked ?? 1, createdAt, point.factText ?? '');
    }
  }).immediate();
  const rows = db.prepare('SELECT ordinal,title,factText,detail,evidence,limitsJson,checked FROM live_mixcut_viral_selling_points WHERE libraryId=? ORDER BY ordinal').all(libraryId);
  const canonical = sha256Json(rows.map(row => [row.ordinal, row.title, row.factText, row.detail, row.evidence, row.limitsJson, row.checked]));
  return { libraryId, sourceFingerprint, imported, canonicalSha256: canonical,
    matchesFrozen: canonical === frozen.sellingPoints.canonicalSha256 };
}
