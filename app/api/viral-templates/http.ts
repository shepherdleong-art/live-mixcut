import { NextResponse } from 'next/server';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { FORMULA_WORKBOOK_LIMITS } from '@/lib/live-mixcut/formula/workbook-budget';
import { batchErrorResponse } from '@/lib/live-mixcut/http-errors';

/** 模板库 API 共用：响应禁止缓存、上传体积受限、错误按批量领域错误码映射。 */
export const VIRAL_TEMPLATE_NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

export const VIRAL_TEMPLATE_UPLOAD_LIMIT_BYTES = FORMULA_WORKBOOK_LIMITS.bytes;
export const VIRAL_TEMPLATE_JSON_LIMIT_BYTES = 64 * 1024;

/** 读取请求正文并执行上限；超过上限立即中止，不把无限正文读进内存。 */
export async function readViralTemplateBody(request: Request, limit: number): Promise<Buffer> {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > limit) {
    throw new BatchDomainError('invalid_input', '上传内容超过大小限制');
  }
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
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

/** 读取 JSON 对象正文并执行体积上限；格式不对时抛领域错误，由路由统一映射。 */
export async function readViralTemplateJsonBody(request: Request): Promise<Record<string, unknown>> {
  const bytes = await readViralTemplateBody(request, VIRAL_TEMPLATE_JSON_LIMIT_BYTES);
  try {
    const body = JSON.parse(bytes.toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body as Record<string, unknown>;
  } catch {
    throw new BatchDomainError('invalid_input', '请求内容不是有效 JSON 对象');
  }
}

export function viralTemplateErrorResponse(
  error: unknown,
  fallbackError: string,
  fallbackMessage: string,
): NextResponse {
  const mapped = batchErrorResponse(error, { error: fallbackError, message: fallbackMessage });
  return NextResponse.json(mapped.body, { status: mapped.status, headers: VIRAL_TEMPLATE_NO_STORE_HEADERS });
}
