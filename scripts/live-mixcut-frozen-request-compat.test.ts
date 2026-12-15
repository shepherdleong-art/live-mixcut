import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-frozen-request-compat-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const db = new Database(path.join(root, 'test.db'));

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT NOT NULL); INSERT INTO projects (id,name) VALUES ('p','旧冻结请求');");
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { appendFormulaScripts } = await import('../lib/live-mixcut/formula/script-append.ts');
  const { matchingScripts } = await import('../lib/live-mixcut/formula/generation.ts');
  type FormulaGenerationRequest = import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p']);
  const batchId = createBatchProduction(db, 'p', '确认修订链', undefined, { planningMode: 'formula' });
  const first = appendFormulaScripts(db, 'p', batchId, {
    requestId: 'compat-chain-1', expectedRevision: 0,
    scripts: [{ title: '链首', bodyText: '链首正文' }],
  });
  const second = appendFormulaScripts(db, 'p', batchId, {
    requestId: 'compat-chain-2', expectedRevision: first.revision,
    scripts: [{ title: '修订后', bodyText: '修订正文' }],
  });
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO live_mixcut_viral_write_runs
    (id,projectId,batchId,sellingPointLibraryId,state,phase,settingsJson,frozenJson,templatePlanJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
    VALUES ('run-compat','p',?,NULL,'completed','done','{}','{}','[]','{}','[]',0,NULL,?,?)`).run(batchId, now, now);
  db.prepare(`INSERT INTO live_mixcut_viral_confirmations
    (id,runId,projectId,batchId,scriptsSessionId,revision,confirmedAt) VALUES ('confirm-compat','run-compat','p',?,?,1,?)`)
    .run(batchId, first.sessionId, now);

  const legacyScript = { key: '1:2', scriptNumber: '1', platform: '抖音', bodyText: '旧稿正文',
    codes: ['M1'], source: { sheet: 'AI 脚本', row: 2, cells: {} }, targetDurationSec: 8
  } as unknown as FormulaGenerationRequest['input']['scripts'][number];
  const chainCaptured = {
    settings: { scriptsSessionId: second.sessionId },
    sessions: [{ id: second.sessionId, kind: 'scripts', filename: '追加脚本' }],
  } as unknown as FormulaGenerationRequest['input'];
  assert.equal(matchingScripts(db, 'p', batchId, chainCaptured, [legacyScript])[0]!.codes, undefined,
    '旧请求缺少布尔字段时，当前会话由 AI 确认会话修订而来仍进入逐句配镜');
  assert.deepEqual(matchingScripts(db, 'p', batchId, chainCaptured,
    [{ ...legacyScript, requiresLineMatching: false }])[0]!.codes, ['M1'],
    '新请求有严格 false 时必须按单稿字段保留固定编号，不受旧确认链影响');

  const aiFilenameCaptured = {
    settings: { scriptsSessionId: 'ai-session' },
    sessions: [{ id: 'ai-session', kind: 'scripts', filename: 'AI脚本-旧冻结.xlsx' }],
  } as unknown as FormulaGenerationRequest['input'];
  assert.equal(matchingScripts(db, 'p', batchId, aiFilenameCaptured, [legacyScript])[0]!.codes, undefined,
    '旧请求缺少布尔字段时，AI脚本- 文件名回退为自动配镜');
  assert.deepEqual(matchingScripts(db, 'p', batchId, aiFilenameCaptured,
    [{ ...legacyScript, requiresLineMatching: false }])[0]!.codes, ['M1'],
    '有严格 false 时即使会话名叫 AI脚本- 也保留固定编号');

  const plainCaptured = {
    settings: { scriptsSessionId: 'plain-session' },
    sessions: [{ id: 'plain-session', kind: 'scripts', filename: '旧六列.xlsx' }],
  } as unknown as FormulaGenerationRequest['input'];
  assert.deepEqual(matchingScripts(db, 'p', batchId, plainCaptured, [legacyScript])[0]!.codes, ['M1'],
    '旧请求缺少布尔字段且不是 AI 会话时保持固定公式');
  assert.equal(matchingScripts(db, 'p', batchId, plainCaptured,
    [{ ...legacyScript, requiresLineMatching: true }])[0]!.codes, undefined,
    '有严格 true 时必须按单稿字段进入自动配镜');
  console.log('frozen request compat: 旧布尔缺省回退文件名/确认修订链，新字段严格按单稿生效');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
