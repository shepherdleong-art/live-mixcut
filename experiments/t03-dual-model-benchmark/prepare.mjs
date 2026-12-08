/**
 * S0 准备：隔离数据根 + 四组任务副本。
 *
 * 顺序很关键：
 *   1) VACUUM INTO 生产库快照（生产库只读）；
 *   2) 写 stack.json / config.yaml，让「公司供应商必须走本机 LiteLLM」的门禁认本次 4011 实例；
 *   3) 播种 gpt / deepseek 两个公司视觉供应商；
 *   4) 建四个项目 + 四个空白批次 + 各登记 24 条 linked 原片（顺序固定 G01→V06）+ 灌原声缓存；
 *   5) 断言四个项目里画面分析行、卖点库、对照行都是 0（空卖点库先分析素材）。
 *
 * 用法：node --import ./experiments/offline-benchmark/lib/alias-hook.mjs \
 *        experiments/t03-dual-model-benchmark/prepare.mjs [--fresh]
 */

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { applyEnv, keyPresence } from './lib/env.mjs';
import { FROZEN_DIR, GROUPS, OUTPUT_DIR } from './lib/paths.mjs';
import { prepareDataRoot, seedProviders, writeDataRootConfig, writeStackState } from './lib/root.mjs';
import { assertCleanProject, createGroup } from './lib/groups.mjs';

applyEnv();
const fresh = process.argv.includes('--fresh');
const log = message => console.log(`[prepare] ${message}`);

if (fresh) {
  fs.rmSync(path.join(OUTPUT_DIR, 'groups.json'), { force: true });
  fs.rmSync(path.join(OUTPUT_DIR, 'data'), { force: true });
}

const frozen = {
  asrCache: JSON.parse(fs.readFileSync(path.join(FROZEN_DIR, 'asr-cache.json'), 'utf8')),
  detailPages: JSON.parse(fs.readFileSync(path.join(FROZEN_DIR, 'detail-pages.json'), 'utf8')),
};

const keys = keyPresence();
log(`密钥就绪（布尔）：${JSON.stringify(keys)}`);
if (!keys.cosSecretId || !keys.cosSecretKey || !keys.cosDomain) {
  throw new Error('公司在用受控媒体传输未配置（COS），公司视觉调用会被门禁拒绝');
}

const root = prepareDataRoot(log);
writeDataRootConfig();
const stack = writeStackState(log);
const providers = seedProviders(root.dbPath, log);

// 必须让生产代码解析到隔离根（数据根优先级：LIVE_MIXCUT_DATA_ROOT 最高）。
process.env.LIVE_MIXCUT_DATA_ROOT = root.root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root.root;
process.env.CREATIVE_STUDIO_LITELLM_PORT = '4011';

const { getDb } = await import('../../lib/db.ts');
const db = getDb();

const existing = fs.existsSync(path.join(OUTPUT_DIR, 'groups.json'))
  ? JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, 'groups.json'), 'utf8'))
  : null;

const groups = {};
for (const group of GROUPS) {
  if (existing?.groups?.[group.id] && !fresh) {
    groups[group.id] = existing.groups[group.id];
    log(`复用 ${group.id} 项目 ${existing.groups[group.id].projectId.slice(0, 8)}`);
    continue;
  }
  const created = await createGroup(db, group, frozen);
  const clean = assertCleanProject(db, created.projectId);
  groups[group.id] = { ...created, analysisMode: group.analysisMode, dynamicGrid: group.dynamicGrid,
    providerId: group.providerId, cleanAtSetup: clean };
  log(`${group.id}: project=${created.projectId.slice(0, 8)} batch=${created.batchId.slice(0, 8)} `
    + `bindings=${created.bindings.length} speech=${created.speechCopied} missing=${created.speechMissing.length} clean=${JSON.stringify(clean)}`);
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUTPUT_DIR, 'groups.json'), `${JSON.stringify({
  schema: 't03-groups/1',
  generatedAt: new Date().toISOString(),
  dataRoot: root.root,
  dbPath: root.dbPath,
  sourceDbSha256: root.sourceDbSha256,
  dbSha256: root.dbSha256,
  stack,
  providers,
  keyPresence: keys,
  groups,
}, null, 2)}\n`, 'utf8');

// 二次断言：四组项目的分析行必须都是 0，否则「空缓存起跑」不成立。
const checkDb = new Database(root.dbPath, { readonly: true });
try {
  for (const group of Object.values(groups)) {
    const rows = checkDb.prepare(`SELECT count(*) c FROM live_mixcut_formula_material_analysis WHERE projectId=?`).get(group.projectId);
    const libs = checkDb.prepare(`SELECT count(*) c FROM live_mixcut_viral_selling_point_libraries WHERE projectId=?`).get(group.projectId);
    log(`断言 ${group.groupId}: analysis=${rows.c} libraries=${libs.c}`);
    if (rows.c !== 0 || libs.c !== 0) throw new Error(`${group.groupId} 起跑前不是空缓存/空卖点库`);
  }
} finally {
  checkDb.close();
}
console.log(JSON.stringify({ ok: true, groups: Object.fromEntries(Object.entries(groups).map(([id, value]) => [id, {
  projectId: value.projectId, batchId: value.batchId, bindings: value.bindings.length, speechCopied: value.speechCopied,
  speechMissing: value.speechMissing,
}])), dataRoot: root.root }, null, 2));
