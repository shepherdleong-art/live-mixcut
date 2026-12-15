import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import {
  appendFormulaScripts,
  FORMULA_SCRIPT_APPEND_LIMITS,
} from '@/lib/live-mixcut/formula/script-append';
import { readBoundedFormulaBody } from '@/lib/live-mixcut/formula/request-body';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  const bytes = await readBoundedFormulaBody(request, {
    limit: FORMULA_SCRIPT_APPEND_LIMITS.bytes,
    tooLargeMessage: '追加提交超过 10 MiB',
    emptyMessage: '缺少追加内容',
  });
  let body: unknown;
  try {
    body = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new BatchDomainError('invalid_input', '追加请求格式不正确');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BatchDomainError('invalid_input', '追加请求格式不正确');
  }
  return body as Record<string, unknown>;
}

/** 两列 Excel 导入与手动批量共用的整批追加提交；同一请求标识幂等。 */
export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const body = await readBody(request);
    const result = appendFormulaScripts(getDb(), projectId, id, {
      requestId: body.requestId as string,
      expectedRevision: body.expectedRevision as number,
      scripts: body.scripts,
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_append_failed', '脚本追加未保存，请保留输入后重试');
  }
}
