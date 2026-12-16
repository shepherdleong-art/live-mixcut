import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { seedFormulaMaterialAnalysis } from './live-mixcut-test-helpers.ts';

register('./typescript-extension-loader.mjs', import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-material-'));
process.env.LIVE_MIXCUT_DATA_ROOT = process.env.CREATIVE_STUDIO_DATA_ROOT = root;
assert.equal(process.env.LIVE_MIXCUT_DATA_ROOT, root);
assert.equal(process.env.CREATIVE_STUDIO_DATA_ROOT, root);
const { getDb, closeDb } = await import('../lib/db.ts');
function openFixture() {
  const db = getDb();
  const [main] = db.pragma('database_list') as { file: string }[];
  assert.equal(fs.realpathSync(main!.file), fs.realpathSync(path.join(root, 'data', 'workbench.db')));
  return db;
}
let db = openFixture();
const { NextRequest } = await import('next/server.js');
const projects = await import('../app/api/live-mixcut/projects/route.ts');
const preview = await import('../app/api/live-mixcut/assets/[assetId]/preview/route.ts');
const proxies = await import('../app/api/live-mixcut/batches/[id]/formula/preview-proxies/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { registerManagedCopy, registerLinkedSource, listAssetSources, resolveSourceFilePath,
  verifyAssetSources } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { saveFormulaMaterialFolders } = await import('../lib/live-mixcut/formula/material-folder-store.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { verifyFormulaCandidate } = await import('../lib/live-mixcut/formula/candidate-media.ts');
const { getPreviewProxyRow } = await import('../lib/live-mixcut/preview-proxy/store.ts');
const { waitForPreviewProxyQueue } = await import('../lib/live-mixcut/preview-proxy/queue.ts');

try {
  const response = await projects.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'LEGACY03', editorName: '历史验收' }),
  }));
  const project = (await response.json()).project.id as string;
  const makeBatch = (name: string) => createBatchProduction(db, project, name, undefined, { planningMode: 'formula' });
  const old = makeBatch('历史托管');
  const camera = path.join(root, 'M7.mp4');
  const linked = path.join(root, 'M8.mp4');
  for (const file of [camera, linked]) {
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=' + (file === camera ? 'red' : 'blue') + ':s=1280x736:d=3',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  }
  const assetId = await registerManagedCopy(db, project, { sourcePath: camera });
  const bind = (batch: string, id: string, file: string) => registerFormulaAssetBinding(db, project, batch,
    { assetId: id, sourcePath: path.basename(file), assignDefaultCode: true });
  bind(old, assetId, camera);
  saveFormulaMaterialFolders(db, project, old, { assetId, folders: ['hook_opening'], expectedRevision: 0 });
  await seedFormulaMaterialAnalysis({ db }, project, old);
  const items = (batch: string) => readFormulaMaterialView(db, project, batch).items;
  const [original] = items(old);
  assert.ok(original?.analysis && original.codes.length && original.range && original.usableRangeOrigin === 'manual');
  assert.deepEqual(original.folders, ['hook_opening']);
  const onlyLinked = makeBatch('原路径');
  const second = await registerLinkedSource(db, project, { filePath: linked, displayName: 'M8.mp4' });
  bind(onlyLinked, second, linked);
  const mixed = makeBatch('混合');
  // 无提示词身份的历史分析只能归属唯一绑定。混合批次使用另一份历史原片。
  const third = path.join(root, 'M9.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=green:s=320x180:d=3', '-c:v', 'libx264', third]);
  const other = await registerManagedCopy(db, project, { sourcePath: third });
  bind(mixed, other, third);
  bind(mixed, second, linked);
  assert.deepEqual(items(old), [original]);
  assert.deepEqual(items(onlyLinked).map(item => item.assetId), [second]);
  assert.deepEqual(new Set(items(mixed).map(item => item.assetId)), new Set([other, second]));
  const prepare = async (id: string) => {
    const result = await proxies.PATCH(new NextRequest(
      'http://localhost/api/live-mixcut/batches/' + id + '/formula/preview-proxies?projectId=' + project,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'generate', assetId }) }),
    { params: Promise.resolve({ id }) });
    assert.equal(result.status, 200);
    await waitForPreviewProxyQueue(db);
    const row = getPreviewProxyRow(db, project, assetId)!;
    assert.equal(row.status, 'ready', row.failureReason ?? '');
    return row.proxyPath;
  };
  const proxy = await prepare(old);
  const sources = listAssetSources(db, assetId);
  assert.deepEqual(sources.map(s => s.sourceKind), ['managed']);
  assert.deepEqual(listAssetSources(db, second).map(s => s.sourceKind), ['linked']);
  const managed = resolveSourceFilePath(sources[0]!.locationJson);
  const files = () => [managed, linked, camera, proxy].map(file => fs.statSync(file).mtimeMs);
  const snapshot = () => [old, onlyLinked, mixed].map(items);
  const before = snapshot();
  const times = files();
  closeDb();
  db = openFixture();
  assert.deepEqual(snapshot(), before);
  assert.equal(await prepare(old), proxy);
  assert.deepEqual(files(), times);
  const formal = () => verifyFormulaCandidate(db, project, assetId, original.contentFingerprint,
    sources.map(s => ({ id: s.id, location: s.locationJson })), new AbortController().signal);
  const play = async () => {
    const result = await preview.GET(new NextRequest(
      'http://localhost/api/live-mixcut/assets/' + assetId + '/preview?projectId=' + project),
    { params: Promise.resolve({ assetId }) });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('x-preview-source'), 'proxy');
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), fs.readFileSync(proxy));
  };
  assert.equal((await formal())?.location.kind, 'managed');
  await play();
  fs.renameSync(managed, managed + '.backup');
  await verifyAssetSources(db, assetId);
  await play();
  assert.equal(await formal(), null);
  const [offline] = items(old);
  assert.equal(offline!.available, false);
  assert.equal(offline!.offlineProxyAvailable, true);
  assert.deepEqual(offline!.codes.map(code => code.logicalCode), ['M7']);
  assert.deepEqual(offline!.codes[0]!.candidateAssetIds, []);
  assert.deepEqual(offline!.range, original.range);
  assert.deepEqual(offline!.analysis, original.analysis);
  fs.copyFileSync(linked, managed);
  await verifyAssetSources(db, assetId);
  assert.equal(await formal(), null);
  fs.renameSync(managed + '.backup', managed);
  await verifyAssetSources(db, assetId);
  assert.equal((await formal())?.location.kind, 'managed');
  assert.deepEqual(files(), times);
  assert.deepEqual(items(old)[0]!.codes, original.codes);
  // 独立导入合同。脚本表、详情页图和外部配音另有完整浏览器回归。
  const fonts = await import('../app/api/packaging/user-font/route.ts');
  const music = await import('../app/api/final-edit-bgm/route.ts');
  const { importLut, getLut } = await import('../lib/live-mixcut/lut-catalog.ts');
  const upload = (field: string, file: string, type: string) => {
    const body = new FormData();
    body.append(field, new File([fs.readFileSync(file)], path.basename(file), { type }));
    return new Request('http://localhost/', { method: 'POST', body });
  };
  const font = await fonts.POST(upload('font', 'packaging/fonts/FZY4JW.TTF', 'font/ttf'));
  assert.equal(font.status, 200);
  assert.ok((await font.json()).font);
  const wav = path.join(root, 'music.wav');
  await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=5', wav]);
  const bgm = await music.POST(upload('files', wav, 'audio/wav'));
  const library = await bgm.json();
  assert.ok(bgm.ok && library.tracks?.length === 1, JSON.stringify(library));
  const cube = Buffer.from('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
  const lut = await importLut(db, { filename: 'identity.cube', mimeType: 'text/plain', data: cube });
  assert.equal(getLut(db, lut.id)?.displayName, 'identity.cube');
  console.log('Legacy managed, linked, mixed, restart, preview, offline, replacement and recovery passed');
} finally {
  await waitForPreviewProxyQueue(db);
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
