// 实拍混剪共用的「AI 模型」（工单 13）：公共 API + 真实 SQLite 和数据目录文件，不调用任何模型。
// 跑法：node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-ai-model.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-ai-model-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
const { NextRequest } = await import('next/server.js');
const providers = await import('../app/api/providers/script/route.ts');
const provider = await import('../app/api/providers/script/[id]/route.ts');
const aiModel = await import('../app/api/live-mixcut/ai-model/route.ts');
const { closeDb } = await import('../lib/db.ts');

const json = (url: string, body: unknown, method = 'POST') => new NextRequest(url, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const read = async (response: Response) => {
  const body = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(body)}`);
  return body;
};
const view = async () => read(await aiModel.GET());
const save = (providerId: unknown) => aiModel.PUT(json('http://localhost/api/live-mixcut/ai-model', { providerId }, 'PUT'));
const add = async (name: string, supportsVision: boolean) => read(await providers.POST(json('http://localhost/api/providers/script', {
  name, baseUrl: 'https://ai-model-fixture.invalid', apiKey: 'fixture-only', model: `${name}-model`,
  supportsVision, executionScope: 'external',
})));
const preferencesFile = path.join(root, 'data', 'live-mixcut-preferences.json');

try {
  const visionA = await add('看图模型A', true);
  const visionB = await add('看图模型B', true);
  const textOnly = await add('文字模型', false);

  // 只列能看图的模型；没选过时 selected 为 null，界面显示「请选择模型」。
  let current = await view();
  const ids = current.models.map((model: { id: string }) => model.id);
  assert(ids.includes(visionA.id) && ids.includes(visionB.id), '能看图的模型都在列表里');
  assert(!ids.includes(textOnly.id), '只能处理文字的模型不在列表里');
  assert.equal(current.selected, null);
  assert(!fs.existsSync(preferencesFile), '读取不写文件');

  // 只能处理文字的模型、不存在的模型、空值都选不了，原来的选择不变。
  for (const bad of [textOnly.id, 'missing-provider', '']) {
    const response = await save(bad);
    assert.equal(response.status, 400, `选 ${JSON.stringify(bad)} 应被拒绝`);
  }
  assert.equal((await view()).selected, null);

  // 选了以后存在数据目录里，再读还是它（重启应用也一样：每次都从文件读）。
  current = await read(await save(visionB.id));
  assert.equal(current.selected.id, visionB.id);
  assert.equal((await view()).selected.id, visionB.id);
  assert.equal(JSON.parse(fs.readFileSync(preferencesFile, 'utf8')).aiProviderId, visionB.id);
  assert.deepEqual(fs.readdirSync(path.dirname(preferencesFile)).filter(name => name.endsWith('.tmp')), [], '不留临时文件');

  // 换模型覆盖旧选择。
  assert.equal((await read(await save(visionA.id))).selected.id, visionA.id);
  assert.equal((await view()).selected.id, visionA.id);

  // 选中的模型停用了：不在列表里，也当没选；再启用又回来。
  await read(await provider.PUT(json(`http://localhost/api/providers/script/${visionA.id}`, { enabled: false }, 'PUT'),
    { params: Promise.resolve({ id: visionA.id }) }));
  current = await view();
  assert(!current.models.some((model: { id: string }) => model.id === visionA.id));
  assert.equal(current.selected, null, '停用的模型不能继续当选中');
  await read(await provider.PUT(json(`http://localhost/api/providers/script/${visionA.id}`, { enabled: true }, 'PUT'),
    { params: Promise.resolve({ id: visionA.id }) }));
  assert.equal((await view()).selected.id, visionA.id);

  // 文件坏了不报错，当没选；重新选择会写回一份好的。
  fs.writeFileSync(preferencesFile, '{not json');
  assert.equal((await view()).selected, null);
  assert.equal((await read(await save(visionB.id))).selected.id, visionB.id);
  assert.equal(JSON.parse(fs.readFileSync(preferencesFile, 'utf8')).aiProviderId, visionB.id);

  console.log('live-mixcut-ai-model: 只列能看图的模型、拒绝不能用的模型、选择存进数据目录、停用后不再选中、坏文件不报错');
} finally {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
