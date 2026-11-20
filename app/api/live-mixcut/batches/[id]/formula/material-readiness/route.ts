import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { readFormulaMaterialReadiness } from '@/lib/live-mixcut/formula/material-readiness';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 整批素材就绪（工单 03）：最近一次分析结果与整批待处理分开计数。
 *
 * `codes` 可重复传，用于生成设置按当前勾选脚本收窄；不传时返回整批。
 * 只读；不调用模型，也不改变任何保存的状态。
 */
export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const codes = request.nextUrl.searchParams.getAll('code')
      .map(code => code.trim()).filter(Boolean);
    const view = readFormulaMaterialReadiness(getDb(), projectId, id,
      codes.length ? codes : undefined);
    return NextResponse.json(view, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_material_readiness_failed', '无法读取素材就绪状态');
  }
}
