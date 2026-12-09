import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  cancelSellingPointExtraction,
  organizeSellingPointExtraction,
  readSellingPointProgress,
  readSellingPointsView,
  updateSellingPointChecks,
  type ViralSellingPointModelIdentity,
} from '@/lib/live-mixcut/viral/selling-points';
import { listSellingPointModels, resolveSellingPointModel } from '@/lib/live-mixcut/viral/extract-model';
import { compareAfterSellingPointExtraction } from '@/lib/live-mixcut/viral/comparisons';
import { resolveTextJsonModel, type TextJsonModel } from '@/lib/media-core/adapters/text-json';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { isProviderDiagnosticError } from '@/lib/script-providers/error-diagnostics';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';
import { readViralBody, viralProjectId } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function resolveResumeModelIdentity(providerId: unknown): Promise<ViralSellingPointModelIdentity | null> {
  if (typeof providerId !== 'string' || !providerId) return null;
  try {
    const model = await resolveSellingPointModel(providerId);
    return {
      id: model.id,
      name: model.name,
      model: model.model,
      ...(model.executionScope ? { executionScope: model.executionScope } : {}),
    };
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    await assertBatchApiReady();
    const db = getDb();
    // 运行中轮询用轻量进度：不重读卖点和版本列表。
    if (request.nextUrl.searchParams.get('progress') === '1') {
      return NextResponse.json(readSellingPointProgress(db, projectId), { headers: BATCH_NO_STORE_HEADERS });
    }
    const libraryId = request.nextUrl.searchParams.get('libraryId') ?? undefined;
    const models = await listSellingPointModels().catch(() => []);
    const providerId = request.nextUrl.searchParams.get('providerId') ?? '';
    const resumeModel = await resolveResumeModelIdentity(providerId);
    const view = readSellingPointsView(db, projectId, libraryId, resumeModel);
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_selling_points_failed', '无法读取卖点库'); }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    if (!Number.isSafeInteger(body.expectedRevision)) throw new BatchDomainError('invalid_input', '缺少有效的卖点库版本');
    if (typeof body.providerId !== 'string' || !body.providerId) throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
    let intent: { mode: 'fresh' } | { mode: 'resume'; runId: string } | undefined;
    if (body.intent !== undefined) {
      if (!body.intent || typeof body.intent !== 'object' || Array.isArray(body.intent)) {
        throw new BatchDomainError('invalid_input', '提取意图无效');
      }
      const value = body.intent as Record<string, unknown>;
      if (value.mode === 'fresh') intent = { mode: 'fresh' };
      else if (value.mode === 'resume' && typeof value.runId === 'string' && value.runId) {
        intent = { mode: 'resume', runId: value.runId };
      } else {
        throw new BatchDomainError('invalid_input', '继续提取缺少运行编号');
      }
    }
    const model = await resolveSellingPointModel(body.providerId).catch(error => {
      if (isProviderDiagnosticError(error) && error.category === 'model_not_found') {
        if (intent?.mode === 'resume') throw new BatchDomainError('conflict', '提取模型已不可用，请刷新并重新选择模型提取');
        throw new BatchDomainError('invalid_input', error.message);
      }
      throw error;
    });
    const db = getDb();
    const view = await organizeSellingPointExtraction(db, projectId,
      { expectedRevision: Number(body.expectedRevision), signal: request.signal, ...(intent ? { intent } : {}) }, model);
    // 「提取卖点」运行的最后一步：素材分析完了就自动对照一次；没分析完就跳过，
    // 原因记进运行结果，界面在「提取说明」里能看到。对照默认用同一个「AI 模型」（工单 13）。
    const batchId = typeof body.batchId === 'string' ? body.batchId : '';
    const textProviderId = typeof body.textProviderId === 'string' && body.textProviderId ? body.textProviderId : body.providerId;
    let comparison: { state: string; message: string } | null = null;
    if (batchId && view.run?.state === 'completed' && view.publishedLibraryId
      && view.library?.id === view.publishedLibraryId) {
      let textModel: TextJsonModel | null = null;
      if (textProviderId) {
        try {
          textModel = await resolveTextJsonModel(textProviderId,
            { projectId, refType: 'viral_selling_point_comparison', refId: view.library.id });
        } catch { textModel = null; }
      }
      const outcome = await compareAfterSellingPointExtraction(db, projectId, batchId,
        { libraryId: view.library.id, model: textModel, signal: request.signal });
      comparison = { state: outcome.state, message: outcome.message };
    }
    return NextResponse.json({ ...view, ...(comparison ? { comparison } : {}) }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_selling_points_extract_failed', '提取卖点失败，请重试'); }
}

export async function PATCH(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    if (!Number.isSafeInteger(body.expectedRevision)) throw new BatchDomainError('invalid_input', '缺少有效的卖点库版本');
    const db = getDb();
    const modelIdentity = await resolveResumeModelIdentity(body.providerId);
    if (body.action === 'cancel') {
      if (typeof body.runId !== 'string') throw new BatchDomainError('invalid_input', '缺少提取运行');
      return NextResponse.json(cancelSellingPointExtraction(db, projectId,
        {
          expectedRevision: Number(body.expectedRevision),
          runId: body.runId,
          modelIdentity,
        }), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'checks') {
      if (typeof body.libraryId !== 'string' || !Array.isArray(body.checks)) throw new BatchDomainError('invalid_input', '缺少卖点库版本或勾选');
      return NextResponse.json(updateSellingPointChecks(db, projectId, {
        libraryId: body.libraryId, expectedRevision: Number(body.expectedRevision), checks: body.checks,
        modelIdentity,
      }), { headers: BATCH_NO_STORE_HEADERS });
    }
    throw new BatchDomainError('invalid_input', '不支持的卖点操作');
  } catch (error) { return batchRouteErrorResponse(error, 'viral_selling_points_action_failed', '卖点操作失败'); }
}
