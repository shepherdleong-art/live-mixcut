import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { addViralTopicPlan } from '@/lib/live-mixcut/viral/topic-plan-store';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';
import { topicAllowedKeys, topicPlanCreateFromBody, topicRevisionOf } from '../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 人工新增一条选题：body = { expectedRevision, plan }。
 * 只能引用当前已勾选且适用当前款式的事实与当前平台已验证候选；
 * 人工新增默认锁定并只追加该条，不重排其他选题/人工修改。
 */
export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 128 * 1024);
    topicAllowedKeys(body, ['expectedRevision', 'plan'], '新增选题');
    const plan = topicPlanCreateFromBody(body.plan);
    const result = addViralTopicPlan(getDb(), projectId, batchId, {
      expectedRevision: topicRevisionOf(body),
      plan,
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_plan_add_failed', '新增选题失败');
  }
}
