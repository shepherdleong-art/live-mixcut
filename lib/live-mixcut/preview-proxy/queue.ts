import type Database from 'better-sqlite3';
import fs from 'node:fs';
import {
  choosePreviewSource,
  getBatchPreviewMode,
  getPreviewProxyRow,
  listBatchPreviewAssets,
  isProxyReadable,
  updatePreviewProxyRow,
  upsertPreviewProxyRow,
  type PreviewProxyRow,
} from './store.ts';
import { prepareAssetPreviewProxy, type GenerateProxyOptions } from './generate.ts';
import { listAssetSources, resolveSourceFilePath } from '../media-catalog.ts';
import { assetFingerprintDigest } from '../fingerprint-format.ts';
import { writeLog } from '../../logger.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import { mediaWorkPools, withMediaLane } from '../../media-core/media-work-pool.ts';
import { notifyPreviewProxySettled } from '../formula/preparation-wake.ts';

/**
 * 预览代理后台队列。
 *
 * - 逐条准备代理，未开始的素材留在待处理队列，方便随时调整顺序；
 * - 用户点开尚在排队的素材时把它提到队首（已开始的任务不会被打断）；
 * - 同一素材只排一次；同一原片在多个批次同时排队时只生成一份文件，
 *   其他批次读到同一份登记和成品；
 * - 某条失败只标记该条原因，队列继续处理其余素材。
 */

type QueuedItem = { projectId: string; assetId: string };
type ActiveItem = QueuedItem & { target: string; progressPercent: number | null };

/** 已开始的生成顺序；验收用它确认被点开的素材确实先处理。 */
const startedOrder = new WeakMap<Database.Database, string[]>();

interface QueueState {
  db: Database.Database;
  active: Map<string, ActiveItem>;
  pending: Array<QueuedItem & { batchIds: Set<string>; manual: boolean }>;
  resumedBatches: Set<string>;
  completions?: Map<string, { promise: Promise<void>; resolve: () => void }>;
  options: GenerateProxyOptions;
  /** 测试用闸门：设置后队列停在队首，直到放行。 */
  gate: Promise<void> | null;
  waitingForGate: boolean;
}

// Next.js 各路由可以来自不同 bundle；同一数据库连接必须共用同一条队列。
const shared = globalThis as typeof globalThis & { liveMixcutPreviewQueues?: WeakMap<Database.Database, QueueState> };
const states = shared.liveMixcutPreviewQueues ??= new WeakMap<Database.Database, QueueState>();

function stateFor(db: Database.Database): QueueState {
  let state = states.get(db);
  if (!state) {
    state = { db, active: new Map(), pending: [], resumedBatches: new Set(), options: {}, gate: null, waitingForGate: false };
    states.set(db, state);
  }
  return state;
}

function sameItem(left: QueuedItem, right: QueuedItem): boolean {
  return left.projectId === right.projectId && left.assetId === right.assetId;
}

/** 当前队列快照（不含正在生成的条目）。 */
export function pendingPreviewProxyItems(db: Database.Database): QueuedItem[] {
  return stateFor(db).pending.map(({ projectId, assetId }) => ({ projectId, assetId }));
}

/** 本轮队列实际开始生成的素材顺序（按开始时间）。 */
export function previewProxyStartedOrder(db: Database.Database): string[] {
  return [...(startedOrder.get(db) ?? [])];
}

export function isPreviewProxyGenerating(db: Database.Database, projectId: string, assetId: string): boolean {
  return stateFor(db).active.get(assetId)?.projectId === projectId;
}

export function readPreviewProxyProgress(db: Database.Database, projectId: string, assetId: string): number | null {
  const active = stateFor(db).active.get(assetId);
  return active?.projectId === projectId ? active.progressPercent : null;
}

export function isPreviewProxyQueueBusy(db: Database.Database): boolean {
  const state = stateFor(db);
  return state.active.size > 0 || state.waitingForGate;
}

/**
 * 把一条素材加入队列。`front=true` 时插到队首（用户点开正在排队的素材）。
 * 已在队列中的条目只调整位置，不重复排队。
 */
export function enqueuePreviewProxy(
  db: Database.Database,
  projectId: string,
  assetId: string,
  options: { front?: boolean; batchId?: string; generate?: GenerateProxyOptions } = {},
): void {
  const state = stateFor(db);
  if (options.generate) state.options = { ...state.options, ...options.generate };
  const item = { projectId, assetId };
  // 正在生成的条目不在 pending 里，也不能被再次排队（否则会重复编码）。
  if (state.active.has(assetId)) return;
  const existing = state.pending.findIndex(candidate => sameItem(candidate, item));
  const queued = existing < 0 ? { ...item, batchIds: new Set<string>(), manual: false } : state.pending[existing];
  if (options.batchId) queued.batchIds.add(options.batchId);
  else queued.manual = true;
  if (existing >= 0) {
    if (!options.front) return;
    state.pending.splice(existing, 1);
  }
  if (options.front) state.pending.unshift(queued);
  else state.pending.push(queued);
}

// 分析只加入现有队列，不改批次开关，也不自动重试失败项。
export function ensurePreviewProxyForAnalysis(
  db: Database.Database, projectId: string, batchId: string, assetId: string,
  source: ReturnType<typeof listAssetSources>[number], contentFingerprint: string,
): boolean {
  if (getBatchPreviewMode(db, projectId, batchId)?.mode !== 'enabled') return false;
  if (!isPreviewProxyGenerating(db, projectId, assetId)
    && !stateFor(db).pending.some(item => sameItem(item, { projectId, assetId }))) {
    upsertPreviewProxyRow(db, { projectId, assetId, contentFingerprint, source,
      fingerprint: assetFingerprintDigest(contentFingerprint) });
  }
  enqueuePreviewProxy(db, projectId, assetId, { batchId });
  kickPreviewProxyQueue(db);
  return true;
}

// 完成、跳过或取消均唤醒等待者，由调用方复核登记状态。停止分析不取消共享编码。
export function waitForAnalysisProxy(db: Database.Database, assetId: string): Promise<void> {
  const state = stateFor(db);
  if (!state.active.has(assetId) && !state.pending.some(item => item.assetId === assetId)) return Promise.resolve();
  const completions = state.completions ??= new Map();
  const existing = completions.get(assetId);
  if (existing) return existing.promise;
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  completions.set(assetId, { promise, resolve });
  return promise;
}

function notifyCompletion(state: QueueState, assetId: string, projectId: string) {
  state.completions?.get(assetId)?.resolve();
  state.completions?.delete(assetId);
  notifyPreviewProxySettled(state.db, projectId, assetId);
}

/** 调整已排队的条目，不改变哪一批请求了它。 */
export function prioritizePreviewProxy(db: Database.Database, projectId: string, assetId: string): boolean {
  const pending = stateFor(db).pending;
  const index = pending.findIndex(item => sameItem(item, { projectId, assetId }));
  if (index < 0) return false;
  const [item] = pending.splice(index, 1);
  pending.unshift(item);
  return true;
}

export interface OutputPreviewProxyStatus {
  assetId: string;
  status: 'ready' | 'direct' | 'pending' | 'generating' | 'failed' | 'skipped' | 'offline';
  progressPercent: number | null;
  reason: string | null;
}

function sourceOnline(db: Database.Database, assetId: string): boolean {
  for (const source of listAssetSources(db, assetId)) {
    try {
      const stat = fs.lstatSync(resolveSourceFilePath(source.locationJson));
      if (stat.isFile() && !stat.isSymbolicLink()) return true;
    } catch {
      // try the next registered source
    }
  }
  return false;
}

/**
 * 点开当前成片时，把本片实际用到的素材插到代理队列前面。
 * 已能播放、免转码、正在进行和明确失败的条目都复用现状，不重复排队或自动重试。
 */
export function prioritizeOutputPreviewProxies(
  db: Database.Database,
  projectId: string,
  batchId: string,
  planId: string,
): { mode: 'enabled' | 'skipped' | null; items: OutputPreviewProxyStatus[] } {
  const setting = getBatchPreviewMode(db, projectId, batchId);
  if (setting?.mode !== 'enabled') return { mode: setting?.mode ?? null, items: [] };
  const row = db.prepare(`SELECT p.currentVersionId,o.arrangementJson
    FROM live_mixcut_output_plans p
    JOIN live_mixcut_output_versions o ON o.id=p.currentVersionId
    JOIN live_mixcut_production_versions v ON v.id=p.batchVersionId
    JOIN live_mixcut_productions b ON b.id=v.batchId
    WHERE p.id=? AND b.id=? AND b.projectId=? AND b.deletedAt IS NULL`).get(planId, batchId, projectId) as
    { arrangementJson: string } | undefined;
  if (!row) return { mode: 'enabled', items: [] };
  let clips: Array<Record<string, unknown>> = [];
  try {
    const arrangement = JSON.parse(row.arrangementJson) as { clips?: unknown };
    if (Array.isArray(arrangement.clips)) clips = arrangement.clips as Array<Record<string, unknown>>;
  } catch {
    return { mode: 'enabled', items: [] };
  }
  const assets = new Map<string, { assetId: string; contentFingerprint: string }>();
  for (const clip of clips) {
    if (typeof clip.assetId !== 'string' || typeof clip.contentFingerprint !== 'string') continue;
    assets.set(clip.assetId, { assetId: clip.assetId, contentFingerprint: clip.contentFingerprint });
  }
  const ordered = [...assets.values()].reverse();
  const items = new Map<string, OutputPreviewProxyStatus>();
  for (const asset of ordered) {
    const existing = getPreviewProxyRow(db, projectId, asset.assetId);
    if (existing && isProxyReadable(existing)) {
      items.set(asset.assetId, { assetId: asset.assetId, status: 'ready', progressPercent: null, reason: null });
      continue;
    }
    if (existing?.status === 'not_needed') {
      items.set(asset.assetId, { assetId: asset.assetId, status: 'direct', progressPercent: null, reason: null });
      continue;
    }
    if (existing?.status === 'failed') {
      items.set(asset.assetId, { assetId: asset.assetId, status: 'failed', progressPercent: null,
        reason: existing.failureReason ?? '预览代理生成失败，可在素材预览里单条重试' });
      continue;
    }
    if (isPreviewProxyGenerating(db, projectId, asset.assetId)) {
      items.set(asset.assetId, { assetId: asset.assetId, status: 'generating',
        progressPercent: readPreviewProxyProgress(db, projectId, asset.assetId), reason: null });
      continue;
    }
    if (!sourceOnline(db, asset.assetId)) {
      items.set(asset.assetId, { assetId: asset.assetId, status: 'offline', progressPercent: null,
        reason: '原片离线，且没有可读的预览代理；请重新链接原片' });
      continue;
    }
    const source = choosePreviewSource(listAssetSources(db, asset.assetId));
    if (!source) {
      items.set(asset.assetId, { assetId: asset.assetId, status: 'offline', progressPercent: null,
        reason: '素材没有可用的正式来源' });
      continue;
    }
    if (!existing) {
      upsertPreviewProxyRow(db, {
        projectId,
        assetId: asset.assetId,
        contentFingerprint: asset.contentFingerprint,
        source,
        fingerprint: assetFingerprintDigest(asset.contentFingerprint),
        prioritize: true,
      });
    } else {
      if (existing.status === 'ready') updatePreviewProxyRow(db, existing.id, { status: 'pending' });
      updatePreviewProxyRow(db, existing.id, { priorityAt: new Date().toISOString() });
      prioritizePreviewProxy(db, projectId, asset.assetId);
    }
    enqueuePreviewProxy(db, projectId, asset.assetId, { front: true, batchId });
    items.set(asset.assetId, { assetId: asset.assetId, status: 'pending', progressPercent: null, reason: null });
  }
  kickPreviewProxyQueue(db);
  return {
    mode: 'enabled',
    items: [...assets.keys()].map(assetId => items.get(assetId)!).filter(Boolean),
  };
}

/** 批次跳过时释放本批次的请求；其他批次和明确的单条生成继续排队。 */
export function cancelBatchPreviewProxies(db: Database.Database, projectId: string, batchId: string): void {
  const state = stateFor(db);
  state.pending = state.pending.filter(item => {
    if (item.projectId !== projectId) return true;
    item.batchIds.delete(batchId);
    const keep = item.manual || item.batchIds.size > 0;
    if (!keep) notifyCompletion(state, item.assetId, item.projectId);
    return keep;
  });
}

/** 打开已有批次时，在本次服务启动后恢复一次未完成任务。 */
export function resumeBatchPreviewProxies(db: Database.Database, projectId: string, batchId: string): void {
  const state = stateFor(db);
  if (state.resumedBatches.has(batchId) || getBatchPreviewMode(db, projectId, batchId)?.mode !== 'enabled') return;
  enqueueBatchPreviewProxies(db, projectId, batchId);
  kickPreviewProxyQueue(db);
}

export function enqueueImportedPreviewProxies(
  db: Database.Database, projectId: string, batchId: string, assetIds: string[],
): void {
  if (!assetIds.length || getBatchPreviewMode(db, projectId, batchId)?.mode !== 'enabled') return;
  enqueueBatchPreviewProxies(db, projectId, batchId, { assetIds: new Set(assetIds) });
  kickPreviewProxyQueue(db);
}

/**
 * 成片级导入的素材：只凭显式 assetId 排队，不看批次代理开关，也不要求在
 * 冻结池里有编号绑定（导入补镜不新建批次绑定）。不这样排，4K/HEVC 新素材在
 * 预览路由只能 503，剪辑师会以为导入失败。
 * 已就绪、免转码、生成中和明确失败的条目复用现状，失败项等单条重试。
 */
export function enqueueExplicitPreviewProxies(
  db: Database.Database, projectId: string, batchId: string, assetIds: readonly string[],
): number {
  const ids = [...new Set(assetIds.filter(assetId => typeof assetId === 'string' && assetId.trim()))];
  if (!ids.length) return 0;
  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id AS assetId, contentFingerprint FROM live_mixcut_assets
    WHERE projectId = ? AND id IN (${placeholders})`).all(projectId, ...ids) as Array<{ assetId: string; contentFingerprint: string }>;
  let added = 0;
  for (const asset of rows) {
    const row = getPreviewProxyRow(db, projectId, asset.assetId);
    if (isPreviewProxyGenerating(db, projectId, asset.assetId)) continue;
    if (row && (row.status === 'failed' || isProxyReadable(row) || row.status === 'not_needed')) continue;
    const source = choosePreviewSource(listAssetSources(db, asset.assetId));
    if (!source) continue;
    upsertPreviewProxyRow(db, {
      projectId,
      assetId: asset.assetId,
      contentFingerprint: asset.contentFingerprint,
      source,
      fingerprint: assetFingerprintDigest(asset.contentFingerprint),
    });
    enqueuePreviewProxy(db, projectId, asset.assetId, { batchId });
    added += 1;
  }
  if (added > 0) kickPreviewProxyQueue(db);
  return added;
}

/**
 * 按批次开关把已有和后来追加的素材补进队列。
 * 已就绪、可直接播放、已有失败记录的条目不重复排队；失败项等用户单条重试。
 */
export function enqueueBatchPreviewProxies(
  db: Database.Database,
  projectId: string,
  batchId: string,
  options: { assetIds?: Set<string> } = {},
): number {
  const assets = listBatchPreviewAssets(db, projectId, batchId);
  if (!options.assetIds) stateFor(db).resumedBatches.add(batchId);
  let added = 0;
  for (const asset of assets) {
    if (options.assetIds && !options.assetIds.has(asset.assetId)) continue;
    const row = getPreviewProxyRow(db, projectId, asset.assetId);
    if (isPreviewProxyGenerating(db, projectId, asset.assetId)) continue;
    if (row && (row.status === 'failed' || isProxyReadable(row) || row.status === 'not_needed')) continue;
    const sources = listAssetSources(db, asset.assetId);
    const source = choosePreviewSource(sources);
    if (!source) continue;
    const fingerprint = assetFingerprintDigest(asset.contentFingerprint);
    upsertPreviewProxyRow(db, {
      projectId,
      assetId: asset.assetId,
      contentFingerprint: asset.contentFingerprint,
      source,
      fingerprint,
    });
    enqueuePreviewProxy(db, projectId, asset.assetId, { batchId });
    added += 1;
  }
  return added;
}

async function generateQueuedProxy(state: QueueState, next: ActiveItem, row: PreviewProxyRow): Promise<void> {
  const order = startedOrder.get(state.db) ?? [];
  order.push(next.assetId);
  startedOrder.set(state.db, order);
  const controller = new AbortController();
  processLifecycle.requestControllers.add(controller);
  try {
    if (row.status === 'ready') {
      updatePreviewProxyRow(state.db, row.id, { status: 'pending', failureReason: null });
    }
    const signal = state.options.signal ? AbortSignal.any([state.options.signal, controller.signal]) : controller.signal;
    const result = await withMediaLane('proxy', () => prepareAssetPreviewProxy(state.db, next.projectId, next.assetId, {
      ...state.options,
      signal,
      onProgressPercent: percent => { next.progressPercent = percent; },
    }), signal);
    if (!result.ok && result.reason) {
      writeLog({ projectId: next.projectId, level: 'warn', message: `预览代理未生成：${result.reason}` });
    }
  } catch (error) {
    writeLog({ projectId: next.projectId, level: 'error',
      message: `预览代理队列处理失败：${error instanceof Error ? error.message : String(error)}` });
  } finally {
    processLifecycle.requestControllers.delete(controller);
    state.active.delete(next.assetId);
    notifyCompletion(state, next.assetId, next.projectId);
  }
}

/** 启动（或唤醒）队列；关闭窗口后仍在后台继续。 */
export function kickPreviewProxyQueue(db: Database.Database): void {
  const state = stateFor(db);
  if (processLifecycle.shuttingDown || state.waitingForGate || state.pending.length === 0) return;
  if (state.gate) {
    const gate = state.gate;
    state.waitingForGate = true;
    void gate.then(() => {
      if (state.gate !== gate) return;
      state.gate = null;
      state.waitingForGate = false;
      kickPreviewProxyQueue(db);
    });
    return;
  }

  const targets = new Set([...state.active.values()].map(item => item.target));
  for (let index = 0; index < state.pending.length && state.active.size < mediaWorkPools.proxy.limit;) {
    const next = state.pending[index];
    const row = getPreviewProxyRow(db, next.projectId, next.assetId);
    const target = process.platform === 'win32' ? row?.proxyPath.toLowerCase() : row?.proxyPath;
    if (target && targets.has(target)) {
      index += 1;
      continue;
    }
    state.pending.splice(index, 1);
    if (!row || !target || isProxyReadable(row) || row.status === 'not_needed') {
      notifyCompletion(state, next.assetId, next.projectId);
      continue;
    }
    const active = { projectId: next.projectId, assetId: next.assetId, target, progressPercent: null };
    state.active.set(next.assetId, active);
    targets.add(target);
    void generateQueuedProxy(state, active, row).then(() => kickPreviewProxyQueue(db));
  }
}

/** 测试用：清空进程内队列状态。 */
export function resetPreviewProxyQueueForTests(db: Database.Database): void {
  const state = stateFor(db);
  state.pending = [];
  state.resumedBatches.clear();
  state.active.clear();
  state.options = {};
  startedOrder.set(db, []);
  state.gate = null;
  state.waitingForGate = false;
}

/** 测试用：在队首前架一道闸门，观察优先处理而不让队列跑空。 */
export function holdPreviewProxyQueueForTests(db: Database.Database): () => void {
  const state = stateFor(db);
  let release!: () => void;
  state.gate = new Promise<void>(resolve => { release = resolve; });
  return release;
}

/** 测试用：注入编码/探测等代理生成选项（例如用可控闸门包裹真实 FFmpeg）。 */
export function setPreviewProxyQueueOptionsForTests(db: Database.Database, options: GenerateProxyOptions): void {
  const state = stateFor(db);
  state.options = { ...state.options, ...options };
}

/** 测试用：直接等待当前队列清空。 */
export async function waitForPreviewProxyQueue(db: Database.Database, timeoutMs = 60_000): Promise<void> {
  const state = stateFor(db);
  const deadline = Date.now() + timeoutMs;
  while ((isPreviewProxyQueueBusy(db) || state.pending.length > 0) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

export type { PreviewProxyRow };
