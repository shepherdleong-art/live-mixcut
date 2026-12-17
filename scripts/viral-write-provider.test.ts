import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';

register('./typescript-extension-loader.mjs', import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-write-provider-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
fs.writeFileSync(path.join(root, 'config.yaml'), 'model_list: []\n');
const { NextRequest } = await import('next/server.js');
const { getDb, closeDb } = await import('../lib/db.ts');
const { POST, PATCH } = await import('../app/api/live-mixcut/viral/write-runs/route.ts');
const { resolveTextJsonModel } = await import('../lib/media-core/adapters/text-json.ts');
const { describeViralModelFailure } = await import('../lib/live-mixcut/viral/copywriter.ts');

const originalFetch = globalThis.fetch;
let requests = 0;
globalThis.fetch = async () => { requests++; throw new Error('unexpected request'); };
try {
  const db = getDb();
  db.prepare("UPDATE script_providers SET apiKey='fixture' WHERE id='deepseek'").run();
  // 有公司模型配置、没有代理状态。应在读写稿件前返回同一原因，不能创建一批失败稿。
  const url = 'http://localhost/api/live-mixcut/viral/write-runs?projectId=p&batchId=b';
  for (const planVersion of ['copy-plan/99', true, null]) {
    const invalid = await POST(new NextRequest(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'deepseek', platformCounts: { 淘宝信息流: 1 }, planVersion }),
    }));
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).message, /不支持的写稿计划版本/);
  }
  for (const action of ['start', 'continue', 'retry']) {
    const start = action === 'start';
    const response = await (start ? POST : PATCH)(new NextRequest(url, {
      method: start ? 'POST' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'deepseek', platformCounts: { 淘宝信息流: 3 },
        action, runId: 'r', copyIndex: 1 }),
    }));
    const body = await response.json();
    assert.equal(body.code, 'runtime_stopped', action);
    assert.equal(response.status, 409);
    assert.match(body.message, /LiteLLM.*未启动/);
  }
  assert.equal(db.prepare('SELECT COUNT(*) FROM live_mixcut_viral_write_runs').pluck().get(), 0);

  // 运行中代理退出时，单条失败经过写稿诊断入口仍应保留已知本机原因。
  const model = await resolveTextJsonModel('deepseek', { refType: 'viral_write', refId: 'b' });
  await assert.rejects(model.complete({ systemPrompt: '', userPrompt: '', signal: new AbortController().signal }),
    (error: unknown) => {
      assert.match(describeViralModelFailure(model, error), /LiteLLM.*未启动/);
      return true;
    });
  assert.equal(requests, 0);
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
