import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { readFormulaGenerationHistory, readFormulaOutputVersions } from '@/lib/live-mixcut/formula/output-versions';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 成片版本历史（工单 10）：同一张成片计划的各次生成，新的在前。
 *
 * `versionId` 只读那一版；不传时列全部。只读，不创建任务，不改版本。
 */
export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    const planId = request.nextUrl.searchParams.get('planId');
    if (!projectId || !planId) throw new BatchDomainError('invalid_input', '缺少项目或成片');
    await assertFormulaApiReady();
    const versionId = request.nextUrl.searchParams.get('versionId') ?? undefined;
    if (request.nextUrl.searchParams.get('history') === '1') {
      return NextResponse.json(readFormulaGenerationHistory(getDb(), projectId, id, planId),
        { headers: BATCH_NO_STORE_HEADERS });
    }
    return NextResponse.json(readFormulaOutputVersions(getDb(), projectId, id, planId, versionId),
      { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_output_versions_failed', '无法读取成片版本');
  }
}
