import type Database from 'better-sqlite3';
import { analysisClock } from './analysis-clock.ts';
import { recheckFormulaCandidateCached } from './candidate-cache.ts';
import { BatchDomainError } from '../errors.ts';
import { ensurePreviewProxyForAnalysis, waitForAnalysisProxy } from '../preview-proxy/queue.ts';
import { getPreviewProxyRow, isDirectlyPlayable, isProxyReadable, updatePreviewProxyRow, validateAnalysisProxy } from '../preview-proxy/store.ts';
import { listAssetSources, resolveSourceFilePath } from '../media-catalog.ts';
import type { FormulaVerifiedCandidate } from './candidate-media.ts';

export function waitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', onAbort);
    const onAbort = () => { cleanup(); reject(signal.reason ?? new Error('aborted')); };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
    if (signal.aborted) onAbort();
  });
}

export type AnalysisInput = Awaited<ReturnType<typeof prepareAnalysisInput>>;

export async function prepareAnalysisInput(db: Database.Database, projectId: string, batchId: string,
  candidate: FormulaVerifiedCandidate, signal: AbortSignal,
  hooks?: { disabled(): void; waiting(delta: number): void }) {
  const { assetId, contentFingerprint } = candidate;
  const check = () => recheckFormulaCandidateCached(db, projectId, candidate);
  check();
  const source = listAssetSources(db, assetId).find(row => row.id === candidate.sourceId);
  if (!source) throw new BatchDomainError('invalid_input', '原片来源已变更，请重新链接后重试');
  const filePath = resolveSourceFilePath(candidate.location);
  if (isDirectlyPlayable(candidate.media, filePath)) {
    return { filePath, check, clock: null, evidence: { method: 'direct/1', sourceId: candidate.sourceId } };
  }
  let row = getPreviewProxyRow(db, projectId, assetId);
  if (!row || row.status === 'pending' || row.status === 'generating') {
    if (!ensurePreviewProxyForAnalysis(db, projectId, batchId, assetId, source, contentFingerprint)) {
      hooks?.disabled();
      throw new BatchDomainError('invalid_input', '缺少分析代理，请开启批次预览代理后重试');
    }
    hooks?.waiting(1);
    try {
      await waitWithSignal(waitForAnalysisProxy(db, assetId), signal);
      signal.throwIfAborted();
    } finally { hooks?.waiting(-1); }
    row = getPreviewProxyRow(db, projectId, assetId);
  }
  if (!row || row.status !== 'ready') {
    throw new BatchDomainError('invalid_input', '代理准备失败，请单条重试。' + (row?.failureReason ?? ''));
  }
  const proxy = row;
  let clock;
  try {
    await validateAnalysisProxy(proxy, source, contentFingerprint, candidate.media, signal);
    clock = await analysisClock(filePath, proxy.proxyPath, signal).catch(() => {
      signal.throwIfAborted();
      throw new BatchDomainError('invalid_input', '代理时间映射缺少可靠证据，请重新准备该条代理后重试');
    });
  } catch (error) {
    signal.throwIfAborted();
    const current = getPreviewProxyRow(db, projectId, assetId);
    if (current?.status === 'ready' && current.id === proxy.id && current.updatedAt === proxy.updatedAt
      && current.mediaJson === proxy.mediaJson && current.proxyPath === proxy.proxyPath) {
      updatePreviewProxyRow(db, proxy.id, { status: 'failed', failureReason: error instanceof BatchDomainError ? error.message : '代理已失效，请重新准备该条代理' });
    }
    throw error;
  }
  const evidence = { ...clock.evidence, sourceId: candidate.sourceId, proxyId: proxy.id,
    profile: proxy.profileVersion, identity: JSON.parse(proxy.mediaJson).proxyIdentity };
  return { filePath: proxy.proxyPath, clock, evidence, check: () => {
    check();
    const current = getPreviewProxyRow(db, projectId, assetId);
    if (!current || current.id !== proxy.id || current.profileVersion !== proxy.profileVersion || current.sourceId !== candidate.sourceId
      || current.contentFingerprint !== contentFingerprint || current.proxyPath !== proxy.proxyPath
      || current.mediaJson !== proxy.mediaJson || !isProxyReadable(current)) {
      throw new BatchDomainError('invalid_input', '分析代理已变化，请重新准备该条后重试');
    }
  } };
}
