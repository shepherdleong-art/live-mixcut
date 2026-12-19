import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  cancelViralWriteRun,
  clearViralDrafts,
  continueViralWriteRun,
  deleteViralDraft,
  editViralDraft,
  readViralWriteOverview,
  readViralDraftReview,
  readViralWriteProgress,
  retryViralCopy,
  startViralWriteRun,
  currentViralWriteConcurrency,
} from '@/lib/live-mixcut/viral/copy-run';
import { listTextJsonModels, resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { assertStoredScriptProviderExecutionAvailable } from '@/lib/script-providers/index';
import { ProviderExecutionGateError } from '@/lib/provider-execution-gate';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';
import { isViralPlatform, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import { COPY_PLAN_VERSION } from '@/lib/live-mixcut/viral/writing-version';
import { readViralBody, viralBatchId, viralProjectId } from '../http';
import {
  cancelViralTopicWriteRun, continueViralTopicWriteRun, isViralTopicWriteRun,
  retryFailedViralTopicWrites, retryViralTopicWriteCopy, rewriteViralTopicDraft, undoViralTopicDraftRewrite,
} from '@/lib/live-mixcut/viral/topic-write';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 写脚本的 API：读总览/进度、开始、停止、继续、单条重试。 */

/** 平台和条数逐项校验后再交给运行层；不认识的平台、非整数直接报错。 */
function requirePlatformCounts(body: Record<string, unknown>): Partial<Record<ViralPlatform, number>> {
  const raw = body.platformCounts;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BatchDomainError('invalid_input', '请选择平台和每个平台写几条');
  }
  const counts: Partial<Record<ViralPlatform, number>> = {};
  for (const [platform, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isViralPlatform(platform)) throw new BatchDomainError('invalid_input', `不认识的平台：${platform}`);
    const count = Number(value);
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new BatchDomainError('invalid_input', '每个平台写几条必须是非负整数');
    }
    counts[platform] = count;
  }
  return counts;
}

/** 目标时长逐项校验；没传就交给运行层用平台默认值。 */
function requireDurations(body: Record<string, unknown>): Partial<Record<ViralPlatform, number>> | undefined {
  if (body.durations === undefined || body.durations === null) return undefined;
  const raw = body.durations;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BatchDomainError('invalid_input', '目标时长格式不正确');
  }
  const durations: Partial<Record<ViralPlatform, number>> = {};
  for (const [platform, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isViralPlatform(platform)) throw new BatchDomainError('invalid_input', `不认识的平台：${platform}`);
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      throw new BatchDomainError('invalid_input', '目标时长必须是正数秒');
    }
    durations[platform] = seconds;
  }
  return durations;
}

/** 模型没配好时明确提示，不让用户以为已经开写了。 */
async function resolveModel(providerId: unknown, projectId: string, batchId: string) {
  if (typeof providerId !== 'string' || !providerId) {
    throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
  }
  try {
    // 开始、继续、单条重试都先检查代理。不可用时保留原稿和请求计数。
    await assertStoredScriptProviderExecutionAvailable(providerId, { capability: 'model' });
    return await resolveTextJsonModel(providerId, { projectId, refType: 'viral_write', refId: batchId });
  } catch (error) {
    if (error instanceof ProviderExecutionGateError) throw error;
    throw new BatchDomainError('invalid_input', '所选文本模型未配置或不可用，请到设置里检查');
  }
}

export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const db = getDb();
    if (request.nextUrl.searchParams.get('drafts') === '1') {
      return NextResponse.json(readViralDraftReview(db, projectId, batchId), { headers: BATCH_NO_STORE_HEADERS });
    }
    // 运行中轮询用轻量进度：不重算素材、卖点、模板和预估。
    if (request.nextUrl.searchParams.get('progress') === '1') {
      return NextResponse.json({ run: readViralWriteProgress(db, projectId, batchId) },
        { headers: BATCH_NO_STORE_HEADERS });
    }
    const view = readViralWriteOverview(db, projectId, batchId);
    const models = await listTextJsonModels().catch(() => []);
    const concurrencyByProvider = Object.fromEntries(models.map(model => [
      model.id, currentViralWriteConcurrency(model.id),
    ]));
    return NextResponse.json({ ...view, models, concurrencyByProvider }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_write_read_failed', '无法读取写脚本运行');
  }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    if (body.planVersion !== undefined && body.planVersion !== COPY_PLAN_VERSION) {
      throw new BatchDomainError('invalid_input', '不支持的写稿计划版本');
    }
    const model = await resolveModel(body.providerId, projectId, batchId);
    const mode = body.mode === undefined ? 'append' : body.mode === 'append' || body.mode === 'replace' ? body.mode : null;
    if (!mode) throw new BatchDomainError('invalid_input', '不支持的写作模式');
    const view = await startViralWriteRun(getDb(), projectId, batchId, {
      platformCounts: requirePlatformCounts(body),
      planVersion: body.planVersion,
      durations: requireDurations(body),
      copies: body.copies === undefined ? undefined : Number(body.copies),
      providerId: String(body.providerId),
      mode,
    }, model, request.signal);
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_write_start_failed', '写脚本失败，请重试');
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 256 * 1024);
    const db = getDb();
    if (typeof body.runId !== 'string' || !body.runId) throw new BatchDomainError('invalid_input', '缺少写脚本运行');
    if (body.action === 'edit_draft') {
      if (typeof body.scriptId !== 'string' || !body.scriptId || typeof body.expectedUpdatedAt !== 'string' ||
          !body.expectedUpdatedAt || typeof body.text !== 'string') {
        throw new BatchDomainError('invalid_input', '缺少要修改的稿件、版本或文案');
      }
      return NextResponse.json(editViralDraft(db, projectId, batchId, {
        runId: body.runId, scriptId: body.scriptId, expectedUpdatedAt: body.expectedUpdatedAt, text: body.text,
        ...(typeof body.title === 'string' ? { title: body.title } : {}),
      }), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'rewrite_draft' || body.action === 'undo_rewrite') {
      if (typeof body.scriptId !== 'string' || !body.scriptId || typeof body.expectedUpdatedAt !== 'string' ||
          !body.expectedUpdatedAt) {
        throw new BatchDomainError('invalid_input', '缺少要重写/撤销的稿件或版本');
      }
      if (body.action === 'rewrite_draft') {
        const model = await resolveModel(body.providerId, projectId, batchId);
        const overview = await rewriteViralTopicDraft(db, projectId, batchId, {
          runId: body.runId, scriptId: body.scriptId, expectedUpdatedAt: body.expectedUpdatedAt,
        }, model, request.signal);
        return NextResponse.json({ ...readViralDraftReview(db, projectId, batchId), topic: overview },
          { headers: BATCH_NO_STORE_HEADERS });
      }
      const overview = undoViralTopicDraftRewrite(db, projectId, batchId, {
        runId: body.runId, scriptId: body.scriptId, expectedUpdatedAt: body.expectedUpdatedAt,
      });
      return NextResponse.json({ ...readViralDraftReview(db, projectId, batchId), topic: overview },
        { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'delete_draft') {
      if (typeof body.scriptId !== 'string' || !body.scriptId) {
        throw new BatchDomainError('invalid_input', '缺少要删除的稿件');
      }
      return NextResponse.json(deleteViralDraft(db, projectId, batchId, {
        runId: body.runId, scriptId: body.scriptId,
      }), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'clear_drafts') {
      return NextResponse.json(clearViralDrafts(db, projectId, batchId, { runId: body.runId }),
        { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'cancel') {
      if (isViralTopicWriteRun(db, projectId, batchId)) {
        return NextResponse.json(cancelViralTopicWriteRun(db, projectId, batchId, { runId: body.runId }),
          { headers: BATCH_NO_STORE_HEADERS });
      }
      return NextResponse.json(cancelViralWriteRun(db, projectId, batchId, { runId: body.runId }),
        { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'continue') {
      const model = await resolveModel(body.providerId, projectId, batchId);
      if (isViralTopicWriteRun(db, projectId, batchId)) {
        const view = await continueViralTopicWriteRun(db, projectId, batchId, { runId: body.runId }, model, request.signal);
        return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
      }
      const view = await continueViralWriteRun(db, projectId, batchId, { runId: body.runId }, model, request.signal);
      return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'retry') {
      const copyIndex = Number(body.copyIndex);
      if (!Number.isSafeInteger(copyIndex) || copyIndex < 1) throw new BatchDomainError('invalid_input', '缺少要重试的文案序号');
      const model = await resolveModel(body.providerId, projectId, batchId);
      if (isViralTopicWriteRun(db, projectId, batchId)) {
        const view = await retryViralTopicWriteCopy(db, projectId, batchId, { runId: body.runId, copyIndex }, model, request.signal);
        return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
      }
      const view = await retryViralCopy(db, projectId, batchId, { runId: body.runId, copyIndex }, model, request.signal);
      return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'retry_failed') {
      if (!isViralTopicWriteRun(db, projectId, batchId)) {
        throw new BatchDomainError('invalid_input', '旧写稿运行不支持整批重试失败项，请在失败稿上用「重试这一条」');
      }
      const model = await resolveModel(body.providerId, projectId, batchId);
      const view = await retryFailedViralTopicWrites(db, projectId, batchId, { runId: body.runId }, model, request.signal);
      return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
    }
    throw new BatchDomainError('invalid_input', '不支持的写脚本操作');
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_write_action_failed', '写脚本操作失败');
  }
}
