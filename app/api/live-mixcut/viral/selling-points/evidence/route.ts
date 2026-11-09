import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { readSellingPointEvidenceTiles } from '@/lib/live-mixcut/viral/selling-points';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 证据预览：按卖点记录的 pageIndex + tileRef 从原图重切，不存切片文件。 */
export async function GET(request: NextRequest) {
  try {
    const projectId = request.nextUrl.searchParams.get('projectId');
    const libraryId = request.nextUrl.searchParams.get('libraryId');
    const pointId = request.nextUrl.searchParams.get('pointId');
    if (!projectId || !libraryId || !pointId) throw new BatchDomainError('invalid_input', '缺少项目、版本或卖点');
    await assertBatchApiReady();
    return NextResponse.json(await readSellingPointEvidenceTiles(getDb(), projectId, { libraryId, pointId }),
      { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_selling_point_evidence_failed', '无法读取卖点证据'); }
}
