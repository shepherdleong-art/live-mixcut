import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  readViralComparisonsView,
  refreshViralComparisons,
} from '@/lib/live-mixcut/viral/comparisons';
import { listTextJsonModels, resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function projectIdOf(request: NextRequest): string {
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
  return projectId;
}

function batchIdOf(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new BatchDomainError('invalid_input', '缺少批次');
  return value;
}

async function readBody(request: NextRequest): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new BatchDomainError('invalid_input', '请求内容为空');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 32 * 1024) { await reader.cancel(); throw new BatchDomainError('invalid_input', '对照请求超过 32 KiB'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch { throw new BatchDomainError('invalid_input', '请求内容不是有效 JSON'); }
}

/** 读取卖点对照素材和口播台词对照的缓存与状态；不调用模型。 */
export async function GET(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    const batchId = request.nextUrl.searchParams.get('batchId');
    if (!batchId) throw new BatchDomainError('invalid_input', '缺少批次');
    await assertBatchApiReady();
    const db = getDb();
    const models = await listTextJsonModels().catch(() => []);
    const providerId = request.nextUrl.searchParams.get('providerId') ?? '';
    const model = providerId ? models.find(item => item.id === providerId) ?? null : null;
    const libraryId = request.nextUrl.searchParams.get('libraryId') ?? undefined;
    const view = readViralComparisonsView(db, projectId, batchId, { libraryId, model });
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_comparisons_failed', '无法读取卖点对照结果'); }
}

/** 点「重新对照」：两种对照都补一遍；缓存命中不调用模型。 */
export async function POST(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    await assertBatchApiReady();
    const body = await readBody(request);
    const batchId = batchIdOf(body.batchId);
    if (typeof body.libraryId !== 'string' || !body.libraryId) throw new BatchDomainError('invalid_input', '缺少卖点库版本');
    if (typeof body.providerId !== 'string' || !body.providerId) throw new BatchDomainError('invalid_input', '请选择对照用的文本模型');
    const db = getDb();
    const model = await resolveTextJsonModel(body.providerId,
      { projectId, refType: 'viral_comparison', refId: body.libraryId });
    const outcome = await refreshViralComparisons(db, projectId, batchId,
      { libraryId: body.libraryId, model, signal: request.signal });
    const models = await listTextJsonModels().catch(() => []);
    return NextResponse.json({ ...outcome.view, message: outcome.message, state: outcome.state, models },
      { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_comparisons_refresh_failed', '卖点对照失败，请重试'); }
}
