import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import { setViralTemplateEntryDisabled } from '@/lib/live-mixcut/viral/templates';
import {
  VIRAL_TEMPLATE_JSON_LIMIT_BYTES,
  VIRAL_TEMPLATE_NO_STORE_HEADERS,
  readViralTemplateBody,
  viralTemplateErrorResponse,
} from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 停用/启用单条模板：body = { disabled: boolean }。 */
export async function PATCH(request: NextRequest, route: { params: Promise<{ entryId: string }> }) {
  try {
    await assertBatchApiReady();
    const { entryId } = await route.params;
    let body: unknown;
    try {
      body = JSON.parse((await readViralTemplateBody(request, VIRAL_TEMPLATE_JSON_LIMIT_BYTES)).toString('utf8'));
    } catch {
      return NextResponse.json(
        { error: 'viral_template_invalid_request', message: '停用请求格式不正确' },
        { status: 400, headers: VIRAL_TEMPLATE_NO_STORE_HEADERS },
      );
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || typeof (body as { disabled?: unknown }).disabled !== 'boolean') {
      return NextResponse.json(
        { error: 'viral_template_invalid_request', message: '停用请求格式不正确' },
        { status: 400, headers: VIRAL_TEMPLATE_NO_STORE_HEADERS },
      );
    }
    const entry = setViralTemplateEntryDisabled(getDb(), entryId, (body as { disabled: boolean }).disabled);
    return NextResponse.json({ entry }, { headers: VIRAL_TEMPLATE_NO_STORE_HEADERS });
  } catch (error) {
    return viralTemplateErrorResponse(error, 'viral_template_update_failed', '模板停用失败');
  }
}
