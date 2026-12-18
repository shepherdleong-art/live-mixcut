import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { setViralTopicPlanAudienceMode } from '@/lib/live-mixcut/viral/topic-plan-store';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';
import {
  topicAllowedKeys,
  topicOptionalStringArray,
  topicRequiredString,
  topicRevisionOf,
} from '../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 切换人群模式：body = { expectedRevision, mode: 'auto' | 'assigned', audienceIds? }。
 * - auto：无需预填，生成时由 AI 按已勾选事实与可用实拍分配。
 * - assigned：只使用选中集合；空集合合法保存，但给出阻塞/可操作原因，不会偷偷改回自动。
 */
export async function PATCH(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    topicAllowedKeys(body, ['expectedRevision', 'mode', 'audienceIds'], '设置人群模式');
    const mode = topicRequiredString(body.mode, '人群模式');
    if (mode !== 'auto' && mode !== 'assigned') {
      throw new BatchDomainError('invalid_input', '人群模式只能是自动分配或指定人群');
    }
    const audienceIds = topicOptionalStringArray(body.audienceIds, '指定人群 id 集合');
    const result = setViralTopicPlanAudienceMode(getDb(), projectId, batchId, {
      expectedRevision: topicRevisionOf(body),
      mode,
      ...(audienceIds !== undefined ? { audienceIds } : {}),
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_audience_mode_failed', '保存人群模式失败');
  }
}
