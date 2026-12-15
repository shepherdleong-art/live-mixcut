import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { register } from 'node:module';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

register('./typescript-extension-loader.mjs', import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-append-api-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const dbPath = path.join(root, 'data', 'workbench.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','API 追加'),('other','其他项目');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { FORMULA_SCRIPT_APPEND_LIMITS } = await import('../lib/live-mixcut/formula/script-append.ts');
  const { NextRequest } = await import('next/server.js');
  const route = await import('../app/api/live-mixcut/batches/[id]/formula/script-append/route.ts');

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p', 'other']);
  const batch = createBatchProduction(db, 'p', '脚本追加 API', undefined, { planningMode: 'formula' });
  const url = `http://localhost/api/live-mixcut/batches/${batch}/formula/script-append?projectId=p`;
  const params = { params: Promise.resolve({ id: batch }) };
  const post = (body: string, target = url) => route.POST(new NextRequest(target, {
    method: 'POST', body, headers: { 'Content-Type': 'application/json' },
  }), params);
  const payload = {
    requestId: 'api-append-1',
    expectedRevision: 0,
    scripts: [{ title: 'API 标题', bodyText: 'API 第一段\r\n\r\n第二段' }],
  };

  const missingProject = await route.POST(new NextRequest(
    `http://localhost/api/live-mixcut/batches/${batch}/formula/script-append`,
    { method: 'POST', body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } },
  ), params);
  assert.equal(missingProject.status, 400);
  assert.equal((await missingProject.json()).code, 'invalid_input');

  const malformed = await post('{not-json');
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, 'invalid_input');

  const created = await post(JSON.stringify(payload));
  const createdBody = await created.json();
  assert.equal(created.status, 200);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  assert.equal(createdBody.requestId, 'api-append-1');
  assert.equal(createdBody.appendedCount, 1);
  assert.equal(createdBody.appended[0].scriptNumber, '1');
  const storedRow = readFormulaInputs(db, 'p', batch).scripts?.rows[0];
  assert.ok(storedRow && 'bodyText' in storedRow);
  assert.equal(storedRow.bodyText, 'API 第一段\n\n第二段');

  const retried = await post(JSON.stringify({
    ...payload,
    scripts: [{ title: 'API 标题', bodyText: 'API 第一段\n\n第二段' }],
  }));
  assert.equal(retried.status, 200);
  assert.deepEqual(await retried.json(), createdBody, '相同请求标识和内容返回同一回执');
  assert.equal(readFormulaInputs(db, 'p', batch).scripts?.rows.length, 1);

  const changed = await post(JSON.stringify({
    ...payload,
    scripts: [{ title: 'API 标题', bodyText: '同标识换了正文' }],
  }));
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, 'conflict');

  const stale = await post(JSON.stringify({
    requestId: 'api-stale', expectedRevision: 0, scripts: [{ title: '过期', bodyText: '不能写' }],
  }));
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'conflict');
  assert.equal(readFormulaInputs(db, 'p', batch).scripts?.rows.length, 1);

  const wrongProject = await post(JSON.stringify({
    requestId: 'api-other-project', expectedRevision: 1, scripts: [{ title: '越权', bodyText: '不能写' }],
  }), `http://localhost/api/live-mixcut/batches/${batch}/formula/script-append?projectId=other`);
  assert.equal(wrongProject.status, 404);
  assert.equal((await wrongProject.json()).code, 'not_found');

  const oversized = await post(`{"requestId":"huge","expectedRevision":1,"scripts":[{"title":"a","bodyText":"${
    'a'.repeat(FORMULA_SCRIPT_APPEND_LIMITS.bytes + 1)}"}]}`);
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).message, /10 MiB|大小|过大/);
  assert.equal(readFormulaInputs(db, 'p', batch).scripts?.rows.length, 1);

  console.log('script append API: 请求上限、幂等、冲突与项目校验通过');
} finally {
  try { const { closeDb } = await import('../lib/db.ts'); closeDb(); } catch { /* not opened */ }
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
