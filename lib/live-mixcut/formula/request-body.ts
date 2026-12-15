import { BatchDomainError } from '../errors.ts';

/** 流式读取并限制上传/JSON 请求体；不依赖 content-length 单独判断，避免分块绕过。 */
export async function readBoundedFormulaBody(request: Pick<Request, 'headers' | 'body'>, options: {
  limit: number;
  tooLargeMessage: string;
  emptyMessage: string;
}): Promise<Buffer> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > options.limit) {
    throw new BatchDomainError('invalid_input', options.tooLargeMessage);
  }
  const reader = request.body?.getReader();
  if (!reader) throw new BatchDomainError('invalid_input', options.emptyMessage);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > options.limit) {
        await reader.cancel();
        throw new BatchDomainError('invalid_input', options.tooLargeMessage);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}
