import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { readDetailPageImageFile } from '@/lib/live-mixcut/viral/detail-page';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 原图预览：浏览器按需加载，详情页长图不进 JSON。 */
export async function GET(request: NextRequest, route: { params: Promise<{ imageId: string }> }) {
  try {
    const { imageId } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertBatchApiReady();
    const { bytes, mimeType, image } = readDetailPageImageFile(getDb(), projectId, imageId);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        ...BATCH_NO_STORE_HEADERS,
        'Content-Type': mimeType,
        'Content-Length': String(bytes.length),
        // 内容指纹命名，内容变了指纹也变，可以放心长缓存。
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(image.sourceName)}`,
      },
    });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_detail_page_file_failed', '无法读取详情页图片'); }
}
