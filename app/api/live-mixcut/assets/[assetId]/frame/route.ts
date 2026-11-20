import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { materializeProjectAssetFrame } from '@/lib/live-mixcut/project-asset-media';
import { projectAssetMediaResponse, PROJECT_ASSET_THUMBNAIL_HEADERS } from '@/lib/live-mixcut/project-asset-media-response';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 原片指定时间的帧图（工单 04）。
 *
 * 只接受 projectId、assetId 和 0 以上的 `us`；帧图仅用于时间轴辨认画面，
 * 不冒充正式原片，也不改变素材或片段状态。
 */
export async function GET(request: NextRequest, context: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await context.params;
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) {
    return NextResponse.json({ error: 'missing_project_id', message: '缺少 projectId 参数' }, {
      status: 400, headers: BATCH_NO_STORE_HEADERS,
    });
  }
  const raw = request.nextUrl.searchParams.get('us');
  const us = raw === null ? NaN : Number(raw);
  if (!Number.isFinite(us) || us < 0) {
    return NextResponse.json({ error: 'invalid_time', message: '帧时间无效' }, {
      status: 400, headers: BATCH_NO_STORE_HEADERS,
    });
  }
  try {
    await assertBatchApiReady();
    const frame = await materializeProjectAssetFrame(getDb(), projectId, assetId, us);
    return projectAssetMediaResponse(request, frame.absolutePath, 'image/jpeg', {
      ...PROJECT_ASSET_THUMBNAIL_HEADERS,
      'X-Frame-Time-Us': String(frame.timeUs),
    });
  } catch (error) {
    return batchRouteErrorResponse(error, 'asset_frame_failed', '素材帧图生成失败');
  }
}
