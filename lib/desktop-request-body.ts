import path from 'node:path';
import type { NextRequest } from 'next/server';
import { BatchDomainError } from './live-mixcut/errors.ts';

/** 桌面回环请求体超过上限；HTTP 层映射 413。 */
export class BodyTooLargeError extends Error {}

/**
 * 读取受桌面密钥保护的回环请求体，并在读取过程中执行字节上限。
 * 不依赖 content-length 单独判断，避免分块请求绕过。
 */
export async function readBoundedDesktopJson(request: NextRequest, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new BodyTooLargeError('请求体过大');
  }
  if (!request.body) throw new BatchDomainError('invalid_input', '请求体格式不正确');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new BodyTooLargeError('请求体过大');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new BatchDomainError('invalid_input', '请求体必须是有效的 JSON');
  }
}

/** 桌面主进程只能提交原生选择得到的绝对路径。 */
export function parseDesktopAbsolutePath(value: unknown, label = '原片路径'): string {
  if (typeof value !== 'string') throw new BatchDomainError('invalid_input', `${label}必须是字符串`);
  if (!value.trim()) throw new BatchDomainError('invalid_input', `${label}不能为空`);
  if (value.includes('\0')) throw new BatchDomainError('invalid_input', `${label}不能包含 NUL 字符`);
  if (!path.isAbsolute(value)) throw new BatchDomainError('invalid_input', '必须使用原生选择得到的绝对路径');
  const resolved = path.resolve(value);
  if (!path.basename(resolved)) throw new BatchDomainError('invalid_input', '必须使用原生选择得到的绝对路径');
  return resolved;
}
