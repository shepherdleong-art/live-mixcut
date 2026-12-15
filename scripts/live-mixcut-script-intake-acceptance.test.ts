import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import ExcelJS from 'exceljs';
import type { NextRequest as NextRequestType } from 'next/server';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 工单 07：不依赖 P 盘的合成工作簿 + 公共 API 验收。
 * 预期值来自本文件的手写 fixture，不由待测解析器生成；真实样表另由正式页面验收覆盖。
 */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-intake-acceptance-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

const normalizeNewlines = (value: string) => value.replace(/\r\n?/g, '\n');
const titles = Array.from({ length: 40 }, (_, index) => {
  const number = String(index + 1).padStart(2, '0');
  return `合成验收标题${number}`;
});
const bodies = Array.from({ length: 40 }, (_, index) => {
  const title = titles[index]!;
  const number = String(index + 1).padStart(2, '0');
  const tail = `第二段${number}：保留标点、空格与段落\n\n第三段${number}：合成正文结束。`;
  if (index === 0) return `${title}｜标题前缀原句必须保留\n${tail}`;
  if (index === 16) return `第18行独立正文，不在开头重复标题\n${tail}`;
  return `合成正文${number}首行\n${tail}`;
});
const oracle = titles.map((title, index) => ({ title, bodyText: normalizeNewlines(bodies[index]!) }));

async function workbookBytes(workbook: ExcelJS.Workbook): Promise<Buffer> {
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function main() {
  const { assertFormulaApiReady } = await import('../lib/live-mixcut/formula/runtime-readiness.ts');
  await assertFormulaApiReady();
  const { getDb, closeDb } = await import('../lib/db.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { NextRequest } = await import('next/server.js');
  const previewRoute = await import('../app/api/live-mixcut/batches/[id]/formula/script-intake/preview/route.ts');
  const appendRoute = await import('../app/api/live-mixcut/batches/[id]/formula/script-append/route.ts');
  const reviewRoute = await import('../app/api/live-mixcut/batches/[id]/formula/script-review/route.ts');

  const db = getDb();
  try {
    seedLiveMixcutProjects({ db }, ['p']);
    const batchA = createBatchProduction(db, 'p', '合成40条+手添1条', undefined, { planningMode: 'formula' });
    const batchB = createBatchProduction(db, 'p', '合成移动表头交换列40条', undefined, { planningMode: 'formula' });
    const batchC = createBatchProduction(db, 'p', '合成歧义列', undefined, { planningMode: 'formula' });

    const previewUrl = (batchId: string, query = '') =>
      `/api/live-mixcut/batches/${batchId}/formula/script-intake/preview?projectId=p${query}`;
    const params = (batchId: string) => ({ params: Promise.resolve({ id: batchId }) });
    const postBytes = (url: string, body: Buffer, batchId: string) => previewRoute.POST(
      new NextRequest(`http://localhost${url}`, {
        method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(body),
      }), params(batchId),
    );
    const postJson = (route: { POST: (request: NextRequestType, context: { params: Promise<{ id: string }> }) => Promise<Response> },
      batchId: string, payload: unknown, target = `/api/live-mixcut/batches/${batchId}/formula/script-append?projectId=p`) =>
      route.POST(new NextRequest(`http://localhost${target}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      }), params(batchId));
    const getReview = (batchId: string) => reviewRoute.GET(
      new NextRequest(`http://localhost/api/live-mixcut/batches/${batchId}/formula/script-review?projectId=p`),
      params(batchId),
    );

    // A：仅脚本页明确匹配 B/C，干扰列与说明页不参与；取消/预览零写入。
    const autoBook = new ExcelJS.Workbook();
    const autoSheet = autoBook.addWorksheet('40条抖音脚本');
    autoSheet.addRow(['序号', '视频标题', '脚本文案', '文案反馈', '生成口令']);
    for (let index = 0; index < 40; index += 1) {
      autoSheet.addRow([index + 1, titles[index], bodies[index],
        `反馈独有标记${index + 1}`, `比标题和正文都长的生成口令干扰列${'干扰长列'.repeat(40)}${index + 1}`]);
    }
    const notesSheet = autoBook.addWorksheet('说明页');
    notesSheet.addRows([['此页不参与脚本校验'], ['A', 'B', 'C']]);
    const autoBytes = await workbookBytes(autoBook);

    const automatic = await postBytes(previewUrl(batchA), autoBytes, batchA);
    assert.equal(automatic.status, 200);
    assert.equal(automatic.headers.get('cache-control'), 'no-store');
    const automaticBody = await automatic.json() as {
      status: string; selection: { sheetName: string; headerRow: number; titleColumn: number; bodyColumn: number };
      counts: { importableRows: number }; samples: Array<{ row: number; title: string; bodyText: string }>;
      importableRows: Array<{ row: number; title: string; bodyText: string }>;
    };
    assert.equal(automaticBody.status, 'ready');
    assert.deepEqual([automaticBody.selection.sheetName, automaticBody.selection.headerRow,
      automaticBody.selection.titleColumn, automaticBody.selection.bodyColumn], ['40条抖音脚本', 1, 2, 3]);
    assert.equal(automaticBody.counts.importableRows, 40);
    assert.equal(automaticBody.samples.length, 3);
    assert.equal(automaticBody.importableRows.length, 40);
    assert.deepEqual(automaticBody.importableRows.map(({ title, bodyText }) => ({ title, bodyText })), oracle,
      '预览逐行等于独立手写 oracle');
    assert.equal(automaticBody.importableRows.some(item => JSON.stringify(item).includes('干扰长列')), false,
      '干扰列不得进入成稿字段');
    assert.equal(automaticBody.importableRows.some(item => JSON.stringify(item).includes('反馈独有标记')), false);
    const beforeAppend = readFormulaInputs(db, 'p', batchA);
    assert.equal(beforeAppend.revision, 0);
    assert.equal(beforeAppend.scripts, null);
    assert.equal(beforeAppend.drafts.length, 0, '取消/仅预览不留可恢复草稿');

    // 用公共 append API 保存 40 条，关闭连接后重开逐行比对。
    const append40 = await postJson(appendRoute, batchA, {
      requestId: 'synthetic-40', expectedRevision: 0,
      scripts: automaticBody.importableRows.map(item => ({ title: item.title, bodyText: item.bodyText })),
    });
    assert.equal(append40.status, 200);
    const append40Body = await append40.json() as { appendedCount: number };
    assert.equal(append40Body.appendedCount, 40);

    closeDb();
    const reopenedDb = getDb();
    assert.equal(readFormulaInputs(reopenedDb, 'p', batchA).scripts?.rows.length, 40);
    const review40 = await getReview(batchA);
    assert.equal(review40.status, 200);
    const review40Body = await review40.json() as {
      scripts: Array<{ scriptNumber: string; title?: string; bodyText: string; origin: string;
        requiresLineMatching: boolean; codes: string[]; scriptId: string }>;
    };
    assert.equal(review40Body.scripts.length, 40);
    assert.deepEqual(review40Body.scripts.map(row => ({ title: row.title, bodyText: row.bodyText })), oracle,
      '保存重开后 40 对标题/正文顺序逐行 0 差异');
    assert.equal(review40Body.scripts[0]!.bodyText.startsWith(oracle[0]!.title), true);
    assert.equal(review40Body.scripts[0]!.bodyText.split(oracle[0]!.title).length - 1, 1,
      '标题前缀出现次数保持 1 次');
    assert.equal(review40Body.scripts[16]!.bodyText.startsWith(oracle[16]!.title), false,
      '第 18 行正文没有标题前缀');
    assert.equal(new Set(review40Body.scripts.map(row => row.scriptId)).size, 40);
    assert.equal(review40Body.scripts.every(row => row.origin === 'manuscript'
      && row.requiresLineMatching && row.codes.length === 0), true);

    // 保存失败重试：过期版本/缺标题均零写入；同一 requestId 重试仅新增 1 条。
    const stale = await postJson(appendRoute, batchA, {
      requestId: 'manual-41-stale', expectedRevision: 0,
      scripts: [{ title: '不应写入', bodyText: '过期版本正文' }],
    });
    assert.equal(stale.status, 409);
    const invalid = await postJson(appendRoute, batchA, {
      requestId: 'manual-41-invalid', expectedRevision: 1,
      scripts: [{ title: '   ', bodyText: '缺标题正文' }],
    });
    assert.equal(invalid.status, 400);
    assert.equal(readFormulaInputs(reopenedDb, 'p', batchA).scripts?.rows.length, 40);
    const manualPayload = {
      requestId: 'manual-41', expectedRevision: 1,
      scripts: [{ title: '合成手添第41条', bodyText: '手添第一段\n\n手添第二段' }],
    };
    const manual = await postJson(appendRoute, batchA, manualPayload);
    assert.equal(manual.status, 200);
    const manualReceipt = await manual.json();
    const manualRetry = await postJson(appendRoute, batchA, manualPayload);
    assert.equal(manualRetry.status, 200);
    assert.deepEqual(await manualRetry.json(), manualReceipt);
    assert.equal(readFormulaInputs(reopenedDb, 'p', batchA).scripts?.rows.length, 41);

    // B：表头移到第 3 行、交换列、使用别名，仍逐行得到相同 40 对。
    const variantBook = new ExcelJS.Workbook();
    const variantSheet = variantBook.addWorksheet('移动表头并交换列');
    variantSheet.addRow(['本页为脚本导入说明']);
    variantSheet.addRow([]);
    variantSheet.addRow(['序号', '生成口令', '正文', '文案反馈', '发布标题']);
    for (let index = 0; index < 40; index += 1) {
      variantSheet.addRow([index + 1, `更长的生成口令干扰列${'干扰长列'.repeat(30)}`, bodies[index],
        `干扰反馈${index + 1}`, titles[index]]);
    }
    const variantPreviewRes = await postBytes(previewUrl(batchB), await workbookBytes(variantBook), batchB);
    assert.equal(variantPreviewRes.status, 200);
    const variantPreview = await variantPreviewRes.json() as typeof automaticBody;
    assert.equal(variantPreview.status, 'ready');
    assert.deepEqual([variantPreview.selection.sheetName, variantPreview.selection.headerRow,
      variantPreview.selection.titleColumn, variantPreview.selection.bodyColumn],
    ['移动表头并交换列', 3, 5, 3]);
    assert.deepEqual(variantPreview.importableRows.map(({ title, bodyText }) => ({ title, bodyText })), oracle,
      '表头行移动、别名和交换列后仍 40/40 一致');
    const appendVariant = await postJson(appendRoute, batchB, {
      requestId: 'synthetic-variant-40', expectedRevision: 0,
      scripts: variantPreview.importableRows.map(item => ({ title: item.title, bodyText: item.bodyText })),
    });
    assert.equal(appendVariant.status, 200);
    const variantReview = await (await getReview(batchB)).json() as typeof review40Body;
    assert.deepEqual(variantReview.scripts.map(row => ({ title: row.title, bodyText: row.bodyText })), oracle,
      '变体重开后仍 40/40 一致');

    // C：同页两个正文候选不自动拼接，确认选列前零写入，手选后只取指定列。
    const ambiguousBook = new ExcelJS.Workbook();
    const ambiguousSheet = ambiguousBook.addWorksheet('双正文候选');
    ambiguousSheet.addRows([
      ['标题', '文案', '口播文案', '备注'],
      ['歧义标题一', '文案列正文一\n第二段', '口播文案列正文一', '无关备注'],
      ['歧义标题二', '文案列正文二', '口播文案列正文二', '无关备注'],
    ]);
    const ambiguousBytes = await workbookBytes(ambiguousBook);
    const ambiguousRes = await postBytes(previewUrl(batchC), ambiguousBytes, batchC);
    assert.equal(ambiguousRes.status, 200);
    const ambiguous = await ambiguousRes.json() as {
      status: string; reason: string; counts: { importableRows: number }; candidates: unknown[];
    };
    assert.equal(ambiguous.status, 'selection_required');
    assert.equal(ambiguous.reason, 'ambiguous');
    assert.equal(ambiguous.counts.importableRows, 0);
    assert.equal(ambiguous.candidates.length, 2);
    assert.equal(readFormulaInputs(reopenedDb, 'p', batchC).drafts.length, 0);
    const manualSelectionRes = await postBytes(
      previewUrl(batchC, `&sheetId=${ambiguousSheet.id}&headerRow=1&titleColumn=1&bodyColumn=2`),
      ambiguousBytes, batchC,
    );
    assert.equal(manualSelectionRes.status, 200);
    const manualSelection = await manualSelectionRes.json() as {
      status: string; selection: { source: string }; samples: Array<{ title: string; bodyText: string }>;
    };
    assert.equal(manualSelection.status, 'ready');
    assert.equal(manualSelection.selection.source, 'manual');
    assert.deepEqual(manualSelection.samples.map(item => [item.title, item.bodyText]),
      [['歧义标题一', '文案列正文一\n第二段'], ['歧义标题二', '文案列正文二']]);

    const finalReview = await (await getReview(batchA)).json() as typeof review40Body;
    assert.equal(finalReview.scripts.length, 41);
    assert.deepEqual(finalReview.scripts.slice(0, 40).map(row => ({ title: row.title, bodyText: row.bodyText })), oracle);
    assert.equal(finalReview.scripts[40]!.title, '合成手添第41条');
    assert.equal(finalReview.scripts[40]!.bodyText, '手添第一段\n\n手添第二段');

    console.log('script intake acceptance (synthetic): 40/40 auto + moved/swapped variant + ambiguous manual + API idempotent retry passed');
  } finally {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

await main();
