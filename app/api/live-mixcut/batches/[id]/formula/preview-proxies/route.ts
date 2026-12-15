import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { assertFormulaBatch } from '@/lib/live-mixcut/formula/collection-store';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { listAssetSources } from '@/lib/live-mixcut/media-catalog';
import {
  assertPreviewProxyBatchEditable,
  getPreviewProxyRow,
  choosePreviewSource,
  isProxyReadable,
  listBatchPreviewAssets,
  readPreviewProxyView,
  readBatchAssetPreviewState,
  setBatchPreviewMode,
  updatePreviewProxyRow,
  upsertPreviewProxyRow,
  type BatchPreviewMode,
} from '@/lib/live-mixcut/preview-proxy/store';
import {
  cancelBatchPreviewProxies,
  resumeBatchPreviewProxies,
  isPreviewProxyGenerating,
  prioritizePreviewProxy,
  pendingPreviewProxyItems,
  readPreviewProxyProgress,
  enqueueBatchPreviewProxies,
  enqueuePreviewProxy,
  kickPreviewProxyQueue,
  prioritizeOutputPreviewProxies,
} from '@/lib/live-mixcut/preview-proxy/queue';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';
import { materialFolderProjectId, readMaterialFolderBody } from '../material-folders/body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 批次预览代理窗口的数据入口。
 *
 * GET 读取逐条状态；PATCH 处理批次开关、单条生成、点开优先和失败重试。
 * 写操作登记队列状态，后台队列处理编码，关闭窗口后继续。
 */

function context(request: NextRequest) {
  const projectId = materialFolderProjectId(request);
  return { projectId, db: getDb() };
}

function batchView(db: ReturnType<typeof getDb>, projectId: string, batchId: string) {
  return readPreviewProxyView(db, projectId, batchId, assetId => readPreviewProxyProgress(db, projectId, assetId));
}

export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const { projectId, db } = context(request);
    await assertFormulaApiReady();
    assertFormulaBatch(db, projectId, id, false);
    resumeBatchPreviewProxies(db, projectId, id);
    const assetId = request.nextUrl.searchParams.get('assetId');
    if (assetId) {
      const state = readBatchAssetPreviewState(db, projectId, id, assetId);
      // 已从队列取出、正在等转码资源的任务，落库状态可能仍为 pending。
      const queued = isPreviewProxyGenerating(db, projectId, assetId)
        || pendingPreviewProxyItems(db).some(item => item.projectId === projectId && item.assetId === assetId);
      return NextResponse.json({ ...state, queued }, { headers: BATCH_NO_STORE_HEADERS });
    }
    return NextResponse.json(batchView(db, projectId, id), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'preview_proxies_read_failed', '无法读取预览代理状态');
  }
}

export async function PATCH(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const { projectId, db } = context(request);
    await assertFormulaApiReady();
    const body = await readMaterialFolderBody(request);
    const action = body.action;

    if (action === 'set-mode') {
      const mode = body.mode;
      if (mode !== 'enabled' && mode !== 'skipped') {
        throw new BatchDomainError('invalid_input', '请选择开启或暂时跳过预览代理');
      }
      assertFormulaBatch(db, projectId, id, false);
      assertPreviewProxyBatchEditable(db, projectId, id);
      setBatchPreviewMode(db, projectId, id, mode as BatchPreviewMode);
      if (mode === 'enabled') {
        enqueueBatchPreviewProxies(db, projectId, id);
        kickPreviewProxyQueue(db);
      } else {
        cancelBatchPreviewProxies(db, projectId, id);
      }
      return NextResponse.json(batchView(db, projectId, id), { headers: BATCH_NO_STORE_HEADERS });
    }

    if (action === 'generate' || action === 'retry') {
      if (typeof body.assetId !== 'string' || !body.assetId) {
        throw new BatchDomainError('invalid_input', '请选择要生成代理的素材');
      }
      assertFormulaBatch(db, projectId, id, false);
      assertPreviewProxyBatchEditable(db, projectId, id);
      const sources = listAssetSources(db, body.assetId);
      if (!listBatchPreviewAssets(db, projectId, id).some(item => item.assetId === body.assetId)) {
        throw new BatchDomainError('not_found', '素材不在当前批次');
      }
      const source = choosePreviewSource(sources);
      if (!source) throw new BatchDomainError('not_found', '这条素材没有可用的正式来源');
      const asset = db.prepare('SELECT contentFingerprint FROM live_mixcut_assets WHERE id = ? AND projectId = ?')
        .get(body.assetId, projectId) as { contentFingerprint: string } | undefined;
      if (!asset) throw new BatchDomainError('not_found', '素材不存在');
      // 已有可用成品（或在另一批次已生成）时直接复用，不重复编码。
      const existing = getPreviewProxyRow(db, projectId, body.assetId);
      if (existing && (isProxyReadable(existing) || existing.status === 'not_needed' || isPreviewProxyGenerating(db, projectId, body.assetId))) {
        return NextResponse.json(batchView(db, projectId, id), { headers: BATCH_NO_STORE_HEADERS });
      }
      const row = upsertPreviewProxyRow(db, {
        projectId,
        assetId: body.assetId,
        contentFingerprint: asset.contentFingerprint,
        source,
        fingerprint: asset.contentFingerprint.replace(/^sha256:/, ''),
        retry: true,
      });
      // 重试只针对这一条：清掉旧的失败原因，重新排到队首。
      updatePreviewProxyRow(db, row.id, { status: 'pending', failureReason: null, priorityAt: new Date().toISOString() });
      enqueuePreviewProxy(db, projectId, body.assetId, { front: true });
      kickPreviewProxyQueue(db);
      return NextResponse.json(batchView(db, projectId, id), { headers: BATCH_NO_STORE_HEADERS });
    }

    if (action === 'prioritize') {
      if (typeof body.assetId !== 'string' || !body.assetId) {
        throw new BatchDomainError('invalid_input', '请选择要优先处理的素材');
      }
      assertFormulaBatch(db, projectId, id, false);
      const row = getPreviewProxyRow(db, projectId, body.assetId);
      // 只对还在排队的素材生效；已就绪、失败或可直接播放的素材不需要重排。
      if (row?.status === 'pending' && listBatchPreviewAssets(db, projectId, id).some(item => item.assetId === body.assetId)
        && prioritizePreviewProxy(db, projectId, body.assetId)) {
        updatePreviewProxyRow(db, row.id, { priorityAt: new Date().toISOString() });
        kickPreviewProxyQueue(db);
      }
      // 素材卡片只需调整队列顺序，代理管理窗口仍需要整批状态。
      if (request.headers.get('Prefer') === 'return=minimal') {
        return new NextResponse(null, { status: 204, headers: BATCH_NO_STORE_HEADERS });
      }
      return NextResponse.json(batchView(db, projectId, id), { headers: BATCH_NO_STORE_HEADERS });
    }

    if (action === 'prioritize-output') {
      if (typeof body.planId !== 'string' || !body.planId) {
        throw new BatchDomainError('invalid_input', '请选择要播放的成片');
      }
      assertFormulaBatch(db, projectId, id, false);
      return NextResponse.json(prioritizeOutputPreviewProxies(db, projectId, id, body.planId),
        { headers: BATCH_NO_STORE_HEADERS });
    }

    throw new BatchDomainError('invalid_input', '不支持的预览代理操作');
  } catch (error) {
    return batchRouteErrorResponse(error, 'preview_proxies_update_failed', '预览代理设置未保存');
  }
}
