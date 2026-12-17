import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { fallbackFormulaVoiceNarrationPerLine } from '@/lib/live-mixcut/formula/unified-narration-fallback';
import { ensureBatchSchedulerStarted } from '@/lib/live-mixcut/bootstrap';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '@/app/api/live-mixcut/batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Route = { params: Promise<{ id: string; planId: string }> };

/**
 * 显式把整稿配音回退为逐行配音：只在该片整稿阶段失败/取消后创建同片新修订，
 * 记录版本与原因并从旧逐行 items/缓存重排队；不自动混用两种声源。
 */
export async function POST(request: NextRequest, route: Route) {
  try {
    const { id, planId } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const reader = request.body?.getReader();
    if (!reader) throw new BatchDomainError('invalid_input', '缺少回退请求');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 4096) { await reader.cancel(); throw new BatchDomainError('invalid_input', '回退请求过大'); }
        chunks.push(chunk.value);
      }
    } finally { reader.releaseLock(); }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new BatchDomainError('invalid_input', '回退请求格式不正确'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => !['reason'].includes(key))) {
      throw new BatchDomainError('invalid_input', '回退请求包含不支持的字段');
    }
    const input = body as { reason?: unknown };
    const result = fallbackFormulaVoiceNarrationPerLine(getDb(), projectId, id, planId,
      input.reason === undefined ? {} : { reason: input.reason as string });
    ensureBatchSchedulerStarted();
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_narration_fallback_failed', '回退逐行配音没有完成，请重试'); }
}
