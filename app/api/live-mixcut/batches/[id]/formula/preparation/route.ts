import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import {
  readFormulaPreparationView, startFormulaPreparation, stopFormulaPreparation,
  resumeFormulaPreparation, retryFormulaPreparation, prioritizeFormulaPreparationProxy,
  type FormulaPreparationRetryStage,
} from '@/lib/live-mixcut/formula/preparation-run';
import { isViralPlatform, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';
import { materialFolderProjectId, readMaterialFolderBody } from '../material-folders/body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 工单 05：一次准备（提取卖点、预览代理、素材分析、自动对照）的统一读取与控制入口。
 *
 * - GET：只读当前持久化运行视图；不触发任何阶段/模型调用。可带 ?runId= 做乐观回读，旧运行返回 409。
 * - POST：开始一次准备。body `{ providerId, platform?, dynamicGrid?, actionEvidence? }`；重复点击返回同一活动运行。
 * - PATCH：`{ action: 'stop' | 'resume' | 'retry' | 'prioritizeProxy', runId?, stage?, bindingId?, assetId? }`。
 *
 * 只读/锁定批次由准备层统一拒绝（409）；所有写操作后台由服务端 worker 推进，不依赖前端轮询。
 */

function requireString(body: Record<string, unknown>, key: string, message: string): string {
  const value = body[key];
  if (typeof value !== 'string' || !value) throw new BatchDomainError('invalid_input', message);
  return value;
}

function optionalString(body: Record<string, unknown>, key: string, message: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new BatchDomainError('invalid_input', message);
  return value;
}

function optionalBoolean(body: Record<string, unknown>, key: string, message: string): boolean | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new BatchDomainError('invalid_input', message);
  return value;
}

export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const runId = request.nextUrl.searchParams.get('runId');
    const view = readFormulaPreparationView(getDb(), projectId, id, runId ? { runId } : {});
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_preparation_read_failed', '无法读取准备进度');
  }
}

export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const body = await readMaterialFolderBody(request);
    if (Array.isArray(body) || !body || typeof body !== 'object') {
      throw new BatchDomainError('invalid_input', '准备参数格式无效');
    }
    if (body.action !== undefined && body.action !== 'start') {
      throw new BatchDomainError('invalid_input', '开始准备接口不接受此操作');
    }
    const providerId = requireString(body, 'providerId', '请先选「AI 模型」');
    const platformRaw = body.platform;
    if (platformRaw !== undefined && platformRaw !== null && !isViralPlatform(platformRaw)) {
      throw new BatchDomainError('invalid_input', '投放平台无效');
    }
    const platform = (platformRaw ?? null) as ViralPlatform | null;
    const dynamicGrid = optionalBoolean(body, 'dynamicGrid', '宫格分析设置格式无效');
    const actionEvidence = optionalBoolean(body, 'actionEvidence', '动作证据设置格式无效');
    const view = await startFormulaPreparation(getDb(), projectId, id, {
      providerId, platform, ...(dynamicGrid !== undefined ? { dynamicGrid } : {}),
      ...(actionEvidence !== undefined ? { actionEvidence } : {}),
    });
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_preparation_start_failed', '无法开始准备素材');
  }
}

const RETRY_STAGES = new Set<FormulaPreparationRetryStage>(['extraction', 'analysis', 'comparison', 'proxy']);

export async function PATCH(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const body = await readMaterialFolderBody(request);
    if (Array.isArray(body) || !body || typeof body !== 'object') {
      throw new BatchDomainError('invalid_input', '准备操作格式无效');
    }
    const db = getDb();
    const action = body.action;
    if (action === 'stop') {
      const runId = requireString(body, 'runId', '缺少准备运行编号');
      return NextResponse.json(stopFormulaPreparation(db, projectId, id, { runId }), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (action === 'resume') {
      const runId = requireString(body, 'runId', '缺少准备运行编号');
      return NextResponse.json(await resumeFormulaPreparation(db, projectId, id, { runId }), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (action === 'retry') {
      const runId = requireString(body, 'runId', '缺少准备运行编号');
      const stage = body.stage;
      if (typeof stage !== 'string' || !RETRY_STAGES.has(stage as FormulaPreparationRetryStage)) {
        throw new BatchDomainError('invalid_input', '不支持的准备重试阶段');
      }
      const bindingId = optionalString(body, 'bindingId', '要重试的分析素材格式无效');
      const assetId = optionalString(body, 'assetId', '要重试的预览代理素材格式无效');
      const view = await retryFormulaPreparation(db, projectId, id, {
        runId, stage: stage as FormulaPreparationRetryStage,
        ...(bindingId !== undefined ? { bindingId } : {}), ...(assetId !== undefined ? { assetId } : {}),
      });
      return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (action === 'prioritizeProxy') {
      const assetId = requireString(body, 'assetId', '请选择要优先处理的素材');
      const runId = optionalString(body, 'runId', '准备运行编号格式无效');
      const view = prioritizeFormulaPreparationProxy(db, projectId, id, {
        assetId, ...(runId !== undefined ? { runId } : {}),
      });
      return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
    }
    throw new BatchDomainError('invalid_input', '不支持的准备操作');
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_preparation_update_failed', '准备操作未完成');
  }
}
