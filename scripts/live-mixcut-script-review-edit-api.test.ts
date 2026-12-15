import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-script-review-edit-api-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;

async function main() {
  const { assertFormulaApiReady } = await import('../lib/live-mixcut/formula/runtime-readiness.ts');
  await assertFormulaApiReady();
  const { getDb, closeDb } = await import('../lib/db.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { readFormulaInputs } = await import('../lib/live-mixcut/formula/import-store.ts');
  const { NextRequest } = await import('next/server.js');
  const appendRoute = await import('../app/api/live-mixcut/batches/[id]/formula/script-append/route.ts');
  const reviewRoute = await import('../app/api/live-mixcut/batches/[id]/formula/script-review/route.ts');
  const rewriteRoute = await import('../app/api/live-mixcut/batches/[id]/formula/script-rewrite/route.ts');
  const db = getDb();
  try {
    seedLiveMixcutProjects({ db }, ['p']);
    const batchId = createBatchProduction(db, 'p', '审稿改稿 API', undefined, { planningMode: 'formula' });
    const query = `projectId=p`;
    const params = { params: Promise.resolve({ id: batchId }) };
    const jsonRequest = (url: string, method: string, body: unknown) => new NextRequest(`http://localhost${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });

    const appended = await appendRoute.POST(jsonRequest(
      `/api/live-mixcut/batches/${batchId}/formula/script-append?${query}`, 'POST', {
        requestId: 'review-api-append-1', expectedRevision: 0,
        scripts: [
          { title: '同名标题', bodyText: '第一篇正文。\n第二段。' },
          { title: '同名标题', bodyText: '另一篇正文。' },
        ],
      },
    ), params);
    assert.equal(appended.status, 200);
    assert.equal(appended.headers.get('cache-control'), 'no-store');

    const firstReview = await reviewRoute.GET(new NextRequest(
      `http://localhost/api/live-mixcut/batches/${batchId}/formula/script-review?${query}`,
    ), params);
    const firstBody = await firstReview.json() as {
      inputRevision: number; scriptsSessionId: string;
      scripts: Array<{ key: string; scriptId: string; scriptNumber: string; title: string | null; displayTitle: string;
        bodyText: string; codes: string[]; fixedCopiesOne: boolean }>;
    };
    assert.equal(firstReview.status, 200);
    assert.deepEqual(firstBody.scripts.map(script => script.title), ['同名标题', '同名标题']);
    assert.deepEqual(firstBody.scripts.map(script => script.displayTitle), ['同名标题', '同名标题']);
    assert.ok(firstBody.scripts.every(script => script.fixedCopiesOne === false));
    const [first, second] = firstBody.scripts;
    assert.notEqual(first!.scriptId, second!.scriptId);

    const titleResponse = await rewriteRoute.POST(jsonRequest(
      `/api/live-mixcut/batches/${batchId}/formula/script-rewrite?${query}`, 'POST', {
        action: 'title', scriptsSessionId: firstBody.scriptsSessionId, scriptKey: first!.key,
        title: '第一篇独立标题', expectedRevision: firstBody.inputRevision, expectedDraftRevision: 0,
      },
    ), params);
    assert.equal(titleResponse.status, 200);
    assert.equal(titleResponse.headers.get('cache-control'), 'no-store');
    const titleResult = await titleResponse.json() as { changed: boolean; title: string; displayTitle: string };
    assert.equal(titleResult.changed, true);
    assert.equal(titleResult.title, '第一篇独立标题');

    const afterTitle = await (await reviewRoute.GET(new NextRequest(
      `http://localhost/api/live-mixcut/batches/${batchId}/formula/script-review?${query}`,
    ), params)).json() as typeof firstBody & { draft: { sessionId: string; draftRevision: number } | null };
    assert.equal(afterTitle.scripts[0]!.scriptId, first!.scriptId);
    assert.equal(afterTitle.scripts[0]!.title, '第一篇独立标题');
    assert.equal(afterTitle.scripts[0]!.bodyText, '第一篇正文。\n第二段。');
    assert.equal(afterTitle.scripts[1]!.title, '同名标题');
    assert.equal(afterTitle.scripts[1]!.bodyText, '另一篇正文。');
    assert.ok(afterTitle.draft);

    const rewriteResponse = await rewriteRoute.POST(jsonRequest(
      `/api/live-mixcut/batches/${batchId}/formula/script-rewrite?${query}`, 'POST', {
        scriptsSessionId: afterTitle.draft.sessionId, scriptKey: first!.key,
        text: '改后第一段。\r\n\r\n改后第二段。',
        expectedRevision: afterTitle.inputRevision, expectedDraftRevision: afterTitle.draft.draftRevision,
      },
    ), params);
    assert.equal(rewriteResponse.status, 200);
    const rewriteBody = await rewriteResponse.json() as {
      session: { id: string; draftRevision: number };
      pendingLines: unknown[];
      map: { lines: Array<{ text: string; codes: string[]; pendingShot?: boolean }> };
    };
    assert.deepEqual(rewriteBody.pendingLines, []);
    assert.ok(rewriteBody.map.lines.every(line => line.codes.length === 0 && !line.pendingShot));

    const stale = await rewriteRoute.POST(jsonRequest(
      `/api/live-mixcut/batches/${batchId}/formula/script-rewrite?${query}`, 'POST', {
        scriptsSessionId: afterTitle.draft.sessionId, scriptKey: first!.key,
        text: '过期版本不能覆盖。', expectedRevision: afterTitle.inputRevision,
        expectedDraftRevision: afterTitle.draft.draftRevision,
      },
    ), params);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json() as { code: string }).code, 'conflict');

    const confirmResponse = await rewriteRoute.POST(jsonRequest(
      `/api/live-mixcut/batches/${batchId}/formula/script-rewrite?${query}`, 'POST', {
        action: 'confirm', sessionId: rewriteBody.session.id,
        expectedRevision: afterTitle.inputRevision, expectedDraftRevision: rewriteBody.session.draftRevision,
        excludedKeys: [],
      },
    ), params);
    assert.equal(confirmResponse.status, 200);
    const confirmed = await (await reviewRoute.GET(new NextRequest(
      `http://localhost/api/live-mixcut/batches/${batchId}/formula/script-review?${query}`,
    ), params)).json() as typeof firstBody & { draft: null };
    assert.equal(confirmed.draft, null);
    assert.equal(confirmed.scripts[0]!.scriptId, first!.scriptId);
    assert.equal(confirmed.scripts[0]!.scriptNumber, '1');
    assert.equal(confirmed.scripts[0]!.title, '第一篇独立标题');
    assert.equal(confirmed.scripts[0]!.bodyText, '改后第一段。\n\n改后第二段。');
    assert.equal(confirmed.scripts[0]!.bodyText.includes('第一篇独立标题'), false);
    assert.equal(confirmed.scripts[0]!.fixedCopiesOne, false);
    assert.equal((await import('../lib/live-mixcut/formula/import-store.ts')).readFormulaInputs(db, 'p', batchId)
      .scripts?.rows.length, 2);
    assert.equal(readFormulaInputs(db, 'p', batchId).drafts.length, 0);
    console.log('script review edit API: 追加手写稿标题/正文保存、过期修订冲突与确认重开通过');
  } finally {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

await main();
