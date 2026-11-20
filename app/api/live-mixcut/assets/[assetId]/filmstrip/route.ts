import fs from 'node:fs';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { filmstripAbsolutePath, readAssetFilmstrip } from '@/lib/live-mixcut/preview-proxy/store';
import { prepareAssetFilmstrip } from '@/lib/live-mixcut/preview-proxy/generate';
import { projectAssetMediaResponse, PROJECT_ASSET_THUMBNAIL_HEADERS } from '@/lib/live-mixcut/project-asset-media-response';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const preparing = new WeakMap<ReturnType<typeof getDb>, Map<string, ReturnType<typeof prepareAssetFilmstrip>>>();

/**
 * 时间轴预生成缩略图：`?index=0..7`。
 *
 * 首次缺少缩略图时，同一素材的并发请求共享一次整组准备。之后按格读取缓存。
 */
export async function GET(request: NextRequest, context: { params: Promise<{ assetId: string }> }) {
  const { assetId } = await context.params;
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) {
    return NextResponse.json({ error: 'missing_project_id', message: '缺少 projectId 参数' }, {
      status: 400, headers: BATCH_NO_STORE_HEADERS,
    });
  }
  const index = Number(request.nextUrl.searchParams.get('index'));
  if (!Number.isSafeInteger(index) || index < 0 || index > 15) {
    return NextResponse.json({ error: 'invalid_index', message: '缩略图序号无效' }, {
      status: 400, headers: BATCH_NO_STORE_HEADERS,
    });
  }
  try {
    await assertBatchApiReady();
    const db = getDb();
    let { entries } = readAssetFilmstrip(db, projectId, assetId);
    if (entries.length === 0) {
      // 跳过批量代理或素材可直放时，第一次打开片段编辑器按需准备一次缩略图；
      // 之后拖动只读缓存，不再逐点取帧。
      const jobs = preparing.get(db) ?? new Map<string, ReturnType<typeof prepareAssetFilmstrip>>();
      preparing.set(db, jobs);
      const key = JSON.stringify([projectId, assetId]);
      let job = jobs.get(key);
      if (!job) {
        job = prepareAssetFilmstrip(db, projectId, assetId).finally(() => jobs.delete(key));
        jobs.set(key, job);
      }
      await job;
      entries = readAssetFilmstrip(db, projectId, assetId).entries;
    }
    const entry = entries[index];
    if (!entry) {
      return NextResponse.json({ error: 'filmstrip_not_ready', message: '时间轴缩略图还在准备' }, {
        status: 404, headers: BATCH_NO_STORE_HEADERS,
      });
    }
    const absolutePath = filmstripAbsolutePath(entry.relativePath);
    if (!fs.existsSync(absolutePath)) {
      return NextResponse.json({ error: 'filmstrip_not_ready', message: '时间轴缩略图还在准备' }, {
        status: 404, headers: BATCH_NO_STORE_HEADERS,
      });
    }
    return projectAssetMediaResponse(request, absolutePath, 'image/jpeg', {
      ...PROJECT_ASSET_THUMBNAIL_HEADERS,
      'X-Frame-Time-Us': String(entry.us),
    });
  } catch (error) {
    return batchRouteErrorResponse(error, 'asset_filmstrip_failed', '时间轴缩略图读取失败');
  }
}
