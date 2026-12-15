import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import ExcelJS from 'exceljs';

register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-preview-api-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

async function workbookBytes(workbook: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function main() {
  const { assertFormulaApiReady } = await import('../lib/live-mixcut/formula/runtime-readiness.ts');
  await assertFormulaApiReady();
  const { getDb, closeDb } = await import('../lib/db.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const {
    createFormulaManuscriptSession, confirmFormulaImportSession, readFormulaInputs,
  } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { NextRequest } = await import('next/server.js');
  const route = await import('../app/api/live-mixcut/batches/[id]/formula/script-intake/preview/route.ts');
  const db = getDb();
  try {
    seedLiveMixcutProjects({ db }, ['p', 'other']);
    const batchId = createBatchProduction(db, 'p', '预览无副作用', undefined, { planningMode: 'formula' });
    const confirmed = createFormulaManuscriptSession(db, 'p', batchId, {
      filename: '已有成稿',
      expectedRevision: 0,
      scripts: [{ title: '已有标题', bodyText: '已有正文\n第二段' }],
    });
    confirmFormulaImportSession(db, 'p', batchId, confirmed.id, {
      expectedRevision: 0,
      expectedDraftRevision: 0,
      excludedKeys: [],
    });
    createFormulaManuscriptSession(db, 'p', batchId, {
      filename: '待确认草稿',
      expectedRevision: 1,
      scripts: [{ title: '草稿标题', bodyText: '草稿正文' }],
    });
    const before = readFormulaInputs(db, 'p', batchId);
    assert.equal(before.revision, 1);
    assert.equal(before.scripts?.rows.length, 1);
    assert.equal(before.drafts.length, 1);

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('脚本页');
    sheet.addRow(['序号', '标题', '文案', '备注']);
    sheet.addRow([1, '预览标题一', '预览正文一\n第二行', '无关列']);
    sheet.addRow([2, '预览标题二', '预览正文二', '无关列']);
    const second = workbook.addWorksheet('另一页');
    second.addRow(['发布标题', '正文']);
    second.addRow(['第二页标题', '第二页正文']);
    const bytes = await workbookBytes(workbook);
    const base = `/api/live-mixcut/batches/${batchId}/formula/script-intake/preview?projectId=p`;
    const post = (url: string, body: Buffer) => route.POST(new NextRequest(`http://localhost${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(body),
    }), { params: Promise.resolve({ id: batchId }) });

    const automatic = await post(base, bytes);
    assert.equal(automatic.status, 200);
    assert.equal(automatic.headers.get('cache-control'), 'no-store');
    const automaticBody = await automatic.json() as { status: string; reason?: string; candidates: unknown[] };
    assert.equal(automaticBody.status, 'selection_required');
    assert.equal(automaticBody.reason, 'ambiguous');
    assert.equal(automaticBody.candidates.length, 2);

    const chosen = await post(`${base}&sheetId=${sheet.id}&headerRow=1&titleColumn=2&bodyColumn=3`, bytes);
    assert.equal(chosen.status, 200);
    const chosenBody = await chosen.json() as {
      status: string;
      selection: { source: string; sheetName: string };
      samples: Array<{ row: number; title: string; bodyText: string }>;
    };
    assert.equal(chosenBody.status, 'ready');
    assert.equal(chosenBody.selection.source, 'manual');
    assert.equal(chosenBody.selection.sheetName, '脚本页');
    assert.deepEqual(chosenBody.samples.map(item => [item.row, item.title, item.bodyText]), [
      [2, '预览标题一', '预览正文一\n第二行'],
      [3, '预览标题二', '预览正文二'],
    ]);

    const remapped = await post(`${base}&sheetId=${sheet.id}&headerRow=1&titleColumn=3&bodyColumn=2`, bytes);
    assert.equal(remapped.status, 200);
    const remappedBody = await remapped.json() as {
      samples: Array<{ title: string; bodyText: string }>;
    };
    assert.equal(remappedBody.samples[0]!.title, '预览正文一\n第二行');
    assert.equal(remappedBody.samples[0]!.bodyText, '预览标题一');

    const sameColumn = await post(`${base}&sheetId=${sheet.id}&headerRow=1&titleColumn=2&bodyColumn=2`, bytes);
    assert.equal(sameColumn.status, 400);
    assert.match((await sameColumn.json() as { message: string }).message, /同一列/);

    const outOfBounds = await post(`${base}&sheetId=${sheet.id}&headerRow=1&titleColumn=2&bodyColumn=9`, bytes);
    assert.equal(outOfBounds.status, 400);
    assert.match((await outOfBounds.json() as { message: string }).message, /超出/);

    const partial = await post(`${base}&sheetId=${sheet.id}`, bytes);
    assert.equal(partial.status, 400);

    const invalidWorkbook = await post(base, Buffer.from('不是工作簿'));
    assert.equal(invalidWorkbook.status, 400);

    const otherProject = await post(
      `/api/live-mixcut/batches/${batchId}/formula/script-intake/preview?projectId=other`,
      bytes,
    );
    assert.equal(otherProject.status, 404);

    const missingProject = await post(
      `/api/live-mixcut/batches/${batchId}/formula/script-intake/preview`,
      bytes,
    );
    assert.equal(missingProject.status, 400);

    assert.equal('GET' in route, false);
    assert.equal('PUT' in route, false);
    assert.equal('PATCH' in route, false);
    assert.equal('DELETE' in route, false);

    const after = readFormulaInputs(db, 'p', batchId);
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.scripts, before.scripts);
    assert.deepEqual(after.drafts, before.drafts);
    assert.equal(after.materials, before.materials);
    console.log('script-intake-preview-api: 自动预览、换列、错误请求与取消不产生批次或草稿变更');
  } finally {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

await main();
