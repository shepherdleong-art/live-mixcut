import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertBatchApiReady } from '@/lib/live-mixcut/runtime-readiness';
import {
  getViralTemplateLibraryOverview,
  importViralTemplateLibrary,
} from '@/lib/live-mixcut/viral/templates';
import {
  VIRAL_TEMPLATE_NO_STORE_HEADERS,
  VIRAL_TEMPLATE_UPLOAD_LIMIT_BYTES,
  readViralTemplateBody,
  viralTemplateErrorResponse,
} from './http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 当前模板库：版本、导入报告、状态计数、类目清单与历史版本。 */
export async function GET() {
  try {
    await assertBatchApiReady();
    return NextResponse.json(getViralTemplateLibraryOverview(getDb()), {
      headers: VIRAL_TEMPLATE_NO_STORE_HEADERS,
    });
  } catch (error) {
    return viralTemplateErrorResponse(error, 'viral_template_read_failed', '无法读取爆文模板库');
  }
}

/**
 * 导入模板表：文件内容直接作为请求正文（不是 multipart），
 * 文件名放 ?filename=。每次成功导入生成新版本并切到新版本。
 */
export async function POST(request: NextRequest) {
  try {
    await assertBatchApiReady();
    const bytes = await readViralTemplateBody(request, VIRAL_TEMPLATE_UPLOAD_LIMIT_BYTES);
    const filename = request.nextUrl.searchParams.get('filename') ?? '爆文模板.xlsx';
    const result = await importViralTemplateLibrary(getDb(), { bytes, filename });
    const overview = getViralTemplateLibraryOverview(getDb());
    return NextResponse.json({
      imported: true,
      revision: result.library.revision,
      report: result.library.report,
      counts: result.counts,
      overview,
    }, { status: 201, headers: VIRAL_TEMPLATE_NO_STORE_HEADERS });
  } catch (error) {
    return viralTemplateErrorResponse(error, 'viral_template_import_failed', '模板表导入失败，请检查文件格式与表头');
  }
}
