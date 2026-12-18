import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  DETAIL_PAGE_LIMITS,
  detailPageSourceFingerprint,
  importDetailPageImage,
  listDetailPageImages,
  removeDetailPageImage,
  reorderDetailPageImages,
} from '@/lib/live-mixcut/viral/detail-page';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';
import { viralProjectId } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function viewOf(db: ReturnType<typeof getDb>, projectId: string) {
  const images = listDetailPageImages(db, projectId).map(image => ({
    ...image,
    // 原图可能很长，列表只给文件地址，由浏览器按需加载。
    url: `/api/live-mixcut/viral/detail-pages/${encodeURIComponent(image.id)}/file?projectId=${encodeURIComponent(projectId)}`,
  }));
  return { images, sourceFingerprint: detailPageSourceFingerprint(db, projectId) };
}

export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    await assertBatchApiReady();
    return NextResponse.json(viewOf(getDb(), projectId), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_detail_pages_failed', '无法读取详情页'); }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    await assertBatchApiReady();
    const declared = Number(request.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > DETAIL_PAGE_LIMITS.requestBytes + 1024 * 1024) {
      throw new BatchDomainError('invalid_input', '单次导入总大小不能超过 128 MiB，请分批上传');
    }
    const form = await request.formData().catch(() => {
      throw new BatchDomainError('invalid_input', '无法读取上传的图片，请重新选择文件或分批导入');
    });
    const files = form.getAll('files').filter((value): value is File => value instanceof File);
    if (!files.length) throw new BatchDomainError('invalid_input', '请选择详情页图片');
    if (files.length > DETAIL_PAGE_LIMITS.fileCount) throw new BatchDomainError('invalid_input', `单次最多导入 ${DETAIL_PAGE_LIMITS.fileCount} 张图片`);
    if (files.reduce((total, file) => total + file.size, 0) > DETAIL_PAGE_LIMITS.requestBytes) {
      throw new BatchDomainError('invalid_input', '单次导入总大小不能超过 128 MiB，请分批上传');
    }
    const db = getDb();
    const receipts: Array<{ index: number; imageId?: string; reused?: boolean }> = [];
    const errors: Array<{ index: number; message: string }> = [];
    for (const [index, file] of files.entries()) {
      try {
        if (file.size <= 0) throw new BatchDomainError('invalid_input', '文件为空');
        const result = await importDetailPageImage(db, projectId, { sourceName: file.name, bytes: Buffer.from(await file.arrayBuffer()) });
        receipts.push({ index, imageId: result.image.id, reused: result.reused });
      } catch (error) {
        errors.push({ index, message: error instanceof BatchDomainError ? error.message : '图片导入失败，请重试' });
      }
    }
    return NextResponse.json({ receipts, errors, ...viewOf(db, projectId) }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_detail_pages_upload_failed', '详情页导入失败'); }
}

/** 调整详情页读取顺序（工单 06）。只改排序，不读图、不触发提取。 */
export async function PATCH(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    await assertBatchApiReady();
    const body = await request.json().catch(() => null) as { action?: unknown; imageIds?: unknown } | null;
    if (!body || body.action !== 'reorder' || !Array.isArray(body.imageIds)
      || body.imageIds.some(imageId => typeof imageId !== 'string')) {
      throw new BatchDomainError('invalid_input', '详情页排序参数格式无效');
    }
    const db = getDb();
    reorderDetailPageImages(db, projectId, body.imageIds as string[]);
    return NextResponse.json(viewOf(db, projectId), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_detail_pages_reorder_failed', '详情页排序失败'); }
}

export async function DELETE(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const imageId = request.nextUrl.searchParams.get('imageId');
    if (!imageId) throw new BatchDomainError('invalid_input', '缺少要删除的图片');
    await assertBatchApiReady();
    const db = getDb();
    if (!removeDetailPageImage(db, projectId, imageId)) throw new BatchDomainError('not_found', '详情页不存在');
    return NextResponse.json(viewOf(db, projectId), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_detail_pages_delete_failed', '删除详情页失败'); }
}
