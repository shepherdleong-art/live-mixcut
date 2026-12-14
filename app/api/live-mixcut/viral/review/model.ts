import { BatchDomainError } from '@/lib/live-mixcut/errors';
import { resolveTextJsonModel } from '@/lib/media-core/adapters/text-json';

export async function resolveReviewModel(providerId: unknown, projectId: string, batchId: string) {
  if (typeof providerId !== 'string' || !providerId) {
    throw new BatchDomainError('invalid_input', '请先选「AI 模型」');
  }
  try {
    return await resolveTextJsonModel(providerId, { projectId, refType: 'viral_review', refId: batchId });
  } catch {
    throw new BatchDomainError('invalid_input', '所选文本模型未配置或不可用，请到设置里检查');
  }
}
