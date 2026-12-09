import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { NextRequest, NextResponse } from 'next/server';
import { dataRoot } from '@/lib/data-root';
import { getDb } from '@/lib/db';
import { DESKTOP_NO_STORE_HEADERS, isDesktopRequestAuthorized } from '@/lib/desktop-request-auth';
import { BodyTooLargeError, readBoundedDesktopJson } from '@/lib/desktop-request-body';
import { isSameOriginRequest } from '@/lib/same-origin-request';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { importFormulaShotGapMedia, publicFormulaShotGapImportError } from '@/lib/live-mixcut/formula/shot-gap-import';
import { FORMULA_VIDEO_UPLOAD_LIMITS, isPreviewProxyUpload } from '@/lib/live-mixcut/formula/video-upload';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { SUPPORTED_VIDEO_MIME_BY_EXTENSION } from '@/lib/video-file-format';
import { BATCH_NO_STORE_HEADERS, batchProjectIdFromRequest, batchRouteErrorResponse } from '../../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_FILE_COUNT = FORMULA_VIDEO_UPLOAD_LIMITS.fileCount;
const MAX_FILE_BYTES = FORMULA_VIDEO_UPLOAD_LIMITS.fileBytes;
const MAX_REQUEST_BYTES = FORMULA_VIDEO_UPLOAD_LIMITS.requestBytes;
/** 桌面原路径登记只含单条路径，64 KiB 足够且能挡住误放大的请求体。 */
const MAX_LINKED_BODY_BYTES = 64 * 1024;

interface ShotGapImportReceipt {
  index: number;
  name: string;
  status: 'imported' | 'failed';
  message?: string;
  assetId?: string;
  sourceKind?: 'managed' | 'linked';
  durationUs?: number;
  previewProxy?: 'queued' | 'skipped';
}

function safeDisplayName(name: string): string {
  const normalized = name.replaceAll('\\', '/');
  const base = path.posix.basename(normalized).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return base || `视频素材-${randomUUID()}.mp4`;
}

async function stageUploadedFile(file: File, targetPath: string, signal: AbortSignal): Promise<void> {
  let writtenBytes = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      writtenBytes += chunk.length;
      if (writtenBytes > MAX_FILE_BYTES || writtenBytes > file.size) {
        callback(new Error('上传文件超过大小限制'));
        return;
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.from(file.stream() as unknown as AsyncIterable<Uint8Array>),
      limiter,
      createWriteStream(targetPath, { flags: 'wx' }),
      { signal },
    );
    if (writtenBytes !== file.size) throw new Error('上传文件大小校验失败');
  } catch (error) {
    await rm(targetPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * 成片级导入（工单 09）：从「检查成片」的缺口面板导入新原片。
 *
 * 冻结批次同样允许：只登记项目素材/原片来源，不建批次绑定、不推进集合版本、
 * 不改写生成请求；成功后按显式 assetId 排预览代理。失败逐条给出可照做的原因，
 * 不写半成品，草稿、缺口位置与此前的人工选择都保持原样。
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string; planId: string }> },
): Promise<NextResponse> {
  const { id, planId } = await context.params;
  const projectId = batchProjectIdFromRequest(request);
  if (!projectId) {
    return NextResponse.json({ error: 'missing_project_id', message: '缺少 projectId 参数' },
      { status: 400, headers: BATCH_NO_STORE_HEADERS });
  }
  try {
    await assertBatchApiReady();
    await assertFormulaApiReady();
    if (!getDb().prepare('SELECT 1 FROM live_mixcut_projects WHERE id=? AND deletedAt IS NULL').get(projectId)) {
      throw new BatchDomainError('not_found', '任务不存在');
    }
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_shot_gap_import_unavailable', '当前无法导入视频');
  }

  // 桌面原路径登记：只接受原生选择器给出的绝对路径，不复制、不改名。
  if ((request.headers.get('content-type') ?? '').includes('application/json')) {
    if (!isDesktopRequestAuthorized(request) || !isSameOriginRequest(request)) {
      return NextResponse.json({ error: 'desktop_import_denied', message: '只有桌面主进程可以登记本机原片' },
        { status: 403, headers: DESKTOP_NO_STORE_HEADERS });
    }
    let sourcePath: string;
    try {
      const body = await readBoundedDesktopJson(request, MAX_LINKED_BODY_BYTES) as { sourcePath?: unknown };
      if (typeof body.sourcePath !== 'string' || !body.sourcePath.trim()) throw new BatchDomainError('invalid_input', '缺少原片绝对路径');
      sourcePath = body.sourcePath;
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return NextResponse.json({ error: 'request_too_large', message: '登记请求不能超过 64 KiB' },
          { status: 413, headers: BATCH_NO_STORE_HEADERS });
      }
      return batchRouteErrorResponse(error, 'desktop_import_invalid', '原片登记请求格式不正确');
    }
    try {
      const receipt = await importFormulaShotGapMedia(getDb(), projectId, id, planId,
        { sourcePath, kind: 'linked', displayName: safeDisplayName(sourcePath) }, request.signal);
      return NextResponse.json({ assetIds: [receipt.assetId], receipts: [{ index: 0, name: receipt.displayName, status: 'imported',
        assetId: receipt.assetId, sourceKind: receipt.sourceKind, durationUs: receipt.durationUs, previewProxy: receipt.previewProxy }], errors: [] },
      { headers: BATCH_NO_STORE_HEADERS });
    } catch (error) {
      const reason = publicFormulaShotGapImportError(error);
      return NextResponse.json({ assetIds: [], receipts: [{ index: 0, name: path.basename(sourcePath), status: 'failed',
        message: reason.message }], errors: [{ index: 0, message: reason.message }] }, { headers: BATCH_NO_STORE_HEADERS });
    }
  }

  let formData: FormData;
  let transportLimitExceeded = false;
  try {
    const transportLimit = MAX_REQUEST_BYTES + 1024 * 1024;
    if (Number(request.headers.get('content-length')) > transportLimit) {
      transportLimitExceeded = true;
      throw new Error('upload_limit');
    }
    if (!request.body) throw new Error('empty_body');
    let bytes = 0;
    const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > transportLimit) {
        transportLimitExceeded = true;
        throw new Error('upload_limit');
      }
      controller.enqueue(chunk);
    } }));
    formData = await new Response(body, { headers: { 'content-type': request.headers.get('content-type') ?? '' } }).formData();
  } catch {
    if (transportLimitExceeded) {
      return NextResponse.json({ error: 'upload_too_large', message: '单次导入总大小不能超过 512 MiB，请分批上传' },
        { status: 413, headers: BATCH_NO_STORE_HEADERS });
    }
    return NextResponse.json({ error: 'invalid_form_data', message: '请求必须使用 multipart/form-data' },
      { status: 400, headers: BATCH_NO_STORE_HEADERS });
  }
  // 工作台生成的预览代理与未完成文件不是正式素材：服务端也跳过。
  const files = formData.getAll('files').filter((value): value is File => value instanceof File)
    .filter(file => !isPreviewProxyUpload(file));
  if (files.length === 0) {
    return NextResponse.json({ error: 'files_required', message: '请选择至少一个视频文件' },
      { status: 400, headers: BATCH_NO_STORE_HEADERS });
  }
  if (files.length > MAX_FILE_COUNT) {
    return NextResponse.json({ error: 'too_many_files', message: `单次最多导入 ${MAX_FILE_COUNT} 个视频文件` },
      { status: 400, headers: BATCH_NO_STORE_HEADERS });
  }
  if (files.some(file => file.size > MAX_FILE_BYTES)) {
    return NextResponse.json({ error: 'file_too_large', message: '单个视频不能超过 256 MB' },
      { status: 413, headers: BATCH_NO_STORE_HEADERS });
  }

  const assetIds: string[] = [];
  const receipts: ShotGapImportReceipt[] = [];
  const errors: Array<{ index: number; filename: string; message: string }> = [];
  let temporaryDirectory: string | null = null;
  try {
    await mkdir(dataRoot(), { recursive: true });
    temporaryDirectory = await mkdtemp(path.join(dataRoot(), '.live-mixcut-shot-gap-import-'));
    for (const [index, file] of files.entries()) {
      const filename = safeDisplayName(file.name);
      const extension = path.extname(filename).toLowerCase();
      if (!SUPPORTED_VIDEO_MIME_BY_EXTENSION[extension]) {
        errors.push({ index, filename, message: '仅支持 MP4、MOV、AVI、WebM 视频文件' });
        receipts.push({ index, name: filename, status: 'failed', message: '仅支持 MP4、MOV、AVI、WebM 视频文件' });
        continue;
      }
      const temporaryPath = path.join(temporaryDirectory, `upload-${index}${extension}`);
      const rawRole = formData.get('role');
      const role = rawRole === 'opening' || rawRole === 'body' ? rawRole : undefined;
      try {
        await stageUploadedFile(file, temporaryPath, request.signal);
        const receipt = await importFormulaShotGapMedia(getDb(), projectId, id, planId,
          { sourcePath: temporaryPath, kind: 'managed', displayName: filename, ...(role ? { role } : {}) }, request.signal);
        if (!assetIds.includes(receipt.assetId)) assetIds.push(receipt.assetId);
        receipts.push({ index, name: filename, status: 'imported', assetId: receipt.assetId, sourceKind: receipt.sourceKind,
          durationUs: receipt.durationUs, previewProxy: receipt.previewProxy });
      } catch (error) {
        const reason = publicFormulaShotGapImportError(error);
        errors.push({ index, filename, message: reason.message });
        receipts.push({ index, name: filename, status: 'failed', message: reason.message });
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
      }
      if (request.signal.aborted) break;
    }
    return NextResponse.json({ assetIds, receipts, errors }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_shot_gap_import_failed', '导入原片失败');
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}
