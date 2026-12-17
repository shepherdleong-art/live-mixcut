import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { readFormulaMaterialNotes, readFormulaMaterialProgress, saveFormulaMaterialNote, organizeFormulaMaterialNotes, cancelFormulaMaterialAnalysis } from '@/lib/live-mixcut/formula/material-notes';
import { parseMaterialActionEvidence } from '@/lib/live-mixcut/formula/trial-rules';
import { listVideoContentModels, resolveVideoContentModel, type VideoContentModel } from '@/lib/media-core/adapters/video-analysis';
import { resolveLunaBoundaryStages, type LunaBoundaryStages } from '@/lib/media-core/luna-boundary/service';
import { loadFormulaLunaStageCache } from '@/lib/live-mixcut/formula/material-luna-boundary-store';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function context(request: NextRequest, params: Promise<{ id: string }>) {
  const { id } = await params;
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
  await assertFormulaApiReady();
  const db = getDb();
  const notes = readFormulaMaterialNotes(db, projectId, id);
  return { db, id, projectId, notes };
}

async function readBody(request: NextRequest) {
  const reader = request.body?.getReader();
  if (!reader) throw new BatchDomainError('invalid_input', '请求内容为空');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 64 * 1024) { await reader.cancel(); throw new BatchDomainError('invalid_input', '素材说明请求超过 64 KiB'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || !Number.isSafeInteger(body.expectedRevision)) throw new Error();
    return body;
  } catch { throw new BatchDomainError('invalid_input', '缺少有效的素材资料版本'); }
}

export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    // 运行中轮询用轻量进度：不重读素材、说明和画面分析。
    if (request.nextUrl.searchParams.get('progress') === '1') {
      return NextResponse.json(readFormulaMaterialProgress(getDb(), projectId, id), { headers: BATCH_NO_STORE_HEADERS });
    }
    const notes = readFormulaMaterialNotes(getDb(), projectId, id);
    const videoProviders = await listVideoContentModels().catch(() => []);
    return NextResponse.json({ ...notes, videoProviders }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_material_notes_failed', '无法读取素材说明'); }
}

export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { db, id, projectId, notes } = await context(request, route.params);
    const body = await readBody(request);
    if (body.bindingIds !== undefined && (!Array.isArray(body.bindingIds) || body.bindingIds.some((value: unknown) => typeof value !== 'string'))) {
      throw new BatchDomainError('invalid_input', '素材选择格式无效');
    }
    if (body.visionProviderId !== undefined && body.visionProviderId !== null && typeof body.visionProviderId !== 'string') {
      throw new BatchDomainError('invalid_input', '画面分析模型格式无效');
    }
    if (body.dynamicGrid !== undefined && typeof body.dynamicGrid !== 'boolean') {
      throw new BatchDomainError('invalid_input', '宫格分析设置格式无效');
    }
    // 02 动作/状态证据试验：布尔开关原样透传为 organizeFormulaMaterialNotes 的 actionEvidence 选项；缺省关闭。
    const actionEvidenceOption = parseMaterialActionEvidence(body.actionEvidence);
    if (!actionEvidenceOption.ok) throw new BatchDomainError('invalid_input', actionEvidenceOption.message);
    if (body.reviewBoundaryOnly !== undefined && (typeof body.reviewBoundaryOnly !== 'boolean'
      || (body.reviewBoundaryOnly && body.bindingIds?.length !== 1))) {
      throw new BatchDomainError('invalid_input', '请选择一条素材复核有效片段');
    }
    const requested = new Set<string>(body.bindingIds ?? notes.defaultSelection);
    // 缺画面、或只有旧观察缓存需要补归类时都要模型；纯本地归类不需要。
    const requiresModel = body.reviewBoundaryOnly || notes.items.some(item => requested.has(item.bindingId) && item.needsModel);
    let model: VideoContentModel | null = null;
    let lunaStages: LunaBoundaryStages | null = null;
    if (requiresModel) {
      if (typeof body.visionProviderId !== 'string' || !body.visionProviderId) throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
      try {
        model = await resolveVideoContentModel(body.visionProviderId);
        lunaStages = await resolveLunaBoundaryStages(body.visionProviderId, {
          loadStage: async identity => loadFormulaLunaStageCache(db, projectId, identity),
        });
      }
      catch { throw new BatchDomainError('invalid_input', '所选画面分析模型未配置或不可用，可先手动填写素材说明'); }
    }
    const result = await organizeFormulaMaterialNotes(db, projectId, id,
      { expectedRevision: body.expectedRevision, signal: request.signal, bindingIds: body.bindingIds, dynamicGrid: body.dynamicGrid,
        reviewBoundaryOnly: body.reviewBoundaryOnly,
        ...(actionEvidenceOption.actionEvidence ? { actionEvidence: true } : {}),
        lunaBoundary: { stages: lunaStages } }, model);
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_material_organize_failed', '素材分析失败，请重试'); }
}

export async function PATCH(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { db, id, projectId } = await context(request, route.params);
    const body = await readBody(request);
    if (body.action === 'cancel') {
      if (typeof body.runId !== 'string') throw new BatchDomainError('invalid_input', '缺少素材理解会话');
      return NextResponse.json(cancelFormulaMaterialAnalysis(db, projectId, id, body), { headers: BATCH_NO_STORE_HEADERS });
    }
    if (typeof body.bindingId !== 'string' || (body.expectedProfileId !== null && typeof body.expectedProfileId !== 'string')) throw new BatchDomainError('invalid_input', '缺少素材来源或说明版本');
    saveFormulaMaterialNote(db, projectId, id, body.bindingId, body);
    return NextResponse.json(readFormulaMaterialNotes(db, projectId, id), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_material_note_save_failed', '素材说明保存失败'); }
}
