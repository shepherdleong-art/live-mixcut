import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { readViralTopicPlanView } from '@/lib/live-mixcut/viral/topic-plan-store';
import { listTextJsonModels } from '@/lib/media-core/adapters/text-json';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';
import { viralBatchId, viralProjectId } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 读取当前批次的选题规划视图（纯只读，不调用模型，旧库缺表也不建表）：
 * 设置、计划条数/份数、自动/指定人群、计划、依据、缺口、就绪原因与运行状态。
 * 附当前可用的文本模型列表，供 09 的「生成选题建议」选择。
 */
export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const view = readViralTopicPlanView(getDb(), projectId, batchId);
    const models = await listTextJsonModels().catch(() => []);
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_plan_read_failed', '无法读取选题计划');
  }
}
