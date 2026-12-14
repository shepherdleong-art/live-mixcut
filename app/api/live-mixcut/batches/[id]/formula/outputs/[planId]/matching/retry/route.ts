import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { retryFormulaLineMatching } from '@/lib/live-mixcut/formula/line-matching-retry';
import { ensureBatchSchedulerStarted } from '@/lib/live-mixcut/bootstrap';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '@/app/api/live-mixcut/batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Route = { params: Promise<{ id: string; planId: string }> };

/**
 * 按条重试逐句匹配：只重跑这一条的配镜，保留句位、人工决定和其他条。
 * 同一 requestKey 重复提交回读当前结果；迟到的旧结果由 revision 比较挡住。
 */
export async function POST(request: NextRequest, route: Route) {
  try {
    const { id, planId } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const reader = request.body?.getReader();
    if (!reader) throw new BatchDomainError('invalid_input', '缺少重试请求');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 4096) { await reader.cancel(); throw new BatchDomainError('invalid_input', '重试请求过大'); }
        chunks.push(chunk.value);
      }
    } finally { reader.releaseLock(); }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new BatchDomainError('invalid_input', '重试请求格式不正确'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['requestKey', 'expectedRevision'].includes(key))) {
      throw new BatchDomainError('invalid_input', '重试请求包含不支持的字段');
    }
    const input = body as { requestKey?: unknown; expectedRevision?: unknown };
    const result = await retryFormulaLineMatching(getDb(), projectId, id, planId, {
      requestKey: input.requestKey as string,
      ...(input.expectedRevision === undefined ? {} : { expectedRevision: input.expectedRevision as number }),
      signal: request.signal,
    });
    await ensureBatchSchedulerStarted();
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_matching_retry_failed', '匹配重试未完成，请重试'); }
}
