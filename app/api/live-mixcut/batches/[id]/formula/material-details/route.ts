import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { saveFormulaMaterialDetails } from '@/lib/live-mixcut/formula/material-details';
import { readFormulaMaterialView } from '@/lib/live-mixcut/formula/material-view';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';
import { materialFolderProjectId, readMaterialFolderBody } from '../material-folders/body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const body = await readMaterialFolderBody(request);
    const result = await saveFormulaMaterialDetails(getDb(), projectId, id, body, { signal: request.signal });
    return NextResponse.json({
      ...result,
      // 保存只回显本次涉及的素材；不再为完成保存构建或传输整批素材视图。
      view: readFormulaMaterialView(getDb(), projectId, id, { assetId: String((body as { assetId?: unknown }).assetId ?? '') }),
    }, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_material_details_save_failed', '片段或说明未保存，请重试');
  }
}
