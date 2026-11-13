import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { undoFormulaMaterialFolderChanges } from '@/lib/live-mixcut/formula/material-folder-store';
import { undoFormulaMaterialDetails } from '@/lib/live-mixcut/formula/material-details';
import { readFormulaMaterialView } from '@/lib/live-mixcut/formula/material-view';
import type { FormulaMaterialFolderUndoChange } from '@/lib/live-mixcut/formula/material-folders';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../../response';
import { materialFolderProjectId, readMaterialFolderBody } from '../body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 当前会话最近一次用途修改的字段级撤销；整批仍按一个事务提交。 */
export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const body = await readMaterialFolderBody(request);
    if (body.kind === 'material') {
      const result = undoFormulaMaterialDetails(getDb(), projectId, id, body.change);
      return NextResponse.json({
        ...result,
        view: readFormulaMaterialView(getDb(), projectId, id),
      }, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (!Array.isArray(body.changes)) {
      throw new BatchDomainError('invalid_input', '缺少分类撤销记录');
    }
    const changes = body.changes.map(item => {
      if (!item || typeof item !== 'object') throw new BatchDomainError('invalid_input', '分类撤销记录格式无效');
      const candidate = item as Record<string, unknown>;
      if (typeof candidate.assetId !== 'string'
        || !Array.isArray(candidate.beforeFolders)
        || !Array.isArray(candidate.afterFolders)
        || !Number.isSafeInteger(candidate.expectedRevision)) {
        throw new BatchDomainError('invalid_input', '分类撤销记录缺少前后值或版本');
      }
      return {
        assetId: candidate.assetId,
        beforeFolders: candidate.beforeFolders,
        afterFolders: candidate.afterFolders,
        expectedRevision: candidate.expectedRevision as number,
      } satisfies FormulaMaterialFolderUndoChange;
    });
    const result = undoFormulaMaterialFolderChanges(getDb(), projectId, id, changes);
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_material_folder_undo_failed', '撤销分类修改失败');
  }
}
