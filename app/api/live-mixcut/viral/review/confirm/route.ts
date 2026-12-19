import { NextRequest, NextResponse } from 'next/server';
import { resolveReviewModel } from '../model';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { confirmViralScripts, prepareViralDraftGeneration } from '@/lib/live-mixcut/viral/confirm';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    if (request.nextUrl.searchParams.get('prepare') === '1') {
      const { runId, scriptIds, providerId, updatedAtById } = await readViralBody(request, 256 * 1024);
      if (typeof runId !== 'string' || !runId || !Array.isArray(scriptIds) || !scriptIds.length ||
          !updatedAtById || typeof updatedAtById !== 'object' || Array.isArray(updatedAtById)
          || scriptIds.some(id => typeof id !== 'string' || !id || typeof (updatedAtById as Record<string, unknown>)[id] !== 'string')) {
        throw new BatchDomainError('invalid_input', '缺少写作批次或已勾选脚本');
      }
      const model = await resolveReviewModel(providerId, projectId, batchId);
      const prepared = await prepareViralDraftGeneration(getDb(), projectId, batchId, {
        runId, scriptIds, updatedAtById: updatedAtById as Record<string, string> | undefined, model, signal: request.signal,
      });
      return NextResponse.json(prepared, { headers: BATCH_NO_STORE_HEADERS });
    }
    const result = await confirmViralScripts(getDb(), projectId, batchId, request.nextUrl.searchParams.get('runId') ?? undefined);
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_confirm_failed', '确认 AI 脚本失败，请重试');
  }
}
