import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { dataRoot } from '@/lib/data-root';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { listBatchBgmTracks } from '@/lib/live-mixcut/bgm';
import { scanBgmTracks } from '@/lib/media-core/bgm-catalog';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import {
  cancelBgmSourceSync,
  getBgmSourceSyncStatus,
  readBgmSourceDir,
  saveBgmSourceDir,
  startBgmSourceSync,
} from '@/lib/live-mixcut/bgm-source-sync';
import {
  BATCH_NO_STORE_HEADERS,
  batchRouteErrorResponse,
} from '../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function libraryPayload() {
  const tracks = listBatchBgmTracks(getDb());
  return {
    tracks,
    count: tracks.length,
    sourceDir: readBgmSourceDir(),
    sync: getBgmSourceSyncStatus(),
  };
}

/** 批量 BGM 曲库：与单条模式共用 storage/bgm/ 与 final_edit_bgm_tracks，并返回已配置的曲库源目录及同步进度。 */
export async function GET() {
  try {
    await assertBatchApiReady();
    return NextResponse.json(libraryPayload(), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_bgm_list_failed', '曲库列表读取失败');
  }
}

/** 保存或清空音乐库源目录；设置非空路径时默认立即启动后台递归抓取。 */
export async function PUT(request: NextRequest) {
  try {
    await assertBatchApiReady();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new BatchDomainError('invalid_input', '请求体必须是有效的 JSON');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BatchDomainError('invalid_input', '请求格式不正确');
    }
    const record = body as Record<string, unknown>;
    const rawDir = record.sourceDir;
    if (rawDir !== null && rawDir !== undefined && typeof rawDir !== 'string') {
      throw new BatchDomainError('invalid_input', '音乐库路径必须是字符串或为空');
    }
    const savedDir = saveBgmSourceDir(rawDir ?? null);
    if (savedDir && record.startSync !== false) {
      startBgmSourceSync(savedDir);
    }
    return NextResponse.json(libraryPayload(), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_bgm_source_save_failed', '保存音乐库路径失败');
  }
}

/** 重新扫描 storage/bgm/ 目录，或控制外部音乐库目录的后台抓取。 */
export async function POST(request: NextRequest) {
  const action = request.headers.get('x-creative-studio-action');
  if (action !== 'rescan' && action !== 'sync-source' && action !== 'cancel-sync') {
    return NextResponse.json({ error: 'invalid_rescan_request', message: '曲库扫描请求缺少工作台标记' }, {
      status: 403,
      headers: BATCH_NO_STORE_HEADERS,
    });
  }
  try {
    await assertBatchApiReady();
    if (action === 'cancel-sync') {
      cancelBgmSourceSync();
      return NextResponse.json(libraryPayload(), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (action === 'sync-source') {
      startBgmSourceSync();
      return NextResponse.json(libraryPayload(), { headers: BATCH_NO_STORE_HEADERS });
    }
    const db = getDb();
    await scanBgmTracks(db, path.join(dataRoot(), 'storage'));
    // 若已配置外部音乐库目录，刷新时顺带触发后台增量抓取（目录临时离线不影响已入库曲目刷新）。
    const configuredDir = readBgmSourceDir();
    if (configuredDir) {
      try {
        startBgmSourceSync(configuredDir);
      } catch {
        // 外部目录不可访问时不阻塞内部曲库扫描。
      }
    }
    return NextResponse.json(libraryPayload(), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_bgm_rescan_failed', '曲库重新扫描失败');
  }
}
