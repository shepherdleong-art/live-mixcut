/**
 * 爆文脚本相关 API 的公共请求处理：项目/批次参数和 JSON 正文读取。
 *
 * 只给 `app/api/live-mixcut/viral/**` 用；模板库路由有自己的 `app/api/viral-templates/http.ts`，
 * 两边不互相 import（模板库不依赖批次，爆文脚本接口依赖批次）。
 */
import type { NextRequest } from 'next/server';
import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { batchProjectIdFromRequest } from '../batches/response';

/** 统一从 query 读 projectId；缺失时按批量领域错误返回。 */
export function viralProjectId(request: NextRequest): string {
  const projectId = batchProjectIdFromRequest(request);
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
  return projectId;
}

/** 统一从 query 读 batchId；缺失时按批量领域错误返回。 */
export function viralBatchId(request: NextRequest): string {
  const batchId = request.nextUrl.searchParams.get('batchId');
  if (!batchId) throw new BatchDomainError('invalid_input', '缺少批次');
  return batchId;
}

/** 从请求体里读 batchId（部分对照接口把批次放在 body 里）。 */
export function viralBatchIdFromValue(value: unknown, message = '缺少批次'): string {
  if (typeof value !== 'string' || !value) throw new BatchDomainError('invalid_input', message);
  return value;
}

/** 读取 JSON 对象正文并执行体积上限；超过上限立即中止，不把无限正文读进内存。 */
export async function readViralBody(
  request: NextRequest,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new BatchDomainError('invalid_input', `请求内容超过 ${Math.ceil(maxBytes / 1024)} KiB`);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new BatchDomainError('invalid_input', '请求内容为空');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new BatchDomainError('invalid_input', `请求内容超过 ${Math.ceil(maxBytes / 1024)} KiB`);
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body as Record<string, unknown>;
  } catch {
    throw new BatchDomainError('invalid_input', '请求内容不是有效 JSON 对象');
  }
}
