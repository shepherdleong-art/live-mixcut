import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

/**
 * 工单 10：检查成片时分别看新旧两版。
 *
 * 真实临时 SQLite；用两张成片版本记录模拟「先做一版、改稿后再做一版」，
 * 验证版本列表、镜头顺序、这一版文案、旧版仍可读，以及旧版明确不是当前版。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-output-versions-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','版本'),('other','别的任务');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction, createBatchProductionVersion } = await import('../lib/live-mixcut/versions.ts');
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { readFormulaOutputVersions } = await import('../lib/live-mixcut/formula/output-versions.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batch = createBatchProduction(db, 'p', '版本批次', undefined, { planningMode: 'formula' });
  const versionId = createBatchProductionVersion(db, batch, { copyCount: 1 });
  assert(versionId);

  let sequence = 0;
  async function video(): Promise<string> {
    sequence += 1;
    const file = path.join(root, `fixture-${sequence}.mp4`);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=0x${(0x101010 * sequence).toString(16).padStart(6, '0').slice(-6)}:s=64x96:r=25:d=2`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
    return registerManagedCopy(db, 'p', { sourcePath: file });
  }
  const assets = [await video(), await video(), await video(), await video()];
  const now = new Date().toISOString();
  const scriptId = 'snapshot-1';
  db.prepare(`INSERT INTO live_mixcut_scripts (id,projectId,sourceKind,sourceId,title,bodyText,sourceVersion,createdAt,updatedAt)
    VALUES (?,?,?,?,?,?,?,?,?)`).run('script-1', 'p', 'script_draft', 'script-1', '脚本 04', '原稿', '1', now, now);
  db.prepare(`INSERT INTO live_mixcut_script_snapshots
    (id,batchVersionId,sourceScriptId,title,bodyText,sourceVersion,copyCount,createdAt)
    VALUES (?,?,?,?,?,?,?,?)`).run(scriptId, versionId, 'script-1', '脚本 04', '原稿', '1', 1, now);
  db.prepare(`INSERT INTO live_mixcut_output_plans (id,batchVersionId,scriptSnapshotId,seq,planJson,createdAt)
    VALUES (?,?,?,?,?,?)`).run('plan-1', versionId, scriptId, 1, '{}', now);

  function arrangement(clips: Array<{ assetId: string; start: number; end: number }>, text: string, selectionStageId: string) {
    return {
      formula: { version: 1, selectionStageId, timelineStageId: `${selectionStageId}-timeline`,
        audioSources: [], videoSources: [] },
      clips: clips.map((clip, index) => ({ clipId: `c${index + 1}`, assetId: clip.assetId,
        formulaSourceId: `slot-${index + 1}`, sourceStartUs: clip.start, sourceEndUs: clip.end,
        timelineStartUs: index * 1_000_000, timelineEndUs: (index + 1) * 1_000_000 })),
      subtitle: { cues: [{ id: 'cue-1', text, startUs: 0, endUs: 1_000_000 }] },
      editRevision: 0,
    };
  }
  // 旧版：M74、M67、M97、M35、M25 的原始顺序；新版：M35 提前、删 M67、新增一句。
  db.prepare(`INSERT INTO live_mixcut_output_versions (id,planId,versionNumber,arrangementJson,createdAt)
    VALUES (?,?,?,?,?)`).run('version-1', 'plan-1', 1,
    JSON.stringify(arrangement(assets.map(assetId => ({ assetId, start: 0, end: 1_000_000 })),
      '原来的第一句文案。', 'selection-1')), '2026-11-18T01:00:00.000Z');
  db.prepare(`INSERT INTO live_mixcut_output_versions (id,planId,versionNumber,arrangementJson,createdAt)
    VALUES (?,?,?,?,?)`).run('version-2', 'plan-1', 2,
    JSON.stringify(arrangement([assets[3]!, assets[0]!, assets[2]!, assets[1]!]
      .map(assetId => ({ assetId, start: 0, end: 1_000_000 })),
      '改稿后的第一句文案。', 'selection-2')), '2026-11-18T02:00:00.000Z');
  db.prepare('UPDATE live_mixcut_output_plans SET currentVersionId=? WHERE id=?').run('version-2', 'plan-1');

  const versions = readFormulaOutputVersions(db, 'p', batch, 'plan-1');
  assert.equal(versions.length, 2, '两次生成各保留一版');
  assert.deepEqual(versions.map(version => version.versionNumber), [2, 1], '新的在前');
  assert.equal(versions[0]!.current, true);
  assert.equal(versions[1]!.current, false);
  assert.deepEqual(versions[0]!.clips.map(clip => clip.assetId), [assets[3], assets[0], assets[2], assets[1]],
    '新版镜头顺序按改稿后的编排');
  assert.deepEqual(versions[1]!.clips.map(clip => clip.assetId), assets, '旧版仍保留修改前的镜头顺序');
  assert.equal(versions[0]!.subtitleCues[0]!.text, '改稿后的第一句文案。');
  assert.equal(versions[1]!.subtitleCues[0]!.text, '原来的第一句文案。', '旧版文案仍可读');
  assert.equal(versions[0]!.basis?.selectionStageId, 'selection-2');
  assert.equal(versions[1]!.basis?.selectionStageId, 'selection-1', '每版对应自己的选片依据');

  // 单版读取：明确返回那一版，不悄悄回退当前版。
  const oldOnly = readFormulaOutputVersions(db, 'p', batch, 'plan-1', 'version-1');
  assert.equal(oldOnly.length, 1);
  assert.equal(oldOnly[0]!.versionNumber, 1);
  assert.throws(() => readFormulaOutputVersions(db, 'p', batch, 'plan-1', 'missing'), /不存在/);
  // 别的任务读不到这个计划。
  assert.throws(() => readFormulaOutputVersions(db, 'other', batch, 'plan-1'), /不存在/);
  console.log('output versions: two generations listed, per-version clips/text/basis, old version readable');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
