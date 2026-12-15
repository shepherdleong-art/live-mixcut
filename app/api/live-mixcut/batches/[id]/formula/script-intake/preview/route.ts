import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { assertFormulaApiReady } from '@/lib/live-mixcut/formula/runtime-readiness';
import { readFormulaInputs } from '@/lib/live-mixcut/formula/import-store';
import {
  previewFormulaScriptIntake,
  type FormulaScriptIntakePreview,
  type FormulaScriptPreviewSelectionInput,
} from '@/lib/live-mixcut/formula/script-intake-preview';
import { FORMULA_WORKBOOK_LIMITS } from '@/lib/live-mixcut/formula/workbook-budget';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { BATCH_NO_STORE_HEADERS, batchRouteErrorResponse } from '../../../../response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function readBoundedBody(request: NextRequest, limit: number): Promise<Buffer> {
  if (Number(request.headers.get('content-length')) > limit) {
    throw new BatchDomainError('invalid_input', '上传内容超过大小限制');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new BatchDomainError('invalid_input', '上传内容为空');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new BatchDomainError('invalid_input', '上传内容超过大小限制');
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

async function context(request: NextRequest, params: Promise<{ id: string }>): Promise<void> {
  const { id } = await params;
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
  await assertFormulaApiReady();
  const db = getDb();
  readFormulaInputs(db, projectId, id);
}

function readSelection(searchParams: URLSearchParams): FormulaScriptPreviewSelectionInput | undefined {
  const keys = ['sheetId', 'headerRow', 'titleColumn', 'bodyColumn'] as const;
  const present = keys.filter(key => searchParams.has(key));
  if (!present.length) return undefined;
  if (present.length !== keys.length) {
    throw new BatchDomainError('invalid_input', '请同时选择工作表、表头行、标题列和文案列');
  }
  const readPositiveInteger = (key: string): number => {
    const raw = searchParams.get(key);
    if (!raw || !/^[1-9][0-9]*$/.test(raw)) {
      throw new BatchDomainError('invalid_input', '工作表、表头行和列须为正整数');
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) {
      throw new BatchDomainError('invalid_input', '工作表、表头行和列须为正整数');
    }
    return value;
  };
  return {
    sheetId: readPositiveInteger('sheetId'),
    headerRow: readPositiveInteger('headerRow'),
    titleColumn: readPositiveInteger('titleColumn'),
    bodyColumn: readPositiveInteger('bodyColumn'),
  };
}

export async function POST(request: NextRequest, route: { params: Promise<{ id: string }> }) {
  try {
    await context(request, route.params);
    const selection = readSelection(request.nextUrl.searchParams);
    const bytes = await readBoundedBody(request, FORMULA_WORKBOOK_LIMITS.bytes);
    let preview: FormulaScriptIntakePreview;
    try {
      preview = await previewFormulaScriptIntake(bytes, selection);
    } catch (error) {
      throw new BatchDomainError('invalid_input', error instanceof Error ? error.message : '无法读取工作簿');
    }
    return NextResponse.json(preview, { headers: BATCH_NO_STORE_HEADERS });
  } catch (error) {
    return batchRouteErrorResponse(error, 'formula_script_preview_failed', '无法读取脚本表预览');
  }
}
