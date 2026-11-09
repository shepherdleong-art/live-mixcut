import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { readViralReviewView } from '@/lib/live-mixcut/viral/review';
import { scheduleViralReview } from '@/lib/live-mixcut/viral/schedule';
import { listTextJsonModels, resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 审脚本表的 API：读取审表视图、开始/重新配镜。 */
const MAX_BODY_BYTES = 16 * 1024;

function projectIdOf(request: NextRequest): string {
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
  return projectId;
}

function batchIdOf(request: NextRequest): string {
  const batchId = request.nextUrl.searchParams.get('batchId');
  if (!batchId) throw new BatchDomainError('invalid_input', '缺少批次');
  return batchId;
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
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new BatchDomainError('invalid_input', '配镜请求超过 16 KiB');
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch { throw new BatchDomainError('invalid_input', '配镜请求格式不正确'); }
}

/** 模型没配好时明确提示，不让用户以为已经开配。 */
async function resolveModel(providerId: unknown, projectId: string, batchId: string) {
  if (typeof providerId !== 'string' || !providerId) {
    throw new BatchDomainError('invalid_input', '请选择配镜用的文本模型');
  }
  try {
    return await resolveTextJsonModel(providerId, { projectId, refType: 'viral_review', refId: batchId });
  } catch {
    throw new BatchDomainError('invalid_input', '所选文本模型未配置或不可用，请到设置里检查');
  }
}

export async function GET(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    const batchId = batchIdOf(request);
    await assertBatchApiReady();
    const db = getDb();
    const view = readViralReviewView(db, projectId, batchId);
    const models = await listTextJsonModels().catch(() => []);
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_read_failed', '无法读取审脚本表');
  }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    const batchId = batchIdOf(request);
    await assertBatchApiReady();
    const body = await readBody(request);
    const model = await resolveModel(body.providerId, projectId, batchId);
    const view = await scheduleViralReview(getDb(), projectId, batchId, { model, signal: request.signal });
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_schedule_failed', '配镜失败，请重试');
  }
}
