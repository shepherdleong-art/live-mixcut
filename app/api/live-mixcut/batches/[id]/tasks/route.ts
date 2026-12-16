import { refreshFormulaBatchStatus } from '@/lib/live-mixcut/batch-workspace';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { ensureBatchSchedulerStarted } from '@/lib/live-mixcut/bootstrap';
import { getBatchTasksView } from '@/lib/live-mixcut/tasks';
import {
  BATCH_NO_STORE_HEADERS,
  batchProjectIdFromRequest,
  batchRouteErrorResponse,
} from '../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 批次任务视图:任务、尝试与真实进度(阶段/完成数量),供主界面展示。 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const projectId = batchProjectIdFromRequest(request);
  if (!projectId) {
    return NextResponse.json({
      error: 'missing_project_id',
      message: '缺少 projectId 参数',
    }, { status: 400, headers: BATCH_NO_STORE_HEADERS });
  }
  try {
    await assertBatchApiReady();
    ensureBatchSchedulerStarted();
    const db = getDb();
    // 正式渲染不改变制作状态。轮询只读任务进度，避免反复读取整批冻结素材。
    const scope = request.nextUrl.searchParams.get('scope') === 'export' ? 'export' : 'all';
    if (scope === 'all') refreshFormulaBatchStatus(db, projectId, id);
    const view = getBatchTasksView(db, projectId, id, scope);
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'live_mixcut_tasks_failed', '任务列表读取失败');
  }
}
