import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { bulkViralTopicPlans } from '@/lib/live-mixcut/viral/topic-plan-store';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';
import {
  topicAllowedKeys,
  topicAudienceAssignmentsFromBody,
  topicOptionalStringArray,
  topicRequiredString,
  topicRevisionOf,
} from '../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BULK_ACTIONS = ['reorder', 'apply_settings', 'reassign_audiences'] as const;

/**
 * 显式重排或范围明确的批量调整：只动指定范围/未锁定 AI 选题，
 * 锁定或人工修改项给 conflicts 提示且不改；其他选题、候选与人工修改保持。
 * body = { expectedRevision, action, scope?, planIds?, order?, audienceIds?, audienceAssignments? }。
 * - action = reorder：order 为全部当前选题 id 的重排顺序。
 * - action = apply_settings：把当前模板/声音方式设置应用到范围内未锁定 AI 选题。
 * - action = reassign_audiences：用 audienceAssignments 或 audienceIds 重排范围内未锁定项的人群。
 */
export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 128 * 1024);
    topicAllowedKeys(body, [
      'expectedRevision', 'action', 'scope', 'planIds', 'order', 'audienceIds', 'audienceAssignments',
    ], '批量调整选题');
    const action = topicRequiredString(body.action, '批量动作');
    if (!(BULK_ACTIONS as readonly string[]).includes(action)) {
      throw new BatchDomainError('invalid_input', '不支持的批量调整动作');
    }
    let scope: 'unlocked' | 'planIds' | undefined;
    if (body.scope !== undefined) {
      const rawScope = topicRequiredString(body.scope, '批量范围');
      if (rawScope !== 'unlocked' && rawScope !== 'planIds') {
        throw new BatchDomainError('invalid_input', '批量范围只能是 unlocked 或 planIds');
      }
      scope = rawScope;
    }
    const planIds = topicOptionalStringArray(body.planIds, '批量调整的选题 id 列表');
    const order = topicOptionalStringArray(body.order, '重排顺序');
    const audienceIds = topicOptionalStringArray(body.audienceIds, '批量指定人群 id 列表');
    const audienceAssignments = body.audienceAssignments !== undefined
      ? topicAudienceAssignmentsFromBody(body.audienceAssignments)
      : undefined;
    const result = bulkViralTopicPlans(getDb(), projectId, batchId, {
      expectedRevision: topicRevisionOf(body),
      action: action as typeof BULK_ACTIONS[number],
      ...(scope !== undefined ? { scope } : {}),
      ...(planIds !== undefined ? { planIds } : {}),
      ...(order !== undefined ? { order } : {}),
      ...(audienceIds !== undefined ? { audienceIds } : {}),
      ...(audienceAssignments !== undefined ? { audienceAssignments } : {}),
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_plan_bulk_failed', '批量调整选题失败');
  }
}
