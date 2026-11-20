import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { assignFormulaLineShots } from '@/lib/live-mixcut/formula/script-line-shots';
import { resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 给新增或换了卖点的句子配镜（工单 08）。
 *
 * 只配待配镜行，其余行沿用已保存镜头；排序失败或无候选时稿子保留，
 * 由界面继续标出待配镜。结果只写当前脚本修订，不启动制作。
 */
export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body.scriptsSessionId !== 'string' || typeof body.scriptKey !== 'string'
      || typeof body.platform !== 'string') {
      throw new BatchDomainError('invalid_input', '缺少脚本修订、脚本或平台');
    }
    if (typeof body.providerId !== 'string' || !body.providerId) {
      throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
    }
    let model;
    try {
      model = await resolveTextJsonModel(body.providerId, { projectId, refType: 'formula_line_shots', refId: id });
    } catch {
      throw new BatchDomainError('invalid_input', '所选文本模型未配置或不可用，请到设置里检查');
    }
    const result = await assignFormulaLineShots(getDb(), projectId, id, {
      scriptsSessionId: body.scriptsSessionId,
      scriptKey: body.scriptKey,
      platform: body.platform,
      model,
      signal: request.signal,
      lineIds: Array.isArray(body.lineIds) ? body.lineIds.filter((value): value is string => typeof value === 'string') : undefined,
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_line_shots_failed', '新句配镜未完成');
  }
}
