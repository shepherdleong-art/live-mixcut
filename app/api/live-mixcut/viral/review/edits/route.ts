import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  deleteViralCopy,
  editViralCopyLine,
  rerankViralCopy,
  reviseConfirmedViralScripts,
  supplementViralCopies,
  swapViralShot,
} from '@/lib/live-mixcut/viral/review-edit';
import { listTextJsonModels, resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { isViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 需要调模型的修改（重配一行、补写）要选文本模型，没配好时明确提示。 */
async function resolveModel(providerId: unknown, projectId: string, batchId: string) {
  if (typeof providerId !== 'string' || !providerId) {
    throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
  }
  try {
    return await resolveTextJsonModel(providerId, { projectId, refType: 'viral_review_edit', refId: batchId });
  } catch {
    throw new BatchDomainError('invalid_input', '所选文本模型未配置或不可用，请到设置里检查');
  }
}

async function models(): Promise<Array<{ id: string; name: string; model: string }>> {
  return listTextJsonModels().catch(() => []);
}

export async function PATCH(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    const db = getDb();
    const action = typeof body.action === 'string' ? body.action : '';
    let result;
    if (action === 'edit_line') {
      result = editViralCopyLine(db, projectId, batchId, {
        copyIndex: Number(body.copyIndex),
        lineIndex: Number(body.lineIndex),
        text: String(body.text ?? ''),
      });
    } else if (action === 'swap_shot') {
      result = swapViralShot(db, projectId, batchId, {
        copyIndex: Number(body.copyIndex),
        ordinal: Number(body.ordinal),
        lineIndex: Number(body.lineIndex),
        code: String(body.code ?? ''),
      });
    } else if (action === 'delete') {
      result = deleteViralCopy(db, projectId, batchId, {
        copyIndex: Number(body.copyIndex),
        ordinal: body.ordinal === undefined || body.ordinal === null ? undefined : Number(body.ordinal),
      });
    } else if (action === 'rerank') {
      const model = await resolveModel(body.providerId, projectId, batchId);
      result = await rerankViralCopy(db, projectId, batchId, {
        copyIndex: Number(body.copyIndex), model, signal: request.signal,
      });
    } else if (action === 'revise') {
      result = await reviseConfirmedViralScripts(db, projectId, batchId);
    } else {
      throw new BatchDomainError('invalid_input', '不支持的审表修改操作');
    }
    return NextResponse.json({ ...result, models: await models() }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_edit_failed', '审表修改失败，请重试');
  }
}

export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 64 * 1024);
    if (body.action !== 'supplement') throw new BatchDomainError('invalid_input', '不支持的审表操作');
    const model = await resolveModel(body.providerId, projectId, batchId);
    if (!isViralPlatform(body.platform)) throw new BatchDomainError('invalid_input', '不认识的平台');
    const result = await supplementViralCopies(getDb(), projectId, batchId, {
      platform: body.platform,
      count: Number(body.count),
      model,
      signal: request.signal,
    });
    return NextResponse.json({ ...result, models: await models() }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_review_supplement_failed', '补写失败，请重试');
  }
}
