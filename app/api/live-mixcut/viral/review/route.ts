import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { readViralReviewView } from '@/lib/live-mixcut/viral/review';
import { scheduleViralReview } from '@/lib/live-mixcut/viral/schedule';
import { resolveReviewModel } from './model';
import { listTextJsonModels } from '@/lib/media-core/adapters/text-json';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const db = getDb();
    const view = readViralReviewView(db, projectId, batchId);
    const models = await listTextJsonModels().catch(() => []);
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_read_failed', '无法读取审脚本表');
  }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 16 * 1024);
    const model = await resolveReviewModel(body.providerId, projectId, batchId);
    const view = await scheduleViralReview(getDb(), projectId, batchId, { model, signal: request.signal,
      expectedRunId: typeof body.runId === 'string' ? body.runId : undefined });
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_schedule_failed', '配镜失败，请重试');
  }
}
