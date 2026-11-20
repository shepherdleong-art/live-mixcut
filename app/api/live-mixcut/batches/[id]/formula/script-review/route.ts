import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import {
  readFormulaScriptReview,
  saveFormulaScriptSelection,
} from '@/lib/live-mixcut/formula/script-review';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function readBody(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') throw new BatchDomainError('invalid_input', '请求内容格式不正确');
  return body as Record<string, unknown>;
}

/** 审脚本表：连续全文、共享勾选与份数。只读入口不调模型。 */
export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    return NextResponse.json(readFormulaScriptReview(getDb(), projectId, id), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_review_failed', '无法读取审脚本表');
  }
}

/** 保存共享勾选与份数；不启动制作，也不改声音和包装。 */
export async function PUT(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const body = await readBody(request);
    if (typeof body.scriptsSessionId !== 'string' || !body.scriptsSessionId) {
      throw new BatchDomainError('invalid_input', '缺少脚本修订');
    }
    const view = await saveFormulaScriptSelection(getDb(), projectId, id, {
      expectedInputRevision: Number(body.expectedInputRevision),
      expectedSettingsRevision: Number(body.expectedSettingsRevision),
      scriptsSessionId: body.scriptsSessionId,
      items: body.items,
    });
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_selection_failed', '脚本选择未保存');
  }
}
