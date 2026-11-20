import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

/** 实拍混剪的数据都挂在 live_mixcut_projects（界面上叫"任务"）下；测试在就绪检查建表之后补上要用的任务。 */
export function seedLiveMixcutProjects(options: { db: Database.Database }, ids: string[]): void {
  // 有的测试故意让就绪检查失败（比如开关关闭），这时表不存在，直接跳过。
  if (!options.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'live_mixcut_projects'").get()) return;
  const now = new Date().toISOString();
  const insert = options.db.prepare(`INSERT OR IGNORE INTO live_mixcut_projects
    (id, name, productName, exportDirName, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`);
  for (const id of ids) insert.run(id, `测试任务 ${id}`, '测试产品', `测试任务-${id}`, now, now);
}

/**
 * 生成前检查要求公式用到的素材都分析过画面。这些测试只关心后续环节，
 * 用一段编造的画面分析把素材标记成「已分析」，不去调用任何模型。
 * 不传 batchId 时补上这个任务下所有批次已登记的素材。
 */
export async function seedFormulaMaterialAnalysis(options: { db: Database.Database }, projectId: string,
  batchId?: string, fixtureOptions: { seedManualRanges?: boolean; fullRanges?: boolean } = {}): Promise<void> {
  const { saveFormulaMaterialAnalysis } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
  const rows = options.db.prepare(`SELECT DISTINCT f.contentFingerprint FROM live_mixcut_formula_asset_bindings f
    JOIN live_mixcut_formula_collections c ON c.id = f.collectionId
    WHERE c.projectId = ? AND f.excludedReason IS NULL AND f.logicalCode IS NOT NULL${batchId ? ' AND c.batchId = ?' : ''}`)
    .all(...(batchId ? [projectId, batchId] : [projectId])) as Array<{ contentFingerprint: string }>;
  const analysis = {
    method: VIDEO_ACTION_ANALYSIS_METHOD,
    summary: '测试素材画面', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
    usableRanges: [{ startUs: 0, endUs: 1_000_000, qualityScore: 1 }],
    scenes: [{ startUs: 0, endUs: 1_000_000, description: '测试素材画面', labels: [], qualityScore: 1 }],
  };
  for (const row of rows) {
    saveFormulaMaterialAnalysis(options.db, projectId, { contentFingerprint: row.contentFingerprint, analysis,
      provider: { id: 'fixture', name: '测试画面模型', model: 'fixture-vision' } });
  }
  if (fixtureOptions.seedManualRanges === false) return;
  seedFormulaManualRanges(options, projectId, batchId, { fullRanges: fixtureOptions.fullRanges });
}

/**
 * Give downstream preview/render fixtures the explicit boundary they need
 * without pretending that a missing analysis is usable. Non-VO fixtures keep
 * the historical one-second test span; voiced fixtures keep their full clip so
 * cached speech words remain inside the range.
 */
export function seedFormulaManualRanges(options: { db: Database.Database }, projectId: string,
  batchId?: string, rangeOptions: { fullRanges?: boolean } = {}): void {
  // Downstream generation tests intend these materials to be usable. Seed a
  // confirmed manual range without advancing the collection revision, so the
  // fixture models an explicit operator decision rather than the retired
  // "assume the whole clip" rule.
  const assets = options.db.prepare(`SELECT DISTINCT f.assetId, f.contentFingerprint, f.sourceName, c.id AS collectionId, a.mediaJson
    FROM live_mixcut_formula_asset_bindings f
    JOIN live_mixcut_formula_collections c ON c.id = f.collectionId
    JOIN live_mixcut_assets a ON a.id = f.assetId
    WHERE c.projectId = ?${batchId ? ' AND c.batchId = ?' : ''}`)
    .all(...(batchId ? [projectId, batchId] : [projectId])) as Array<{
      assetId: string; contentFingerprint: string; sourceName: string; collectionId: string; mediaJson: string;
    }>;
  const insert = options.db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
    (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt)
    VALUES (?,?,?,?,1,?,?)`);
  for (const asset of assets) {
    if (options.db.prepare(`SELECT 1 FROM live_mixcut_formula_asset_ranges
      WHERE collectionId=? AND assetId=?`).get(asset.collectionId, asset.assetId)) continue;
    let durationUs = 0;
    try {
      const media = JSON.parse(asset.mediaJson) as { durationUs?: number; durationSec?: number };
      durationUs = media.durationUs ?? Math.round((media.durationSec ?? 0) * 1_000_000);
    } catch { continue; }
    if (!Number.isSafeInteger(durationUs) || durationUs <= 0) continue;
    const outUs = rangeOptions.fullRanges || /(^|\/)VO\d/i.test(asset.sourceName)
      ? durationUs : Math.min(durationUs, 1_000_000);
    if (Math.floor(outUs * 25 / 1_000_000) < 13) continue;
    const now = new Date().toISOString();
    try {
      insert.run(randomUUID(), asset.collectionId, asset.assetId, asset.contentFingerprint, JSON.stringify({
        origin: 'manual',
        audioStatus: 'pending',
        mediaDurationUs: durationUs,
        ranges: [{ id: randomUUID(), label: '测试确认有效片段', inUs: 0, outUs, protected: null }],
      }), now);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('formula range owner mismatch')) throw error;
    }
  }
}
