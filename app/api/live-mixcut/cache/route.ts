import { NextResponse } from 'next/server';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { cleanupSegmentCache, clearSegmentCache, getSegmentCacheStats } from '@/lib/live-mixcut/segment-cache';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    await assertBatchApiReady();
    await cleanupSegmentCache();
    return NextResponse.json(getSegmentCacheStats(), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_cache_stats_failed', '无法读取镜头缓存');
  }
}

export async function DELETE() {
  try {
    await assertBatchApiReady();
    await clearSegmentCache();
    return NextResponse.json(getSegmentCacheStats(), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_cache_clear_failed', '无法清空镜头缓存');
  }
}

