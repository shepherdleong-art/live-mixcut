import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { readViralTopicWriteOverview, startViralTopicWriteRun } from '@/lib/live-mixcut/viral/topic-write';
import { resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { assertStoredScriptProviderExecutionAvailable } from '@/lib/script-providers/index';
import { ProviderExecutionGateError } from '@/lib/provider-execution-gate';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../batches/response';
import { readViralBody, viralBatchId, viralProjectId } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 模型没配好时明确提示，不让用户以为已经开写了。 */
async function resolveModel(providerId: unknown, projectId: string, batchId: string) {
  if (typeof providerId !== 'string' || !providerId) {
    throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
  }
  try {
    await assertStoredScriptProviderExecutionAvailable(providerId, { capability: 'model' });
    return await resolveTextJsonModel(providerId, { projectId, refType: 'viral_write', refId: batchId });
  } catch (error) {
    if (error instanceof ProviderExecutionGateError) throw error;
    throw new BatchDomainError('invalid_input', '所选文本模型未配置或不可用，请到设置里检查');
  }
}

/** 按选题计划写稿的总览/逐计划进度（只读，不重发请求、不重复计费）。 */
export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const overview = readViralTopicWriteOverview(getDb(), projectId, batchId);
    return NextResponse.json(overview, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_write_read_failed', '无法读取按选题写稿进度');
  }
}

/** 显式点击「AI 写脚本」才提交：冻结所选计划及当时策划修订/事实/模板/声音/模型。 */
export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 128 * 1024);
    if (!Array.isArray(body.planIds) || body.planIds.some(id => typeof id !== 'string' || !id.trim())) {
      throw new BatchDomainError('invalid_input', '缺少要写的选题计划标识');
    }
    const expectedRevision = Number(body.expectedRevision);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new BatchDomainError('invalid_input', '缺少当前选题策划修订号');
    }
    if (body.mode !== undefined && body.mode !== 'append' && body.mode !== 'replace') {
      throw new BatchDomainError('invalid_input', '不支持的写稿覆盖模式');
    }
    const model = await resolveModel(body.providerId, projectId, batchId);
    const overview = await startViralTopicWriteRun(getDb(), projectId, batchId, {
      expectedRevision,
      planIds: body.planIds as string[],
      providerId: String(body.providerId),
      ...(body.mode === 'append' || body.mode === 'replace' ? { mode: body.mode } : {}),
      ...(body.confirmOverwrite === true ? { confirmOverwrite: true } : {}),
      ...(body.confirmManualOverwrite === true ? { confirmManualOverwrite: true } : {}),
    }, model);
    return NextResponse.json(overview, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'viral_topic_write_start_failed', '按选题写稿失败，请重试');
  }
}
