import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { confirmViralScripts } from '@/lib/live-mixcut/viral/confirm';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { viralBatchId, viralProjectId } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const result = await confirmViralScripts(getDb(), projectId, batchId, request.nextUrl.searchParams.get('runId') ?? undefined);
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_confirm_failed', '确认 AI 脚本失败，请重试');
  }
}
