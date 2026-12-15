import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { readFormulaScriptReadiness, selectOnlyReadyScripts } from '@/lib/live-mixcut/formula/script-readiness';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 逐条脚本可生成状态（工单 06）。
 *
 * GET 用 `key` 重复传入即时勾选，不传时读已保存选择；只读，不启动制作。
 * POST 只做「只选可生成的 N 条」，调整勾选但不创建任务。
 */
export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const keys = request.nextUrl.searchParams.getAll('key').filter(Boolean);
    // `voice=1` 表示界面已经选了配音音色（可能还没保存），就绪判断按界面当前选择算。
    const voiceSelected = request.nextUrl.searchParams.get('voice') === '1';
    // `platform` 表示界面当前统一平台（可能还没保存），空值明确表示尚未选择。
    const platformSelected = request.nextUrl.searchParams.has('platform')
      ? request.nextUrl.searchParams.get('platform') : undefined;
    return NextResponse.json(readFormulaScriptReadiness(getDb(), projectId, id,
      keys.length ? keys : undefined, { voiceSelected, platformSelected }),
      { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_readiness_failed', '无法读取脚本可生成状态');
  }
}

export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || body.action !== 'only_ready') throw new BatchDomainError('invalid_input', '不支持的操作');
    if (!Array.isArray(body.selected) || body.selected.some(key => typeof key !== 'string' || !key)) {
      throw new BatchDomainError('invalid_input', '勾选格式不正确');
    }
    if (typeof body.scriptsSessionId !== 'string' || !body.scriptsSessionId) {
      throw new BatchDomainError('invalid_input', '缺少脚本修订');
    }
    const result = await selectOnlyReadyScripts(getDb(), projectId, id, {
      expectedInputRevision: Number(body.expectedInputRevision),
      expectedSettingsRevision: Number(body.expectedSettingsRevision),
      scriptsSessionId: body.scriptsSessionId,
      selected: body.selected as string[],
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_only_ready_failed', '没有可一键保留的脚本');
  }
}
