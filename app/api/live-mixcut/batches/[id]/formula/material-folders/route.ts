import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { queryFormulaMaterialFolders, readFormulaMaterialFolderItem } from '@/lib/live-mixcut/formula/material-folder-query';
import { refreshFormulaMaterialIndex } from '@/lib/live-mixcut/formula/material-bindings';
import { saveFormulaMaterialFolders } from '@/lib/live-mixcut/formula/material-folder-store';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';
import { materialFolderProjectId, readMaterialFolderBody } from './body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 当前文件夹的完整结果集和全量计数，供 04 浏览及 07/08 连续浏览、批量复用。
 * 结果不按已渲染卡片分页；搜索只匹配原文件名和当前有效说明。
 */
export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const db = getDb();
    // 浏览即刷新来源健康：身份未变只 stat，离线/变化会在卡片与详情明确显示。
    await refreshFormulaMaterialIndex(db, projectId, id, request.signal);
    const result = queryFormulaMaterialFolders(db, projectId, id, {
      folder: request.nextUrl.searchParams.get('folder'),
      query: request.nextUrl.searchParams.get('q'),
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_material_folders_failed', '无法读取素材文件夹');
  }
}

/** 字段级用途 PATCH；显式空数组代表人工清空并进入未分类。 */
export async function PATCH(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = materialFolderProjectId(request);
    await assertFormulaApiReady();
    const body = await readMaterialFolderBody(request);
    if (typeof body.assetId !== 'string' || !Array.isArray(body.folders)
      || !Number.isSafeInteger(body.expectedRevision)) {
      throw new BatchDomainError('invalid_input', '缺少素材身份、用途集合或版本');
    }
    const db = getDb();
    saveFormulaMaterialFolders(db, projectId, id, {
      assetId: body.assetId,
      folders: body.folders,
      expectedRevision: body.expectedRevision as number,
    });
    return NextResponse.json(readFormulaMaterialFolderItem(db, projectId, id, body.assetId), {
      headers: BATCH_NO_STORE_HEADERS,
    });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_material_folder_save_failed', '素材用途保存失败');
  }
}
