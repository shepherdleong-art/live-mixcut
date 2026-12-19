import type Database from 'better-sqlite3';

/**
 * 工单 05：预览代理队列完成/失败/释放时的轻量进程内通知。
 *
 * 队列只负责通知 `(db, projectId, assetId)`，不依赖编排层（避免循环依赖）；
 * 准备编排层监听后唤醒当前进程内等待该素材的批次 worker，
 * 让「跳过批量代理后手工单条生成」「开启批量代理」都能自动接续对应条目。
 * 不跨进程、不持久化；应用重启后由持久化运行记录与显式「继续」恢复。
 */
export type PreviewProxySettledListener = (db: Database.Database, projectId: string, assetId: string) => void;

const listeners = new Set<PreviewProxySettledListener>();

export function onPreviewProxySettled(listener: PreviewProxySettledListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifyPreviewProxySettled(db: Database.Database, projectId: string, assetId: string): void {
  for (const listener of [...listeners]) {
    try { listener(db, projectId, assetId); } catch { /* 单个监听失败不影响队列 */ }
  }
}
