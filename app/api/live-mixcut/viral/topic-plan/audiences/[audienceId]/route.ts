import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  deleteViralCustomAudience,
  updateViralCustomAudience,
} from '@/lib/live-mixcut/viral/topic-plan-store';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../../http';
import {
  topicAllowedKeys,
  topicAudiencePatchFromBody,
  topicDeleteRevision,
  topicRevisionOf,
} from '../../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AudienceRouteContext {
  params: Promise<{ audienceId: string }>;
}

/**
 * 修改自定义人群：body = { expectedRevision, patch }。
 * 只更新该人群资料；引用它的选题保留创建时快照并标记待核对，其他选题/候选/人工稿不受影响。
 */
export async function PATCH(request: NextRequest, context: AudienceRouteContext) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const { audienceId } = await context.params;
    const body = await readViralBody(request, 64 * 1024);
    topicAllowedKeys(body, ['expectedRevision', 'patch'], '修改自定义人群');
    const patch = topicAudiencePatchFromBody(body.patch);
    const result = updateViralCustomAudience(getDb(), projectId, batchId, {
      expectedRevision: topicRevisionOf(body),
      audienceId,
      patch,
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_audience_update_failed', '修改自定义人群失败');
  }
}

/**
 * 删除自定义人群：期望修订可通过 ?expectedRevision=N 或 JSON body { expectedRevision } 传入。
 * 若它在当前指定集合里会一并移除；引用它的选题保留快照并标待核对，候选与其他选题不变。
 */
export async function DELETE(request: NextRequest, context: AudienceRouteContext) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const { audienceId } = await context.params;
    const expectedRevision = await topicDeleteRevision(request);
    const result = deleteViralCustomAudience(getDb(), projectId, batchId, { expectedRevision, audienceId });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_audience_delete_failed', '删除自定义人群失败');
  }
}
