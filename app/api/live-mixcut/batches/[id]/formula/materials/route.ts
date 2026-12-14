import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { getFormulaMaterialIndex, mapFormulaAssetBinding, refreshFormulaMaterialIndex, setFormulaMaterialDisabled,
  setFormulaMaterialDisabledBatch } from '@/lib/live-mixcut/formula/material-bindings';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    return NextResponse.json(await refreshFormulaMaterialIndex(getDb(), projectId, id, request.signal), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_materials_failed', '无法读取视频编号'); }
}

export async function PATCH(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const body = await request.json();
    if (body?.action === 'set-usage') {
      if (typeof body.assetId !== 'string' || !body.assetId || typeof body.disabled !== 'boolean') {
        throw new BatchDomainError('invalid_input', '请选择要停用或恢复的素材');
      }
      setFormulaMaterialDisabled(getDb(), projectId, id, body.assetId, body.disabled);
      return NextResponse.json({ disabled: body.disabled }, { headers: BATCH_NO_STORE_HEADERS });
    }
    // 批量标为废片 / 恢复使用：与素材文件夹批量同一形态，共用 expectedRevision、全成或全败。
    if (body?.action === 'set-usage-batch') {
      const result = setFormulaMaterialDisabledBatch(getDb(), projectId, id, {
        assetIds: body.assetIds,
        disabled: body.disabled,
        expectedRevision: body.expectedRevision,
      });
      return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (!body || typeof body.bindingId !== 'string' || typeof body.logicalCode !== 'string' || !Number.isSafeInteger(body.expectedRevision)) throw new BatchDomainError('invalid_input', '请填写素材编号');
    mapFormulaAssetBinding(getDb(), projectId, id, body.bindingId, body);
    return NextResponse.json(getFormulaMaterialIndex(getDb(), projectId, id), { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) { return batchRouteErrorResponse(error, 'formula_material_update_failed', '素材保存失败'); }
}
