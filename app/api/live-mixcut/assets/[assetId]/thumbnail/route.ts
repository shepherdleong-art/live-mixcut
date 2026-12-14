import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  materializeProjectAssetThumbnail,
  projectAssetMimeType,
} from '@/lib/live-mixcut/project-asset-media';
import { projectAssetMediaResponse, PROJECT_ASSET_THUMBNAIL_HEADERS } from '@/lib/live-mixcut/project-asset-media-response';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ assetId: string }> },
) {
  const { assetId } = await context.params;
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) {
    return NextResponse.json({ error: 'missing_project_id', message: '缺少 projectId 参数' }, {
      status: 400,
      headers: BATCH_NO_STORE_HEADERS,
    });
  }
  try {
    await assertBatchApiReady();
    const requestedFit = request.nextUrl.searchParams.get('fit');
    if (requestedFit !== null && requestedFit !== 'source' && requestedFit !== 'task') {
      return NextResponse.json({ error: 'invalid_fit', message: '缩略图形制无效' }, {
        status: 400,
        headers: BATCH_NO_STORE_HEADERS,
      });
    }
    const media = await materializeProjectAssetThumbnail(
      getDb(),
      projectId,
      assetId,
      requestedFit ?? 'cover',
    );
    return projectAssetMediaResponse(request, media.absolutePath, projectAssetMimeType(media.absolutePath), PROJECT_ASSET_THUMBNAIL_HEADERS);
  } catch (error) {
    return batchRouteErrorResponse(error, 'asset_thumbnail_failed', '素材缩略图生成失败');
  }
}
