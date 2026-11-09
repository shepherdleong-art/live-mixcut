import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  cancelSellingPointExtraction,
  organizeSellingPointExtraction,
  readSellingPointProgress,
  readSellingPointsView,
  updateSellingPointChecks,
} from '@/lib/live-mixcut/viral/selling-points';
import { listSellingPointModels, resolveSellingPointModel } from '@/lib/live-mixcut/viral/extract-model';
import { compareAfterSellingPointExtraction } from '@/lib/live-mixcut/viral/comparisons';
import { resolveTextJsonModel, type TextJsonModel } from '@/lib/media-core/adapters/text-json';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function projectIdOf(request: NextRequest): string {
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
  return projectId;
}

async function readBody(request: NextRequest) {
  const reader = request.body?.getReader();
  if (!reader) throw new BatchDomainError('invalid_input', '请求内容为空');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 64 * 1024) { await reader.cancel(); throw new BatchDomainError('invalid_input', '卖点操作请求超过 64 KiB'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || !Number.isSafeInteger(body.expectedRevision)) throw new Error();
    return body as Record<string, unknown>;
  } catch { throw new BatchDomainError('invalid_input', '缺少有效的卖点库版本'); }
}

export async function GET(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    await assertBatchApiReady();
    const db = getDb();
    // 运行中轮询用轻量进度：不重读卖点和版本列表。
    if (request.nextUrl.searchParams.get('progress') === '1') {
      return NextResponse.json(readSellingPointProgress(db, projectId), { headers: BATCH_NO_STORE_HEADERS });
    }
    const libraryId = request.nextUrl.searchParams.get('libraryId') ?? undefined;
    const view = readSellingPointsView(db, projectId, libraryId);
    const models = await listSellingPointModels().catch(() => []);
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_selling_points_failed', '无法读取卖点库'); }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    await assertBatchApiReady();
    const body = await readBody(request);
    if (typeof body.providerId !== 'string' || !body.providerId) throw new BatchDomainError('invalid_input', '请选择卖点提取模型');
    const model = await resolveSellingPointModel(body.providerId);
    const db = getDb();
    const view = await organizeSellingPointExtraction(db, projectId,
      { expectedRevision: Number(body.expectedRevision), signal: request.signal }, model);
    // 「提取卖点」运行的最后一步：素材分析完了就自动对照一次；没分析完、没选文本模型就跳过，
    // 原因记进运行结果，界面在「提取说明」里能看到。
    const batchId = typeof body.batchId === 'string' ? body.batchId : '';
    const textProviderId = typeof body.textProviderId === 'string' ? body.textProviderId : '';
    let comparison: { state: string; message: string } | null = null;
    if (batchId && view.library) {
      let textModel: TextJsonModel | null = null;
      if (textProviderId) {
        try {
          textModel = await resolveTextJsonModel(textProviderId,
            { projectId, refType: 'viral_selling_point_comparison', refId: view.library.id });
        } catch { textModel = null; }
      }
      const outcome = await compareAfterSellingPointExtraction(db, projectId, batchId,
        { libraryId: view.library.id, model: textModel, signal: request.signal });
      comparison = { state: outcome.state, message: outcome.message };
    }
    return NextResponse.json({ ...view, ...(comparison ? { comparison } : {}) }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_selling_points_extract_failed', '提取卖点失败，请重试'); }
}

export async function PATCH(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    await assertBatchApiReady();
    const body = await readBody(request);
    const db = getDb();
    if (body.action === 'cancel') {
      if (typeof body.runId !== 'string') throw new BatchDomainError('invalid_input', '缺少提取运行');
      return NextResponse.json(cancelSellingPointExtraction(db, projectId,
        { expectedRevision: Number(body.expectedRevision), runId: body.runId }), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'checks') {
      if (typeof body.libraryId !== 'string' || !Array.isArray(body.checks)) throw new BatchDomainError('invalid_input', '缺少卖点库版本或勾选');
      return NextResponse.json(updateSellingPointChecks(db, projectId, {
        libraryId: body.libraryId, expectedRevision: Number(body.expectedRevision), checks: body.checks,
      }), { headers: BATCH_NO_STORE_HEADERS });
    }
    throw new BatchDomainError('invalid_input', '不支持的卖点操作');
  } catch (error) { return batchRouteErrorResponse(error, 'viral_selling_points_action_failed', '卖点操作失败'); }
}
