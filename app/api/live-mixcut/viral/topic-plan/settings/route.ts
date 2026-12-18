import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { updateViralTopicPlanSettings } from '@/lib/live-mixcut/viral/topic-plan-store';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';
import { topicAllowedKeys, topicRevisionOf, topicSettingsPatchFromBody } from '../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 更新选题设置（平台计划条数、各平台目标时长、每条出几份、模板、声音方式；
 * 也可传 audienceMode/assignedAudienceIds，但空集合语义由领域层保持）。
 * 只更新设置与过期提示，不自动重排、不改写已有选题/候选/人工修改。
 */
export async function PATCH(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    topicAllowedKeys(body, ['expectedRevision', 'patch'], '更新选题设置');
    const patch = topicSettingsPatchFromBody(body.patch);
    const result = updateViralTopicPlanSettings(getDb(), projectId, batchId, {
      expectedRevision: topicRevisionOf(body),
      patch,
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_settings_update_failed', '保存选题设置失败');
  }
}
