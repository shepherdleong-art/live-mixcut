import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
register('./typescript-extension-loader.mjs', import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'independent-task-api-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const { NextRequest } = await import('next/server.js');
const projects = await import('../app/api/live-mixcut/projects/route.ts');
const detail = await import('../app/api/live-mixcut/projects/[projectId]/route.ts');
const { closeDb } = await import('../lib/db.ts');
try {
  const empty = await projects.GET();
  assert.equal(empty.status, 200);
  assert.deepEqual((await empty.json()).projects, []);
  const created = await projects.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST', body: JSON.stringify({ storeCode: 'K店', productCode: 'QA01', editorName: '技术验收' }),
    headers: { 'Content-Type': 'application/json' },
  }));
  assert.equal(created.status, 201);
  const project = (await created.json()).project;
  assert.ok(project.batchId);
  closeDb();
  const read = await detail.GET(new NextRequest('http://localhost'), { params: Promise.resolve({ projectId: project.id }) });
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).project, project);
  console.log('independent empty database task API persistence passed');
} finally {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
