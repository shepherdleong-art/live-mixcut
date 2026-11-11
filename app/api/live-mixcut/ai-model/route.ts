import { NextRequest, NextResponse } from 'next/server';
import { readLiveMixcutAiModel, saveLiveMixcutAiModel } from '@/lib/live-mixcut/ai-model';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../batches/response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 4 * 1024;

async function readProviderId(request: NextRequest): Promise<string> {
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
        throw new BatchDomainError('invalid_input', '请求内容超过 4 KiB');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
  const providerId = body && typeof body === 'object' ? (body as Record<string, unknown>).providerId : undefined;
  if (typeof providerId !== 'string' || !providerId) throw new BatchDomainError('invalid_input', '请选择模型');
  return providerId;
}

/** 实拍混剪共用的 AI 模型：能选哪些、选了哪个。不调用模型。 */
export async function GET() {
  try {
    await assertBatchApiReady();
    return NextResponse.json(await readLiveMixcutAiModel(), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'live_mixcut_ai_model_failed', '无法读取 AI 模型'); }
}

/** 换模型：只影响以后的运行，已经在跑的和已有结果都不动。 */
export async function PUT(request: NextRequest) {
  try {
    await assertBatchApiReady();
    const providerId = await readProviderId(request);
    return NextResponse.json(await saveLiveMixcutAiModel(providerId), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'live_mixcut_ai_model_save_failed', '没能保存 AI 模型，请重试'); }
}
