import type Database from 'better-sqlite3';
import {
  getPreviewProxyRow,
  listBatchPreviewAssets,
  isProxyReadable,
  updatePreviewProxyRow,
  upsertPreviewProxyRow,
  type PreviewProxyRow,
} from './store.ts';
import { prepareAssetPreviewProxy, type GenerateProxyOptions } from './generate.ts';
import { listAssetSources } from '../media-catalog.ts';
import { writeLog } from '../../logger.ts';

/**
 * 预览代理后台队列。
 *
 * - 单进程内串行执行真正的编码，避免多个 FFmpeg 同时抢磁盘；
 * - 用户点开尚在排队的素材时把它提到队首（已开始的任务不会被打断）；
 * - 同一素材只排一次；同一原片在多个批次同时排队时只生成一份文件，
 *   其他批次读到同一份登记和成品；
 * - 某条失败只标记该条原因，队列继续处理其余素材。
 */

type QueuedItem = { projectId: string; assetId: string };

/** 已开始的生成顺序；验收用它确认被点开的素材确实先处理。 */
const startedOrder = new WeakMap<Database.Database, string[]>();

interface QueueState {
  db: Database.Database;
  running: boolean;
  current: QueuedItem | null;
  pending: QueuedItem[];
  options: GenerateProxyOptions;
  /** 测试用闸门：设置后队列停在队首，直到放行。 */
  gate: Promise<void> | null;
}

const states = new WeakMap<Database.Database, QueueState>();

function stateFor(db: Database.Database): QueueState {
  let state = states.get(db);
  if (!state) {
    state = { db, running: false, current: null, pending: [], options: {}, gate: null };
    states.set(db, state);
  }
  return state;
}

function sameItem(left: QueuedItem, right: QueuedItem): boolean {
  return left.projectId === right.projectId && left.assetId === right.assetId;
}

/** 当前队列快照（不含正在编码的一条）。 */
export function pendingPreviewProxyItems(db: Database.Database): QueuedItem[] {
  return [...stateFor(db).pending];
}

/** 本轮队列实际开始生成的素材顺序（按开始时间）。 */
export function previewProxyStartedOrder(db: Database.Database): string[] {
  return [...(startedOrder.get(db) ?? [])];
}

export function isPreviewProxyQueueBusy(db: Database.Database): boolean {
  const state = stateFor(db);
  return state.running || state.current !== null;
}

/**
 * 把一条素材加入队列。`front=true` 时插到队首（用户点开正在排队的素材）。
 * 已在队列中的条目只调整位置，不重复排队。
 */
export function enqueuePreviewProxy(
  db: Database.Database,
  projectId: string,
  assetId: string,
  options: { front?: boolean; generate?: GenerateProxyOptions } = {},
): void {
  const state = stateFor(db);
  if (options.generate) state.options = { ...state.options, ...options.generate };
  const item = { projectId, assetId };
  // 正在生成的条目不在 pending 里，也不能被再次排队（否则会重复编码）。
  if (state.current && sameItem(state.current, item)) return;
  const existing = state.pending.findIndex(candidate => sameItem(candidate, item));
  if (existing >= 0) state.pending.splice(existing, 1);
  if (options.front) state.pending.unshift(item);
  else state.pending.push(item);
}

/** 把一条素材从待处理队列移除（生成已就绪、被取消或已改成直接使用原片）。 */
export function dequeuePreviewProxy(db: Database.Database, projectId: string, assetId: string): void {
  const state = stateFor(db);
  state.pending = state.pending.filter(item => !sameItem(item, { projectId, assetId }));
}

/**
 * 按批次开关把已有和后来追加的素材补进队列。
 * 已就绪、可直接播放、已有失败记录的条目不重复排队；失败项等用户单条重试。
 */
export function enqueueBatchPreviewProxies(
  db: Database.Database,
  projectId: string,
  batchId: string,
  options: { front?: boolean } = {},
): number {
  const assets = listBatchPreviewAssets(db, projectId, batchId);
  let added = 0;
  for (const asset of assets) {
    const row = getPreviewProxyRow(db, projectId, asset.assetId);
    if (row && (row.status === 'failed' || isProxyReadable(row) || row.status === 'not_needed')) continue;
    const sources = listAssetSources(db, asset.assetId);
    const source = sources.find(candidate => candidate.sourceKind === 'linked' || candidate.sourceKind === 'managed');
    if (!source) continue;
    const fingerprint = asset.contentFingerprint.replace(/^sha256:/, '');
    upsertPreviewProxyRow(db, {
      projectId,
      assetId: asset.assetId,
      contentFingerprint: asset.contentFingerprint,
      source,
      fingerprint,
    });
    enqueuePreviewProxy(db, projectId, asset.assetId, { front: options.front });
    added += 1;
  }
  return added;
}

async function drain(state: QueueState): Promise<void> {
  if (state.running) return;
  state.running = true;
  try {
    while (state.pending.length > 0) {
      if (state.gate) {
        const gate = state.gate;
        state.gate = null;
        await gate;
      }
      const next = state.pending.shift()!;
      state.current = next;
      const order = startedOrder.get(state.db) ?? [];
      order.push(next.assetId);
      startedOrder.set(state.db, order);
      try {
        const row = getPreviewProxyRow(state.db, next.projectId, next.assetId);
        if (!row || isProxyReadable(row) || row.status === 'not_needed') continue;
        // 同一原片被多个批次共享：已经就绪时直接复用，不重复编码。
        if (row.status === 'ready' && !isProxyReadable(row)) {
          updatePreviewProxyRow(state.db, row.id, { status: 'pending', failureReason: null });
        }
        const result = await prepareAssetPreviewProxy(state.db, next.projectId, next.assetId, state.options);
        if (!result.ok && result.reason) {
          writeLog({
            projectId: next.projectId,
            level: 'warn',
            message: `预览代理未生成：${result.reason}`,
          });
        }
      } catch (error) {
        // 单条异常不能终止整个队列。
        writeLog({
          projectId: next.projectId,
          level: 'error',
          message: `预览代理队列处理失败：${error instanceof Error ? error.message : String(error)}`,
        });
      } finally {
        state.current = null;
      }
    }
  } finally {
    state.running = false;
  }
}

/** 启动（或唤醒）队列；关闭窗口后仍在后台继续。 */
export function kickPreviewProxyQueue(db: Database.Database): void {
  const state = stateFor(db);
  void drain(state);
}

/** 测试用：清空进程内队列状态。 */
export function resetPreviewProxyQueueForTests(db: Database.Database): void {
  const state = stateFor(db);
  state.pending = [];
  state.current = null;
  state.running = false;
  state.options = {};
  startedOrder.set(db, []);
  state.gate = null;
}

/** 测试用：在队首前架一道闸门，观察优先处理而不让队列跑空。 */
export function holdPreviewProxyQueueForTests(db: Database.Database): () => void {
  const state = stateFor(db);
  let release!: () => void;
  state.gate = new Promise<void>(resolve => { release = resolve; });
  return () => {
    state.gate = null;
    release();
  };
}

/** 测试用：直接等待当前队列清空。 */
export async function waitForPreviewProxyQueue(db: Database.Database, timeoutMs = 60_000): Promise<void> {
  const state = stateFor(db);
  const deadline = Date.now() + timeoutMs;
  while ((state.running || state.current || state.pending.length > 0) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

export type { PreviewProxyRow };
