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
import { readViralBody, viralBatchId, viralBatchIdFromValue, viralProjectId } from '../http';
import { isViralPlatform } from '@/lib/live-mixcut/viral/platforms';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 读取卖点对照素材和口播台词对照的缓存与状态；不调用模型。 */
export async function GET(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    const batchId = viralBatchId(request);
    await assertBatchApiReady();
    const db = getDb();
    const models = await listTextJsonModels().catch(() => []);
    const providerId = request.nextUrl.searchParams.get('providerId') ?? '';
    const model = providerId ? models.find(item => item.id === providerId) ?? null : null;
    const libraryId = request.nextUrl.searchParams.get('libraryId') ?? undefined;
    const platformParam = request.nextUrl.searchParams.get('platform');
    if (platformParam && !isViralPlatform(platformParam)) {
      throw new BatchDomainError('invalid_input', '平台只能是淘宝信息流、抖音、小红书或详情页');
    }
    const platform = platformParam && isViralPlatform(platformParam) ? platformParam : null;
    const view = readViralComparisonsView(db, projectId, batchId, { libraryId, model, platform });
    return NextResponse.json({ ...view, models }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'viral_comparisons_failed', '无法读取卖点对照结果'); }
}

/** 点「重新对照」：两种对照都补一遍；缓存命中不调用模型。 */
export async function POST(request: NextRequest) {
  try {
    const projectId = viralProjectId(request);
    await assertBatchApiReady();
    const body = await readViralBody(request, 32 * 1024);
    const batchId = viralBatchIdFromValue(body.batchId);
    if (typeof body.libraryId !== 'string' || !body.libraryId) throw new BatchDomainError('invalid_input', '缺少卖点库版本');
    if (typeof body.providerId !== 'string' || !body.providerId) throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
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
