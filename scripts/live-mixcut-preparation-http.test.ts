// 工单 05：准备 HTTP 契约（GET/POST/PATCH、视图字段、只读拒绝、错误码、no-store、无模型空批次完成）。
// 隔离临时数据根 + 真实 Next 路由/数据库；不调用真实模型、不接触生产库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preparation-http-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;

register('./typescript-extension-loader.mjs', import.meta.url);

const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const preparationRoutes = await import('../app/api/live-mixcut/batches/[id]/formula/preparation/route.ts');
const { getDb, closeDb } = await import('../lib/db.ts');
const { createBatchProduction, createBatchProductionVersion } = await import('../lib/live-mixcut/versions.ts');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const db = getDb();
assert.ok(path.resolve(db.name).startsWith(root + path.sep), 'HTTP 测试数据库必须位于临时根');

function delay(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }
async function readJson(response: Response): Promise<Json> { return await response.json() as Json; }

let projectId = '';
function request(batchId: string, method: 'GET' | 'POST' | 'PATCH', body?: unknown,
  query: string = `projectId=${encodeURIComponent(projectId)}`): InstanceType<typeof NextRequest> {
  return new NextRequest(`http://localhost/api/live-mixcut/batches/${batchId}/formula/preparation?${query}`, {
    method,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
}
function call(batchId: string, method: 'GET' | 'POST' | 'PATCH', body?: unknown, query?: string) {
  return preparationRoutes[method](request(batchId, method, body, query), { params: Promise.resolve({ id: batchId }) });
}

try {
  const projectResponse = await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'PREP05', editorName: 'http-fixture' }),
  }));
  const projectBody = await readJson(projectResponse);
  assert.equal(projectResponse.status, 201, `创建任务失败：${JSON.stringify(projectBody)}`);
  projectId = (projectBody.project as { id: string }).id;

  const batchId = createBatchProduction(db, projectId, '准备HTTP空批次', undefined, { planningMode: 'formula' });
  const lockedBatchId = createBatchProduction(db, projectId, '准备HTTP只读批次', undefined, { planningMode: 'formula' });
  const lockedVersionId = createBatchProductionVersion(db, lockedBatchId, { copyCount: 1 });
  db.prepare("UPDATE live_mixcut_production_versions SET inputState='frozen' WHERE id=?").run(lockedVersionId);

  // ---------- 1. 未开始时的只读视图 ----------
  let response = await call(batchId, 'GET');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const view = await readJson(response);
  assert.equal(view.version, 'formula-preparation-run/1');  assert.equal(view.projectId, projectId);
  assert.equal(view.batchId, batchId);
  assert.equal(view.editable, true);
  assert.equal(view.run, null);
  assert.equal(view.canGenerateTopics, false);
  assert.equal(view.canEnterTopics, false);
  assert.equal(view.readiness.hasDetailPages, false);
  assert.equal(view.readiness.materialCount, 0);
  assert.equal(view.readiness.canStart, true);
  for (const key of ['detailPageSourceFingerprint', 'detailImageCount', 'libraryId', 'libraryRevision',
    'librarySummaryFingerprint', 'materialRevision', 'materialCount', 'materialListFingerprint',
    'analysisInputFingerprint', 'analysisInputRevision', 'platform']) {
    assert.ok(key in view.inputRevisions, `inputRevisions 缺少 ${key}`);
  }

  // ---------- 2. POST 开始（空输入无需模型即可完成）→ GET 轮询视图 ----------
  response = await call(batchId, 'POST', { providerId: 'fixture-model' });
  const started = await readJson(response);
  assert.equal(response.status, 200, `开始失败：${JSON.stringify(started)}`);
  assert.ok(typeof started.run.runId === 'string' && started.run.runId.length > 0, '返回不透明 runId');
  assert.equal(started.run.state, 'preparing');
  assert.equal(started.run.stageIntents.proxies, 'undecided');
  assert.equal(started.run.stageIntents.extraction, 'skipped');
  assert.equal(started.run.canGenerateTopics, false);
  const runId = started.run.runId as string;

  let finalView: Json = started;
  const deadline = Date.now() + 20_000;
  for (;;) {
    response = await call(batchId, 'GET');
    assert.equal(response.status, 200);
    finalView = await readJson(response);
    if (finalView.run?.state === 'completed') break;
    if (Date.now() > deadline) throw new Error(`等待空批次完成超时：${JSON.stringify(finalView.run ?? null)}`);
    await delay(25);
  }
  const run = finalView.run;
  assert.equal(run.stateLabel, '已完成');
  assert.equal(run.projectId, projectId);
  assert.equal(run.batchId, batchId);
  assert.equal(run.runId, runId);
  assert.equal(run.workerActive, false);
  assert.equal(run.staleReason, null);
  assert.equal(run.inputChanged, false);
  assert.equal(run.canResume, false);
  assert.equal(run.canStart, true);
  assert.equal(run.stages.proxies.key, 'proxies');
  assert.equal(run.stages.proxies.state, 'skipped');
  assert.ok(run.stages.proxies.message.length > 0, '阶段应有可读说明');
  assert.deepEqual(Object.keys(run.stages.proxies).filter(key => ['current', 'next', 'queue', 'mode', 'batchProxySkipped', 'items'].includes(key)).sort(),
    ['batchProxySkipped', 'current', 'items', 'mode', 'next', 'queue']);
  assert.equal(run.stages.proxies.current, null);
  assert.equal(run.stages.proxies.next, null);
  assert.equal(run.stages.proxies.queue.globalBusy, false);
  assert.equal(run.stages.extraction.state, 'skipped');
  assert.equal(run.stages.extraction.label, '卖点提取');
  assert.equal(run.stages.analysis.state, 'skipped');
  assert.equal(run.stages.analysis.missingProxyCount, 0);
  assert.equal(run.stages.comparison.state, 'skipped');
  assert.equal(run.stages.comparison.mode, 'no_library');
  assert.equal(finalView.canGenerateTopics, false, '没有详情页/对照完成不开放生成选题');
  assert.equal(finalView.canEnterTopics, false);
  for (const stageKey of ['proxies', 'extraction', 'analysis', 'comparison'] as const) {
    const stage = run.stages[stageKey];
    for (const countKey of ['total', 'done', 'failed', 'reused', 'pending', 'running']) {
      assert.equal(typeof stage.counts[countKey], 'number', `${stageKey}.counts.${countKey} 应为数字`);
    }
    assert.equal(typeof stage.state, 'string');
    assert.equal(typeof stage.stateLabel, 'string');
    assert.ok(Array.isArray(stage.recovery));
    assert.ok(Array.isArray(stage.errors));
  }
  assert.equal(run.counts.total, 0);
  assert.deepEqual(Object.keys(run.counts).sort(), ['done', 'failed', 'pending', 'reused', 'running', 'total']);
  // 已完成运行再次 stop 不应被降级。
  response = await call(batchId, 'PATCH', { action: 'stop', runId });
  assert.equal(response.status, 200);
  assert.equal((await readJson(response)).run.state, 'completed', '停止不降级已完成运行');
  // 已完成运行的 resume 为幂等回读，不产生新运行。
  response = await call(batchId, 'PATCH', { action: 'resume', runId });
  assert.equal(response.status, 200);
  const resumed = await readJson(response);
  assert.equal(resumed.run.runId, runId);
  assert.equal(resumed.run.state, 'completed');

  // ---------- 3. GET runId 冲突 / 缺项目 / 不存在批次 ----------
  response = await call(batchId, 'GET', undefined, `projectId=${projectId}&runId=old-run`);
  assert.equal(response.status, 409);
  assert.equal(typeof (await readJson(response)).error, 'string');
  response = await call(batchId, 'GET', undefined, '');
  assert.equal(response.status, 400);
  response = await call('missing-batch', 'GET');
  assert.equal(response.status, 404);

  // ---------- 4. POST/PATCH 输入校验与错误码 ----------
  response = await call(batchId, 'POST', {});
  assert.equal(response.status, 400, '缺模型应 400');
  response = await call(batchId, 'POST', { providerId: 'fixture-model', platform: 'not-a-platform' });
  assert.equal(response.status, 400, '非法平台应 400');
  response = await call(batchId, 'POST', { providerId: 'fixture-model', action: 'stop' });
  assert.equal(response.status, 400, 'POST 不接受其他 action');
  response = await call(batchId, 'PATCH', { action: 'bogus', runId });
  assert.equal(response.status, 400);
  response = await call(batchId, 'PATCH', { action: 'stop' });
  assert.equal(response.status, 400);
  response = await call(batchId, 'PATCH', { action: 'resume' });
  assert.equal(response.status, 400);
  response = await call(batchId, 'PATCH', { action: 'stop', runId: 'stale-run' });
  assert.equal(response.status, 409, '旧 runId 拒绝');
  response = await call(batchId, 'PATCH', { action: 'retry', runId, stage: 'bogus' });
  assert.equal(response.status, 400, '非法重试阶段 400');
  response = await call(batchId, 'PATCH', { action: 'retry', runId, stage: 'proxy', assetId: 'missing-asset' });
  assert.equal(response.status, 404, '不在批次内的代理重试 404');
  response = await call(batchId, 'PATCH', { action: 'prioritizeProxy' });
  assert.equal(response.status, 400, '优先代理缺 assetId 400');
  response = await call(batchId, 'PATCH', { action: 'prioritizeProxy', assetId: 'missing-asset' });
  assert.equal(response.status, 404, '优先不在批次的素材 404');
  // 重试不需要的阶段被业务拒绝（这里空批次无卖点库、无失败分析）。
  response = await call(batchId, 'PATCH', { action: 'retry', runId, stage: 'comparison' });
  assert.equal(response.status, 409, '无卖点库重试对照 409');

  // ---------- 5. 只读/锁定批次拒绝所有写操作，GET 仍可读 ----------
  response = await call(lockedBatchId, 'GET');
  assert.equal(response.status, 200);
  const lockedView = await readJson(response);
  assert.equal(lockedView.editable, false);
  assert.equal(lockedView.readiness.canStart, false);
  assert.equal(lockedView.run, null);
  for (const [method, body] of [
    ['POST', { providerId: 'fixture-model' }],
    ['PATCH', { action: 'resume', runId: 'any' }],
    ['PATCH', { action: 'retry', runId: 'any', stage: 'comparison' }],
    ['PATCH', { action: 'prioritizeProxy', assetId: 'any' }],
    ['PATCH', { action: 'stop', runId: 'any' }],
  ] as Array<['POST' | 'PATCH', unknown]>) {
    response = await call(lockedBatchId, method, body);
    assert.equal(response.status, 409, `${method} ${JSON.stringify(body)} 在锁定批次必须拒绝`);
    const errorBody = await readJson(response);
    assert.equal(typeof errorBody.error, 'string');
    assert.equal(typeof errorBody.message, 'string');
  }
  response = await call(lockedBatchId, 'GET');
  assert.equal((await readJson(response)).run, null, '被拒绝的写操作不得留下运行记录');

  console.log('PASS 工单05 HTTP 契约：GET/POST/PATCH、视图字段、只读拒绝、错误码、no-store');
} finally {
  try { closeDb(); } catch { /* 已关闭 */ }
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows 句柄释放稍慢 */ }
}
