import { NextRequest } from 'next/server';
import { BatchDomainError } from '@/lib/live-mixcut/errors';

export async function readMaterialFolderBody(request: NextRequest): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) throw new BatchDomainError('invalid_input', '请求内容为空');
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 64 * 1024) {
        await reader.cancel();
        throw new BatchDomainError('invalid_input', '用途保存请求超过 64 KiB');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new BatchDomainError('invalid_input', '用途保存请求格式无效');
  }
}

export function materialFolderProjectId(request: NextRequest): string {
  const projectId = request.nextUrl.searchParams.get('projectId');
  if (!projectId) throw new BatchDomainError('invalid_input', '缺少项目');
  return projectId;
}
