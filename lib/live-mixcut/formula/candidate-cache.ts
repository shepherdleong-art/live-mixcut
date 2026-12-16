/**
 * 一次批量里同一份素材只核验一次：300 条成片会反复用到同样的原片，
 * 每条都重新做「两次全文件哈希 + ffprobe」既慢又没必要。
 *
 * 只缓存到进程内，按数据库连接隔离；内容变化或提交前复核失败时立即作废，
 * 下次重试重新核验，绝不拿旧的核验结果当新的文件身份。
 */
import type Database from 'better-sqlite3';
import { verifyFormulaCandidate, recheckFormulaCandidate,
  type FormulaCandidateSource, type FormulaVerifiedCandidate, type VerifyFormulaCandidateOptions } from './candidate-media.ts';

const caches = new WeakMap<Database.Database, Map<string, Promise<FormulaVerifiedCandidate | null>>>();

function cacheFor(db: Database.Database): Map<string, Promise<FormulaVerifiedCandidate | null>> {
  let cache = caches.get(db);
  if (!cache) { cache = new Map(); caches.set(db, cache); }
  return cache;
}

/** fast 与 strict 分开缓存：严格调用绝不能复用快速路径的结论，反之亦然。 */
function key(projectId: string, assetId: string, contentFingerprint: string, fast: boolean): string {
  return `${projectId}\u0000${assetId}\u0000${contentFingerprint}\u0000${fast ? 'fast' : 'strict'}`;
}

export function verifyFormulaCandidateCached(db: Database.Database, projectId: string, assetId: string,
  contentFingerprint: string, sources: FormulaCandidateSource[], signal: AbortSignal,
  options: VerifyFormulaCandidateOptions = {}): Promise<FormulaVerifiedCandidate | null> {
  const cache = cacheFor(db);
  const cacheKey = key(projectId, assetId, contentFingerprint, options.fast === true);
  const existing = cache.get(cacheKey);
  if (existing && options.fast) {
    return existing.then(candidate => {
      if (!candidate) return null;
      try {
        recheckFormulaCandidate(db, projectId, candidate);
        return candidate;
      } catch {
        // 重新链接仍可保留素材身份。用本次请求的来源重验，不让旧路径挡住首次重试。
        if (cache.get(cacheKey) === existing) cache.delete(cacheKey);
        return verifyFormulaCandidateCached(db, projectId, assetId, contentFingerprint, sources, signal, options);
      }
    });
  }
  if (existing) return existing;
  const pending = verifyFormulaCandidate(db, projectId, assetId, contentFingerprint, sources, signal, options)
    .then(candidate => {
      // 核验不过的文件不作长期缓存：补回原片后重试能重新核验。
      if (!candidate) cache.delete(cacheKey);
      return candidate;
    })
    .catch(error => { cache.delete(cacheKey); throw error; });
  cache.set(cacheKey, pending);
  return pending;
}

export function recheckFormulaCandidateCached(db: Database.Database, projectId: string, candidate: FormulaVerifiedCandidate): void {
  try {
    recheckFormulaCandidate(db, projectId, candidate);
  } catch (error) {
    // 两种核验模式的结果都要作废，避免下一次重试复用旧身份。
    cacheFor(db).delete(key(projectId, candidate.assetId, candidate.contentFingerprint, true));
    cacheFor(db).delete(key(projectId, candidate.assetId, candidate.contentFingerprint, false));
    throw error;
  }
}
