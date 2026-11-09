import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  cancelViralWriteRun,
  continueViralWriteRun,
  readViralWriteOverview,
  readViralWriteProgress,
  retryViralCopy,
  startViralWriteRun,
} from '@/lib/live-mixcut/viral/copy-run';
import { listTextJsonModels, resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 写脚本的 API：读总览/进度、开始、停止、继续、单条重试。 */
const MAX_BODY_BYTES = 64 * 1024;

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
        throw new BatchDomainError('invalid_input', '写脚本请求超过 64 KiB');
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body as Record<string, unknown>;
  } catch { throw new BatchDomainError('invalid_input', '写脚本请求格式不正确'); }
}

function requirePlatformCounts(body: Record<string, unknown>): Record<string, number> {
  const counts = body.platformCounts;
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) {
    throw new BatchDomainError('invalid_input', '请选择平台和每个平台写几条');
  }
  return counts as Record<string, number>;
}

/** 模型没配好时明确提示，不让用户以为已经开写了。 */
async function resolveModel(providerId: unknown, projectId: string, batchId: string) {
  if (typeof providerId !== 'string' || !providerId) {
    throw new BatchDomainError('invalid_input', '请选择写文案用的文本模型');
  }
  try {
    return await resolveTextJsonModel(providerId, { projectId, refType: 'viral_write', refId: batchId });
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
    // 运行中轮询用轻量进度：不重算素材、卖点、模板和预估。
    if (request.nextUrl.searchParams.get('progress') === '1') {
      return NextResponse.json({ run: readViralWriteProgress(db, projectId, batchId) },
        { headers: BATCH_NO_STORE_HEADERS });
    }
    const view = readViralWriteOverview(db, projectId, batchId);
    const models = await listTextJsonModels().catch(() => []);
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_write_read_failed', '无法读取写脚本运行');
  }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    const batchId = batchIdOf(request);
    await assertBatchApiReady();
    const body = await readBody(request);
    const model = await resolveModel(body.providerId, projectId, batchId);
    const view = await startViralWriteRun(getDb(), projectId, batchId, {
      platformCounts: requirePlatformCounts(body) as never,
      durations: (body.durations ?? undefined) as never,
      copies: body.copies === undefined ? undefined : Number(body.copies),
      providerId: String(body.providerId),
    }, model, request.signal);
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_write_start_failed', '写脚本失败，请重试');
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const projectId = projectIdOf(request);
    const batchId = batchIdOf(request);
    await assertBatchApiReady();
    const body = await readBody(request);
    const db = getDb();
    if (typeof body.runId !== 'string' || !body.runId) throw new BatchDomainError('invalid_input', '缺少写脚本运行');
    if (body.action === 'cancel') {
      return NextResponse.json(cancelViralWriteRun(db, projectId, batchId, { runId: body.runId }),
        { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'continue') {
      const model = await resolveModel(body.providerId, projectId, batchId);
      const view = await continueViralWriteRun(db, projectId, batchId, { runId: body.runId }, model, request.signal);
      return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (body.action === 'retry') {
      const copyIndex = Number(body.copyIndex);
      if (!Number.isSafeInteger(copyIndex) || copyIndex < 1) throw new BatchDomainError('invalid_input', '缺少要重试的文案序号');
      const model = await resolveModel(body.providerId, projectId, batchId);
      const view = await retryViralCopy(db, projectId, batchId, { runId: body.runId, copyIndex }, model, request.signal);
      return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
    }
    throw new BatchDomainError('invalid_input', '不支持的写脚本操作');
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_write_action_failed', '写脚本操作失败');
  }
}
