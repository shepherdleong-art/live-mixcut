import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import {
  confirmFormulaDraftSession,
  readFormulaScriptLineMap,
  rewriteFormulaScriptFullText,
  saveFormulaScriptTitle,
} from '@/lib/live-mixcut/formula/script-rewrite';
import { readFormulaInputs } from '@/lib/live-mixcut/formula/import-store';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function body(request: NextRequest): Promise<Record<string, unknown>> {
  const value = await request.json().catch(() => null);
  if (!value || typeof value !== 'object') throw new BatchDomainError('invalid_input', '请求内容格式不正确');
  return value as Record<string, unknown>;
}

/** 读取逐行镜头映射；没有保存过时按已确认脚本还原，供审稿页显示待配镜行。 */
export async function GET(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    const scriptKey = request.nextUrl.searchParams.get('scriptKey');
    if (!projectId || !scriptKey) throw new BatchDomainError('invalid_input', '缺少项目或脚本');
    await assertFormulaApiReady();
    const inputs = readFormulaInputs(getDb(), projectId, id);
    const draft = inputs.scripts
      ? inputs.drafts.find(item => item.kind === 'scripts' && item.baseRevision === inputs.revision
        && item.preview.revisionOf === inputs.scripts!.sessionId)
      : undefined;
    const sessionId = draft?.id ?? inputs.scripts?.sessionId;
    if (!sessionId) throw new BatchDomainError('not_found', '还没有确认的脚本表');
    return NextResponse.json(readFormulaScriptLineMap(getDb(), projectId, id, sessionId, scriptKey),
      { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_line_map_failed', '无法读取逐行镜头');
  }
}

/**
 * 保存整篇改稿。只改当前脚本修订，不启动制作；晚到的旧版本保存会被拒绝。
 */
export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await route.params;
    const projectId = request.nextUrl.searchParams.get('projectId');
    if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
    await assertFormulaApiReady();
    const input = await body(request);
    if (input.action === 'confirm') {
      if (typeof input.sessionId !== 'string' || !input.sessionId) throw new BatchDomainError('invalid_input', '缺少脚本修订');
      const receipt = await confirmFormulaDraftSession(getDb(), projectId, id, input.sessionId, {
        expectedRevision: Number(input.expectedRevision),
        expectedDraftRevision: Number(input.expectedDraftRevision),
        excludedKeys: Array.isArray(input.excludedKeys) ? input.excludedKeys as string[] : [],
      });
      return NextResponse.json(receipt, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (input.action === 'title') {
      if (typeof input.scriptsSessionId !== 'string' || typeof input.scriptKey !== 'string'
        || !Object.hasOwn(input, 'title')) {
        throw new BatchDomainError('invalid_input', '缺少脚本修订、脚本或标题');
      }
      const result = await saveFormulaScriptTitle(getDb(), projectId, id, {
        scriptsSessionId: input.scriptsSessionId,
        scriptKey: input.scriptKey,
        title: input.title,
        expectedRevision: Number(input.expectedRevision),
        expectedDraftRevision: Number(input.expectedDraftRevision),
      });
      return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
    }
    if (typeof input.scriptsSessionId !== 'string' || typeof input.scriptKey !== 'string' || typeof input.text !== 'string') {
      throw new BatchDomainError('invalid_input', '缺少脚本修订、脚本或全文');
    }
    const result = await rewriteFormulaScriptFullText(getDb(), projectId, id, {
      scriptsSessionId: input.scriptsSessionId,
      scriptKey: input.scriptKey,
      text: input.text,
      expectedRevision: Number(input.expectedRevision),
      expectedDraftRevision: Number(input.expectedDraftRevision),
    });
    return NextResponse.json(result, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_rewrite_failed', '改稿未保存');
  }
}
