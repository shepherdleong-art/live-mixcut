import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { readViralTopicPlanWriteSnapshot } from '@/lib/live-mixcut/viral/topic-plan-store';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../../batches/response';
import { viralBatchId, viralProjectId } from '../../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface WriteSnapshotContext {
  params: Promise<{ planId: string }>;
}

/**
 * 工单 10 写稿用只读冻结快照：返回 ViralTopicPlanWriteSnapshot（frozen: true），
 * 含当时冻结的计划、所选事实原文/限定/证据位置、画面依据与候选、模板/声音方式/人群快照、
 * 份数与过期/待核对原因。读取不写库、不改修订、不调模型。
 */
export async function GET(request: NextRequest, context: WriteSnapshotContext) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const { planId } = await context.params;
    const snapshot = readViralTopicPlanWriteSnapshot(getDb(), projectId, batchId, planId);
    return NextResponse.json(snapshot, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_write_snapshot_read_failed', '无法读取写稿用的选题快照');
  }
}
