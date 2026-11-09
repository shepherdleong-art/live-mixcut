import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { confirmViralScripts } from '@/lib/live-mixcut/viral/confirm';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 确认 AI 脚本：生成六列脚本表走现有导入，下游照旧读。 */
function param(request: NextRequest, name: string): string {
  const value = request.nextUrl.searchParams.get(name);
  if (!value) throw new BatchDomainError('invalid_input', `缺少${name === 'projectId' ? '项目' : '批次'}`);
  return value;
}

export async function POST(request: NextRequest) {
  try {
    const projectId = param(request, 'projectId');
    const batchId = param(request, 'batchId');
    await assertBatchApiReady();
    const result = await confirmViralScripts(getDb(), projectId, batchId);
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_confirm_failed', '确认 AI 脚本失败，请重试');
  }
}
