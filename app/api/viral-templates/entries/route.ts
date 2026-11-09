import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import type { ViralTemplateStatus } from '@/lib/live-mixcut/viral/template-import';
import { listViralTemplateEntries } from '@/lib/live-mixcut/viral/templates';
import { VIRAL_TEMPLATE_NO_STORE_HEADERS, viralTemplateErrorResponse } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES = new Set(['usable', 'unusable', 'needs_check']);

/** 列表：按类目/子类目筛选、搜索（编号/名称/标题/参考文案）、分页；默认当前版本。 */
export async function GET(request: NextRequest) {
  try {
    await assertBatchApiReady();
    const query = request.nextUrl.searchParams;
    const status = query.get('status') ?? 'all';
    if (status !== 'all' && !STATUSES.has(status)) {
      return NextResponse.json(
        { error: 'viral_template_invalid_query', message: '模板状态筛选无效' },
        { status: 400, headers: VIRAL_TEMPLATE_NO_STORE_HEADERS },
      );
    }
    const result = listViralTemplateEntries(getDb(), {
      libraryId: query.get('libraryId') ?? undefined,
      category: query.get('category') ?? undefined,
      subCategory: query.get('subCategory') ?? undefined,
      q: query.get('q') ?? undefined,
      status: status as ViralTemplateStatus | 'all',
      disabled: (query.get('disabled') as 'all' | 'enabled' | 'disabled' | null) ?? 'all',
      page: Number(query.get('page') ?? 1),
      pageSize: Number(query.get('pageSize') ?? 50),
    });
    return NextResponse.json(result, { headers: VIRAL_TEMPLATE_NO_STORE_HEADERS });
  } catch (error) {
    return viralTemplateErrorResponse(error, 'viral_template_list_failed', '无法读取模板列表');
  }
}
