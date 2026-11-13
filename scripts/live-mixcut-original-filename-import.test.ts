import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import ExcelJS from 'exceljs';
register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 票 03：原始文件名导入与自动编号。
 *
 * 使用真实上传 API、真实临时 SQLite、真实 FFmpeg 视频和真实托管副本；
 * 不替换导入、身份、编号或 SQLite，也不调用任何模型。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-original-import-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

const { NextRequest } = await import('next/server.js');
const projectRoutes = await import('../app/api/live-mixcut/projects/route.ts');
const assetRoutes = await import('../app/api/live-mixcut/assets/import/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { closeDb, getDb } = await import('../lib/db.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { createFormulaImportSession, confirmFormulaImportSession, readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
const { getFormulaMaterialIndex } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { readFormulaMaterialNotes, saveFormulaMaterialNote } = await import('../lib/live-mixcut/formula/material-notes.ts');
const { selectFormulaScript } = await import('../lib/live-mixcut/formula/script-selection.ts');
const { computeFileSha256, listAssetSources, resolveSourceFilePath } = await import('../lib/live-mixcut/media-catalog.ts');

const read = async (response: Response) => {
  const body = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(body)}`);
  return body;
};

type Project = { id: string; batchId: string };
let project: Project;
let outsideFetchCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
  outsideFetchCalls += 1;
  return originalFetch(...args);
}) as typeof fetch;

async function video(name: string, color: string): Promise<string> {
  const file = path.join(root, name);
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24:d=0.6`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file]);
  return file;
}

async function upload(file: string, filename: string, sourcePath: string) {
  const form = new FormData();
  form.append('files', new File([fs.readFileSync(file)], filename, { type: 'video/mp4' }));
  form.append('sourcePaths', JSON.stringify([sourcePath]));
  const body = await read(await assetRoutes.POST(new NextRequest(
    `http://localhost/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${project.batchId}`,
    { method: 'POST', body: form },
  )));
  assert.deepEqual(body.errors, [], JSON.stringify(body.errors));
  assert.equal(body.receipts.length, 1);
  return body.receipts[0] as { filename: string; assetId: string; bindingId: string };
}

async function uploadTo(batchId: string, file: string, filename: string, sourcePath: string) {
  const form = new FormData();
  form.append('files', new File([fs.readFileSync(file)], filename, { type: 'video/mp4' }));
  form.append('sourcePaths', JSON.stringify([sourcePath]));
  const body = await read(await assetRoutes.POST(new NextRequest(
    `http://localhost/api/live-mixcut/assets/import?projectId=${project.id}&formulaBatchId=${batchId}`,
    { method: 'POST', body: form },
  )));
  assert.deepEqual(body.errors, [], JSON.stringify(body.errors));
  assert.equal(body.receipts.length, 1);
  return body.receipts[0] as { filename: string; assetId: string; bindingId: string };
}

function index(batchId: string) {
  return getFormulaMaterialIndex(getDb(), project.id, batchId);
}

function view(batchId: string) {
  return readFormulaMaterialView(getDb(), project.id, batchId);
}

async function confirmWorkbook(batchId: string, kind: 'materials' | 'scripts', workbook: ExcelJS.Workbook) {
  const inputs = readFormulaInputs(getDb(), project.id, batchId);
  const session = await createFormulaImportSession(getDb(), project.id, batchId, {
    kind, filename: `${kind}.xlsx`, bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
    expectedRevision: inputs.revision,
  });
  confirmFormulaImportSession(getDb(), project.id, batchId, session.id, {
    expectedRevision: inputs.revision, excludedKeys: [],
  });
}

try {
  project = (await read(await projectRoutes.POST(new NextRequest('http://localhost/api/live-mixcut/projects', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storeCode: 'K店', productCode: 'ORIGINAL03', editorName: '技术验收' }),
  })))).project as Project;

  const rawA = await video('raw-a.mp4', 'red');
  const rawB = await video('raw-b.mp4', 'blue');
  const rawC = await video('raw-c.mp4', 'green');
  const rawD = await video('raw-d.mp4', 'yellow');
  const rawE = await video('raw-e.mp4', 'magenta');
  const originalHash = await computeFileSha256(rawA);

  // 没有脚本、素材表或文件名前缀，真实上传入口也直接建立身份和软件编号。
  const first = await upload(rawA, 'IMG_20261113_0001.mp4', '手机/DCIM/IMG_20261113_0001.mp4');
  let current = index(project.batchId);
  const binding = current.bindings.find(item => item.id === first.bindingId)!;
  assert.equal(binding.logicalCode, 'M1');
  assert.equal(binding.detectedCode, null);
  let materialView = view(project.batchId);
  assert.equal(materialView.items.length, 1);
  assert.equal(materialView.items[0].sources[0].sourceName, 'IMG_20261113_0001.mp4');
  assert.equal(materialView.items[0].sources[0].sourcePath, '手机/DCIM/IMG_20261113_0001.mp4');
  const noteInput = readFormulaMaterialNotes(getDb(), project.id, project.batchId);
  saveFormulaMaterialNote(getDb(), project.id, project.batchId, first.bindingId, {
    expectedRevision: noteInput.revision, expectedProfileId: null,
    content: { description: '人工确认的原片说明', category: '外观展示', sellingPoints: [], actions: [], speech: 'no', evidence: [] },
  });

  // 同路径重复导入复用同一身份和绑定。
  const repeated = await upload(rawA, 'IMG_20261113_0001.mp4', '手机/DCIM/IMG_20261113_0001.mp4');
  assert.equal(repeated.assetId, first.assetId);
  assert.equal(repeated.bindingId, first.bindingId);
  assert.equal(index(project.batchId).bindings.length, 1);

  // 同内容不同路径建立可追溯来源，但共享默认编号，素材数仍为一。
  const alternate = await upload(rawA, 'IMG_20261113_0001.mp4', '备份/IMG_20261113_0001.mp4');
  assert.equal(alternate.assetId, first.assetId);
  assert.notEqual(alternate.bindingId, first.bindingId);
  current = index(project.batchId);
  assert.equal(current.bindings.find(item => item.id === alternate.bindingId)?.logicalCode, 'M1');
  materialView = view(project.batchId);
  assert.equal(materialView.items.length, 1);
  assert.equal(materialView.items[0].sources.length, 2);
  assert.equal(materialView.items[0].description, '人工确认的原片说明', '新增来源不能丢既有人工资料');

  // 同名但内容不同必须成为另一条素材，并取得下一个未占用编号。
  const sameName = await upload(rawB, 'IMG_20261113_0001.mp4', '另一部相机/IMG_20261113_0001.mp4');
  assert.notEqual(sameName.assetId, first.assetId);
  current = index(project.batchId);
  assert.equal(current.bindings.find(item => item.id === sameName.bindingId)?.logicalCode, 'M2');
  materialView = view(project.batchId);
  assert.equal(materialView.items.length, 2);
  assert.equal(materialView.items.flatMap(item => item.sources).length, 3);
  assert.equal((getDb().prepare('SELECT count(*) AS count FROM live_mixcut_assets WHERE projectId=?').get(project.id) as { count: number }).count, 2);

  // 原片不变，也没有导入触发模型。
  assert.equal(await computeFileSha256(rawA), originalHash);
  assert.equal(fs.existsSync(rawA), true);
  assert.equal(fs.statSync(rawA).size > 0, true);
  const managed = listAssetSources(getDb(), first.assetId).find(item => item.sourceKind === 'managed');
  assert(managed, '真实导入仍保留既有托管副本');
  const managedPath = resolveSourceFilePath(managed.locationJson);
  assert.notEqual(path.resolve(managedPath), path.resolve(rawA));
  assert.equal(await computeFileSha256(managedPath), originalHash);
  assert.equal(outsideFetchCalls, 0, '导入不得调用模型或其他网络服务');

  // 并发重复：同内容两条请求只算一条素材；两个不同内容取得互不冲突的编号。
  const concurrentBatch = createBatchProduction(getDb(), project.id, '并发导入', undefined, { planningMode: 'formula' });
  const [sameOne, sameTwo] = await Promise.all([
    uploadTo(concurrentBatch, rawC, '并发素材.mp4', '手机甲/并发素材.mp4'),
    uploadTo(concurrentBatch, rawC, '并发素材.mp4', '手机乙/并发素材.mp4'),
  ]);
  assert.equal(sameOne.assetId, sameTwo.assetId);
  current = index(concurrentBatch);
  assert.deepEqual([...new Set(current.bindings.map(item => item.logicalCode))], ['M1']);
  assert.equal(current.bindings.length, 2);
  assert.equal(view(concurrentBatch).items.length, 1);
  assert.equal(view(concurrentBatch).items[0].sources.length, 2);
  const [differentOne, differentTwo] = await Promise.all([
    uploadTo(concurrentBatch, rawD, '并发D.mp4', '手机丙/并发D.mp4'),
    uploadTo(concurrentBatch, rawE, '并发E.mp4', '手机丁/并发E.mp4'),
  ]);
  current = index(concurrentBatch);
  assert.deepEqual(current.bindings.filter(item => [differentOne.bindingId, differentTwo.bindingId].includes(item.id))
    .map(item => item.logicalCode).sort(), ['M2', 'M3']);
  assert.equal(new Set(current.bindings.map(item => item.assetId)).size, 3);

  // 关闭并重新打开数据库后编号不漂移；再次导入仍返回原绑定。
  closeDb();
  current = index(concurrentBatch);
  const stable = new Map(current.bindings.map(item => [item.assetId, item.logicalCode]));
  assert.equal(stable.get(sameOne.assetId), 'M1');
  assert.deepEqual([stable.get(differentOne.assetId), stable.get(differentTwo.assetId)].sort(), ['M2', 'M3']);
  const afterRestart = await uploadTo(concurrentBatch, rawC, '并发素材.mp4', '手机甲/并发素材.mp4');
  assert.equal(afterRestart.bindingId, sameOne.bindingId);
  assert.equal(index(concurrentBatch).bindings.find(item => item.id === sameOne.bindingId)?.logicalCode, 'M1');

  // 素材表 M1 与外来脚本缺号 M2 都必须避开；无关新素材取得 M3，M2 仍是明确缺号。
  const conflictBatch = createBatchProduction(getDb(), project.id, '编号冲突', undefined, { planningMode: 'formula' });
  const materials = new ExcelJS.Workbook();
  const materialSheet = materials.addWorksheet('素材');
  materialSheet.addRow(['逻辑编号', '画面描述']);
  materialSheet.addRow(['M1', '旧表里已有 M1']);
  await confirmWorkbook(conflictBatch, 'materials', materials);
  const scripts = new ExcelJS.Workbook();
  const scriptSheet = scripts.addWorksheet('脚本');
  scriptSheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  scriptSheet.addRow([1, '抖音', 1, 3, 'M2', '旧脚本引用缺号 M2。']);
  await confirmWorkbook(conflictBatch, 'scripts', scripts);
  const conflictUpload = await uploadTo(conflictBatch, rawA, 'IMG_20261113_0003.mp4', '冲突/IMG_20261113_0003.mp4');
  current = index(conflictBatch);
  assert.equal(current.bindings.find(item => item.id === conflictUpload.bindingId)?.logicalCode, 'M3');
  const missingM2 = current.codes.find(item => item.logicalCode === 'M2')!;
  assert.equal(missingM2.candidateAssetIds.length, 0);
  assert.equal(missingM2.status, 'undefined');
  assert.deepEqual(missingM2.referencedBy, ['1']);
  const nextConflict = await uploadTo(conflictBatch, rawB, 'IMG_20261113_0004.mp4', '冲突/IMG_20261113_0004.mp4');
  current = index(conflictBatch);
  assert.equal(current.bindings.find(item => item.id === nextConflict.bindingId)?.logicalCode, 'M4');
  assert.equal(current.codes.find(item => item.logicalCode === 'M2')?.candidateAssetIds.length, 0, '不能用新素材补旧公式缺号');

  // 已绑定编号本身也必须跳过，即使素材表没有定义它。
  const boundBatch = createBatchProduction(getDb(), project.id, '已绑定编号', undefined, { planningMode: 'formula' });
  const occupied = await uploadTo(boundBatch, rawC, 'M1_已占用.mp4', '已绑定/M1_已占用.mp4');
  const afterOccupied = await uploadTo(boundBatch, rawD, 'IMG_20261113_0005.mp4', '已绑定/IMG_20261113_0005.mp4');
  current = index(boundBatch);
  assert.equal(current.bindings.find(item => item.id === occupied.bindingId)?.logicalCode, 'M1');
  assert.equal(current.bindings.find(item => item.id === afterOccupied.bindingId)?.logicalCode, 'M2');

  // 新来源继承已有平台限制，旧编号和软件编号并存；旧公式仍能定位同一素材。
  const platformBatch = createBatchProduction(getDb(), project.id, '平台兼容', undefined, { planningMode: 'formula' });
  const legacy = await uploadTo(platformBatch, rawA, 'G1_产品展示_材质-牛皮_抖快.mp4', '旧素材/G1_产品展示_材质-牛皮_抖快.mp4');
  const rawSource = await uploadTo(platformBatch, rawA, 'IMG_20261113_0006.mp4', '手机/IMG_20261113_0006.mp4');
  current = index(platformBatch);
  const legacyBinding = current.bindings.find(item => item.id === legacy.bindingId)!;
  const rawBinding = current.bindings.find(item => item.id === rawSource.bindingId)!;
  assert.equal(legacyBinding.logicalCode, 'G1');
  assert.equal(rawBinding.logicalCode, 'M1');
  materialView = view(platformBatch);
  const platformItem = materialView.items.find(item => item.assetId === legacy.assetId)!;
  const inherited = platformItem.sources.find(source => source.bindingId === rawSource.bindingId)!;
  assert.deepEqual(inherited.platforms, ['抖音'], '新来源不能解除原平台限制');
  assert.deepEqual(new Set(platformItem.codes.map(code => code.logicalCode)), new Set(['G1', 'M1']));
  assert.equal(platformItem.sources.length, 2);
  const oldFormula = selectFormulaScript({
    scriptNumber: 'legacy', copyIndex: 1, codes: ['G1'],
    bindings: current.bindings.map(item => ({
      assetId: item.assetId, contentFingerprint: item.contentFingerprint, fileName: item.sourceName,
      logicalCode: item.logicalCode, available: item.available, excludedReason: item.excludedReason,
    })),
  });
  assert.equal(oldFormula.codes[0].missing, false);
  assert.equal(oldFormula.codes[0].file?.assetId, legacy.assetId);

  console.log('formula-original-filename-import: 真实上传、自动编号、并发、重启、同名异内容、平台继承、冲突跳过与旧公式定位通过');
} finally {
  globalThis.fetch = originalFetch;
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
