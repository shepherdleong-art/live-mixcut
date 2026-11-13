import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { saveFormulaMaterialFolderBatch } from '@/lib/live-mixcut/formula/material-folder-store';
import type { FormulaMaterialFolderWriteIntent } from '@/lib/live-mixcut/formula/material-folders';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../../response';
import { materialFolderProjectId, readMaterialFolderBody } from '../body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 一次透明的批量替换；所有素材共用 expectedRevision 字段级校验。 */
export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const body = await readMaterialFolderBody(request);
    if (!Array.isArray(body.items)) {
      throw new BatchDomainError('invalid_input', '缺少批量分类素材');
    }
    const items = body.items.map(item => {
      if (!item || typeof item !== 'object') throw new BatchDomainError('invalid_input', '批量分类素材格式无效');
      const candidate = item as Record<string, unknown>;
      if (typeof candidate.assetId !== 'string' || !Array.isArray(candidate.folders)
        || !Number.isSafeInteger(candidate.expectedRevision)) {
        throw new BatchDomainError('invalid_input', '批量分类素材缺少身份、用途集合或版本');
      }
      return {
        assetId: candidate.assetId,
        folders: candidate.folders,
        expectedRevision: candidate.expectedRevision as number,
      } satisfies FormulaMaterialFolderWriteIntent;
    });
    const result = saveFormulaMaterialFolderBatch(getDb(), projectId, id, { items });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_material_folder_batch_failed', '批量分类保存失败');
  }
}
