import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  cancelViralTopicSuggestionRun,
  generateViralTopicSuggestions,
  readViralTopicPlanView,
} from '@/lib/live-mixcut/viral/topic-plan-store';
import { listTextJsonModels, resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { assertStoredScriptProviderExecutionAvailable } from '@/lib/script-providers/index';
import { ProviderExecutionGateError } from '@/lib/provider-execution-gate';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';
import {
  topicAllowedKeys,
  topicOptionalBoolean,
  topicRequiredString,
  topicRevisionOf,
} from '../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 选题建议运行状态：只读查看 suggestionRun（进度/运行/失败/取消/中断）与缺口。
 * 页面轮询这个入口即可，不重算、不写库、不调模型。
 */
export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const view = readViralTopicPlanView(getDb(), projectId, batchId);
    return NextResponse.json({
      version: view.version,
      projectId,
      batchId,
      revision: view.revision,
      editable: view.editable,
      readOnlyReason: view.readOnlyReason,
      settings: view.settings,
      audienceMode: view.audienceMode,
      assignedAudienceIds: view.assignedAudienceIds,
      counts: view.counts,
      gaps: view.gaps,
      readiness: view.readiness,
      suggestionRun: view.suggestionRun,
      suggestionStale: view.suggestionStale,
      suggestionStaleReasons: view.suggestionStaleReasons,
    }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_suggestions_read_failed', '无法读取选题建议状态');
  }
}

async function resolveModel(providerId: unknown, projectId: string, batchId: string) {
  if (typeof providerId !== 'string' || !providerId) {
    throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
  }
  try {
    // 开始/重试前检查代理；不可用时保留已有计划与手改。
    await assertStoredScriptProviderExecutionAvailable(providerId, { capability: 'model' });
    return await resolveTextJsonModel(providerId, { projectId, refType: 'viral_topic_plan', refId: batchId });
  } catch (error) {
    if (error instanceof ProviderExecutionGateError) throw error;
    throw new BatchDomainError('invalid_input', '所选文本模型未配置或不可用，请到设置里检查');
  }
}

/**
 * 显式生成选题建议（只做策划，不写正文）：
 * - 自动模式无需预填人群；指定模式只用选中的人群集合，空集合返回 409 原因、不偷偷改自动。
 * - 相同输入指纹且其他计划未变时复用已完成结果，不重复调用付费模型。
 * - `retry: true` 显式续做失败/取消/中断的补齐；`replaceUnlocked: true` 只替换未锁定 AI 选题。
 * - 失败/取消/过期回包保留已有计划与人工修改。
 */
export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 32 * 1024);
    topicAllowedKeys(body, ['expectedRevision', 'providerId', 'replaceUnlocked', 'retry'], '生成选题建议');
    const expectedRevision = topicRevisionOf(body);
    const replaceUnlocked = topicOptionalBoolean(body.replaceUnlocked, 'replaceUnlocked');
    const retry = topicOptionalBoolean(body.retry, 'retry');
    const model = await resolveModel(body.providerId, projectId, batchId);
    const outcome = await generateViralTopicSuggestions(getDb(), projectId, batchId, {
      expectedRevision,
      ...(replaceUnlocked !== undefined ? { replaceUnlocked } : {}),
      ...(retry !== undefined ? { retry } : {}),
    }, model, request.signal);
    const models = await listTextJsonModels().catch(() => []);
    return NextResponse.json({ ...outcome, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_suggestions_generate_failed', '生成选题建议失败，请重试');
  }
}

/**
 * 停止正在进行的选题建议生成：body = { action: 'cancel', expectedRevision, runId }。
 * 取消会中断在飞模型调用；已有计划与人工修改保留，可显式重试/续做。
 */
export async function PATCH(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 16 * 1024);
    topicAllowedKeys(body, ['action', 'expectedRevision', 'runId'], '停止选题建议生成');
    if (body.action !== 'cancel') throw new BatchDomainError('invalid_input', '不支持的选题建议操作');
    const runId = topicRequiredString(body.runId, '运行编号 runId');
    if (!runId) throw new BatchDomainError('invalid_input', '缺少要停止的选题生成运行编号');
    const result = cancelViralTopicSuggestionRun(getDb(), projectId, batchId, {
      expectedRevision: topicRevisionOf(body),
      runId,
    });
    const models = await listTextJsonModels().catch(() => []);
    return NextResponse.json({ ...result, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_suggestions_cancel_failed', '停止生成选题建议失败');
  }
}
