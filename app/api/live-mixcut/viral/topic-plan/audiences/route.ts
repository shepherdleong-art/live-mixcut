import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { createViralCustomAudience } from '@/lib/live-mixcut/viral/topic-plan-store';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';
import { topicAudienceCreateFromBody } from '../shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 新增自定义人群（纯文本创作假设；名称/场景/痛点/买家问题/切入角度/主卖点）。
 * 校验名称非空、不重名、主卖点必须是当前已勾选且适用型号的事实、买家问题是具体生活决策。
 * 返回明确影响范围：只进入可选用列表，不改写已有选题/候选/人工修改。
 */
export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    const input = topicAudienceCreateFromBody(body);
    const result = createViralCustomAudience(getDb(), projectId, batchId, input);
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_audience_create_failed', '新增自定义人群失败');
  }
}
