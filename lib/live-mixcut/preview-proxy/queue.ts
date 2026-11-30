import type Database from 'better-sqlite3';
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
import { listAssetSources } from '../media-catalog.ts';
import { assetFingerprintDigest } from '../fingerprint-format.ts';
import { writeLog } from '../../logger.ts';
import { processLifecycle } from '../../process-lifecycle.ts';

/**
 * 预览代理后台队列。
 *
 * - 限制同时准备代理的素材数量，同一目标文件只交给一个任务；
 * - 用户点开尚在排队的素材时把它提到队首（已开始的任务不会被打断）；
 * - 同一素材只排一次；同一原片在多个批次同时排队时只生成一份文件，
 *   其他批次读到同一份登记和成品；
 * - 某条失败只标记该条原因，队列继续处理其余素材。
 */

type QueuedItem = { projectId: string; assetId: string };
type ActiveItem = QueuedItem & { target: string; progressPercent: number | null };
const MAX_ACTIVE_PREVIEW_PROXIES = 4;

/** 已开始的生成顺序；验收用它确认被点开的素材确实先处理。 */
const startedOrder = new WeakMap<Database.Database, string[]>();

interface QueueState {
  db: Database.Database;
  active: Map<string, ActiveItem>;
  pending: Array<QueuedItem & { batchIds: Set<string>; manual: boolean }>;
  resumedBatches: Set<string>;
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

/** 调整已排队的条目，不改变哪一批请求了它。 */
export function prioritizePreviewProxy(db: Database.Database, projectId: string, assetId: string): boolean {
  const pending = stateFor(db).pending;
  const index = pending.findIndex(item => sameItem(item, { projectId, assetId }));
  if (index < 0) return false;
  const [item] = pending.splice(index, 1);
  pending.unshift(item);
  return true;
}

/** 批次跳过时释放本批次的请求；其他批次和明确的单条生成继续排队。 */
export function cancelBatchPreviewProxies(db: Database.Database, projectId: string, batchId: string): void {
  const state = stateFor(db);
  state.pending = state.pending.filter(item => {
    if (item.projectId !== projectId) return true;
    item.batchIds.delete(batchId);
    return item.manual || item.batchIds.size > 0;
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
    const result = await prepareAssetPreviewProxy(state.db, next.projectId, next.assetId, {
      ...state.options,
      signal,
      onProgressPercent: percent => { next.progressPercent = percent; },
    });
    if (!result.ok && result.reason) {
      writeLog({ projectId: next.projectId, level: 'warn', message: `预览代理未生成：${result.reason}` });
    }
  } catch (error) {
    writeLog({ projectId: next.projectId, level: 'error',
      message: `预览代理队列处理失败：${error instanceof Error ? error.message : String(error)}` });
  } finally {
    processLifecycle.requestControllers.delete(controller);
    state.active.delete(next.assetId);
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
  for (let index = 0; index < state.pending.length && state.active.size < MAX_ACTIVE_PREVIEW_PROXIES;) {
    const next = state.pending[index];
    const row = getPreviewProxyRow(db, next.projectId, next.assetId);
    const target = process.platform === 'win32' ? row?.proxyPath.toLowerCase() : row?.proxyPath;
    if (target && targets.has(target)) {
      index += 1;
      continue;
    }
    state.pending.splice(index, 1);
    if (!row || !target || isProxyReadable(row) || row.status === 'not_needed') continue;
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

/** 测试用：直接等待当前队列清空。 */
export async function waitForPreviewProxyQueue(db: Database.Database, timeoutMs = 60_000): Promise<void> {
  const state = stateFor(db);
  const deadline = Date.now() + timeoutMs;
  while ((isPreviewProxyQueueBusy(db) || state.pending.length > 0) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

export type { PreviewProxyRow };
