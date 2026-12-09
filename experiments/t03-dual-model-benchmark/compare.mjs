/**
 * 卖点对照素材：素材分析完成后，把**同一组冻结详情页 + 同一份冻结卖点清单**灌进每组项目，
 * 再用固定的文本模型跑一次「卖点对照素材」。
 *
 * 顺序纪律（工单 :13）：素材分析必须在空卖点库下完成 → 本脚本只做分析之后的事。
 * 四组共用同一份清单：先灌第 1 组，再逐组校验 points 规范化哈希等于冻结哈希。
 *
 * 用法：node --import ./experiments/offline-benchmark/lib/alias-hook.mjs \
 *        experiments/t03-dual-model-benchmark/compare.mjs [--only groupId]
 */

import fs from 'node:fs';
import path from 'node:path';
import { applyEnv } from './lib/env.mjs';
import { FROZEN_DIR, GROUPS, OUTPUT_DIR, RAW_DIR } from './lib/paths.mjs';
import { attachFrozenViral } from './lib/groups.mjs';

applyEnv();
const groupsFile = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, 'groups.json'), 'utf8'));
process.env.LIVE_MIXCUT_DATA_ROOT = groupsFile.dataRoot;
process.env.CREATIVE_STUDIO_DATA_ROOT = groupsFile.dataRoot;
process.env.CREATIVE_STUDIO_LITELLM_PORT = '4011';

const onlyArg = process.argv.findIndex(arg => arg === '--only');
const only = onlyArg >= 0 ? String(process.argv[onlyArg + 1] ?? '') : null;
const frozen = JSON.parse(fs.readFileSync(path.join(FROZEN_DIR, 'detail-pages.json'), 'utf8'));
const log = message => console.log(`[compare] ${message}`);

const { getDb } = await import('../../lib/db.ts');
const { compareSellingPointsWithMaterials } = await import('../../lib/live-mixcut/viral/comparisons.ts');
const { resolveTextJsonModel } = await import('../../lib/media-core/adapters/text-json.ts');

const db = getDb();
fs.mkdirSync(RAW_DIR, { recursive: true });

for (const group of GROUPS.filter(entry => !only || entry.id === only)) {
  const context = groupsFile.groups[group.id];
  if (!context) continue;
  let library = db.prepare(`SELECT id, revision, sourceFingerprint FROM live_mixcut_viral_selling_point_libraries
    WHERE projectId=? ORDER BY revision DESC LIMIT 1`).get(context.projectId);
  let attached = null;
  if (!library) {
    attached = await attachFrozenViral(db, context.projectId, frozen);
    library = { id: attached.libraryId, revision: 1, sourceFingerprint: attached.sourceFingerprint };
    log(`${group.id} 已灌入冻结详情页 + 卖点库（${attached.imported.length} 张详情页，清单哈希 ${attached.canonicalSha256.slice(0, 12)}，与冻结一致=${attached.matchesFrozen}）`);
  } else {
    log(`${group.id} 已有卖点库 ${library.id.slice(0, 8)}，复用`);
  }
  const model = await resolveTextJsonModel('gpt', { projectId: context.projectId, refType: 'viral_comparison', refId: library.id });
  const started = Date.now();
  let run = null;
  let error = null;
  try {
    run = await compareSellingPointsWithMaterials(db, context.projectId, context.batchId, { libraryId: library.id, model });
  } catch (caught) {
    error = caught instanceof Error ? `${caught.name}: ${caught.message}` : String(caught);
  }
  const ms = Date.now() - started;
  const points = db.prepare(`SELECT id, ordinal, title FROM live_mixcut_viral_selling_points WHERE libraryId=? ORDER BY ordinal`).all(library.id);
  const payload = {
    schema: 't03-comparison/1',
    groupId: group.id,
    projectId: context.projectId,
    batchId: context.batchId,
    libraryId: library.id,
    libraryRevision: library.revision,
    textModel: { id: model.id, model: model.model },
    attached,
    cached: run?.cached ?? null,
    generatedAt: run?.generatedAt ?? null,
    ms,
    error,
    points,
    matches: run?.result?.matches ?? [],
  };
  fs.writeFileSync(path.join(RAW_DIR, `comparison-${group.id}.json`), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  log(`${group.id} 对照完成：${payload.matches.length} 条匹配 cached=${payload.cached} ${ms}ms${error ? ` 错误=${error}` : ''}`);
}
console.log(JSON.stringify({ ok: true }));
