import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  deleteViralTopicPlanItem,
  readViralTopicPlanItemDetail,
  updateViralTopicPlanItem,
} from '@/lib/live-mixcut/viral/topic-plan-store';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../../http';
import {
  topicAllowedKeys,
  topicDeleteRevision,
  topicPlanPatchFromBody,
  topicRevisionOf,
} from '../../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface PlanRouteContext {
  params: Promise<{ planId: string }>;
}

/**
 * 读取单条选题详情与依据链：人群/场景/痛点/买家问题/角度、已选事实原文与限定、
 * 画面依据与候选镜头、不确定处、证据状态/边界、快照（库版本/素材版本/输入指纹）。
 * 纯只读，不调模型、不写库。
 */
export async function GET(request: NextRequest, context: PlanRouteContext) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const { planId } = await context.params;
    const detail = readViralTopicPlanItemDetail(getDb(), projectId, batchId, planId);
    return NextResponse.json(detail, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_plan_item_read_failed', '无法读取选题详情');
  }
}

/**
 * 修改单条选题：body = { expectedRevision, patch }。
 * 只更新这一条；保留其主卖点、仍适用的候选与其他选题、人工修改，不触发重排。
 * 修改后该条标为人工修改并默认锁定，后续自动重排不会覆盖。
 */
export async function PATCH(request: NextRequest, context: PlanRouteContext) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const { planId } = await context.params;
    const body = await readViralBody(request, 128 * 1024);
    topicAllowedKeys(body, ['expectedRevision', 'patch'], '修改选题');
    const patch = topicPlanPatchFromBody(body.patch);
    const result = updateViralTopicPlanItem(getDb(), projectId, batchId, {
      expectedRevision: topicRevisionOf(body),
      planId,
      patch,
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_plan_item_update_failed', '修改选题失败');
  }
}

/**
 * 删除单条选题：期望修订可通过 ?expectedRevision=N 或 JSON body { expectedRevision } 传入。
 * 只删除指定条目；其他选题、候选、人工修改与锁定项保持不变，不自动补位或重排。
 */
export async function DELETE(request: NextRequest, context: PlanRouteContext) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const { planId } = await context.params;
    const expectedRevision = await topicDeleteRevision(request);
    const result = deleteViralTopicPlanItem(getDb(), projectId, batchId, { expectedRevision, planId });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_plan_item_delete_failed', '删除选题失败');
  }
}
