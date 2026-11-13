import {
  normalizeFormulaMaterialFolders,
  type FormulaMaterialFolder,
} from '../../../lib/live-mixcut/formula/material-folders.ts';

/**
 * 单条用途自动保存的统一客户端契约。
 *
 * - 同一素材串行提交；提交中再次勾选会合并到下一拍，最终值等于最后选择。
 * - 409 后先重读服务端 revision，再重放本地仍有效的意图；能识别只读时停止重放。
 * - 失败保留 desired 与 confirmed 两份值，可重试或撤销未提交改动。
 * - manager 按批次常驻模块内存，切到脚本页后请求和状态不会随组件卸载丢失。
 *   票 10 在真正写脚本前可 await waitForIdle()，再检查 hasBlockingChanges。
 */
export interface FormulaMaterialFolderClientState {
  assetId: string;
  folders: FormulaMaterialFolder[];
  foldersRevision: number;
  editable: boolean;
}

export interface FormulaMaterialFolderSaveResult {
  assetId: string;
  folders: FormulaMaterialFolder[];
  foldersRevision: number;
  editable: boolean;
}

export interface FormulaMaterialFolderSavePort {
  read(assetId: string): Promise<FormulaMaterialFolderClientState>;
  write(assetId: string, folders: FormulaMaterialFolder[], expectedRevision: number): Promise<FormulaMaterialFolderSaveResult>;
}

export class FormulaMaterialFolderSaveConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormulaMaterialFolderSaveConflict';
  }
}

export type FormulaMaterialFolderEntryPhase = 'idle' | 'saving' | 'saved' | 'error';

export interface FormulaMaterialFolderSaveEntry {
  assetId: string;
  desiredFolders: FormulaMaterialFolder[];
  confirmedFolders: FormulaMaterialFolder[];
  revision: number;
  phase: FormulaMaterialFolderEntryPhase;
  error: string | null;
}

export interface FormulaMaterialFolderSaveSnapshot {
  entries: Readonly<Record<string, FormulaMaterialFolderSaveEntry>>;
  state: 'idle' | 'saving' | 'saved' | 'error';
  active: number;
  saving: number;
  failed: number;
  pendingChanges: number;
}

interface MutableEntry extends FormulaMaterialFolderSaveEntry {
  editable: boolean;
  desiredVersion: number;
}

const sameFolders = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((folder, index) => folder === right[index]);

export class FormulaMaterialFolderSaveManager {
  private port: FormulaMaterialFolderSavePort | null;
  private readonly entries = new Map<string, MutableEntry>();
  private readonly active = new Map<string, Promise<void>>();
  private readonly rerun = new Set<string>();
  private listeners = new Set<() => void>();
  private snapshot: FormulaMaterialFolderSaveSnapshot = {
    entries: {}, state: 'idle', active: 0, saving: 0, failed: 0, pendingChanges: 0,
  };
  private idleWaiters = new Set<() => void>();
  private notificationScheduled = false;
  private lastSuccessfulWrite = false;

  constructor(port: FormulaMaterialFolderSavePort | null = null) {
    this.port = port;
  }

  configure(port: FormulaMaterialFolderSavePort): void {
    this.port = port;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): FormulaMaterialFolderSaveSnapshot => this.snapshot;

  /** 用服务端视图初始化/补齐。已有未确认意图时绝不覆盖本地选择。 */
  initialize(items: readonly FormulaMaterialFolderClientState[]): void {
    let changed = false;
    for (const item of items) {
      const folders = normalizeFormulaMaterialFolders(item.folders);
      const current = this.entries.get(item.assetId);
      if (!current) {
        this.entries.set(item.assetId, {
          assetId: item.assetId,
          desiredFolders: folders,
          confirmedFolders: folders,
          revision: item.foldersRevision,
          phase: 'idle',
          error: null,
          editable: item.editable,
          desiredVersion: 0,
        });
        changed = true;
        continue;
      }
      const dirty = !sameFolders(current.desiredFolders, current.confirmedFolders) || current.phase === 'error';
      current.revision = Math.max(current.revision, item.foldersRevision);
      current.editable = item.editable;
      current.confirmedFolders = folders;
      if (!dirty) {
        current.desiredFolders = folders;
      }
      changed = true;
    }
    if (changed) this.notify();
  }

  setFolders(assetId: string, folders: readonly FormulaMaterialFolder[]): void {
    const current = this.entries.get(assetId);
    if (!current) throw new Error(`未见素材 ${assetId} 的用途资料`);
    const next = normalizeFormulaMaterialFolders(folders);
    if (sameFolders(current.desiredFolders, next) && current.phase !== 'error') return;
    current.desiredFolders = next;
    current.desiredVersion += 1;
    current.phase = 'saving';
    current.error = null;
    this.notify();
    void this.start(assetId);
  }

  toggle(assetId: string, folder: FormulaMaterialFolder, checked: boolean): void {
    const current = this.entries.get(assetId);
    if (!current) return;
    const next = new Set(current.desiredFolders);
    if (checked) next.add(folder); else next.delete(folder);
    this.setFolders(assetId, [...next]);
  }

  retry(assetId: string): void {
    const current = this.entries.get(assetId);
    if (!current || sameFolders(current.desiredFolders, current.confirmedFolders)) return;
    current.phase = 'saving';
    current.error = null;
    this.notify();
    void this.start(assetId);
  }

  /** 撤销尚未落库的界面意图，已成功值和 revision 保持不变。 */
  discard(assetId: string): void {
    const current = this.entries.get(assetId);
    if (!current) return;
    current.desiredFolders = [...current.confirmedFolders];
    current.desiredVersion += 1;
    current.error = null;
    current.phase = sameFolders(current.desiredFolders, current.confirmedFolders) ? 'idle' : 'saving';
    this.notify();
    if (current.phase === 'saving') void this.start(assetId);
  }

  hasBlockingChanges(): boolean {
    return [...this.entries.values()].some(entry => !sameFolders(entry.desiredFolders, entry.confirmedFolders));
  }

  /** 等当前所有用途请求结束；失败也会返回，由调用方再看 hasBlockingChanges。 */
  async waitForIdle(): Promise<{ ok: boolean; pendingChanges: number; failed: number }> {
    if (this.active.size === 0 && this.rerun.size === 0) {
      return { ok: !this.hasBlockingChanges(), pendingChanges: this.pendingCount(), failed: this.snapshot.failed };
    }
    await new Promise<void>(resolve => this.idleWaiters.add(resolve));
    return { ok: !this.hasBlockingChanges(), pendingChanges: this.pendingCount(), failed: this.snapshot.failed };
  }

  private start(assetId: string): Promise<void> {
    const current = this.active.get(assetId);
    if (current) {
      this.rerun.add(assetId);
      return current;
    }
    const run = this.drain(assetId).finally(() => {
      this.active.delete(assetId);
      const shouldRunAgain = this.rerun.delete(assetId);
      this.notify();
      if (shouldRunAgain && this.entries.get(assetId)?.phase !== 'error') void this.start(assetId);
      if (!this.active.size && !this.rerun.size) this.resolveIdle();
    });
    this.active.set(assetId, run);
    this.notify();
    return run;
  }

  private async drain(assetId: string): Promise<void> {
    const entry = this.entries.get(assetId);
    if (!entry) return;
    let conflicts = 0;
    while (true) {
      if (sameFolders(entry.desiredFolders, entry.confirmedFolders)) {
        entry.phase = 'saved';
        entry.error = null;
        this.lastSuccessfulWrite = true;
        this.notify();
        return;
      }
      if (!entry.editable) {
        this.fail(entry, '当前批次只读，用途未保存');
        return;
      }
      if (!this.port) {
        this.fail(entry, '保存服务尚未就绪');
        return;
      }
      const sendingFolders = [...entry.desiredFolders];
      const sendingVersion = entry.desiredVersion;
      entry.phase = 'saving';
      entry.error = null;
      this.notify();
      try {
        const result = await this.port.write(assetId, sendingFolders, entry.revision);
        entry.confirmedFolders = normalizeFormulaMaterialFolders(result.folders);
        entry.revision = result.foldersRevision;
        entry.editable = result.editable;
        if (entry.desiredVersion === sendingVersion) entry.desiredFolders = [...entry.confirmedFolders];
        entry.phase = sameFolders(entry.desiredFolders, entry.confirmedFolders) ? 'saved' : 'saving';
        entry.error = null;
        this.lastSuccessfulWrite = true;
        this.notify();
        conflicts = 0;
        if (sameFolders(entry.desiredFolders, entry.confirmedFolders)) return;
      } catch (error) {
        if (!(error instanceof FormulaMaterialFolderSaveConflict)) {
          this.fail(entry, error instanceof Error ? error.message : '素材用途保存失败');
          return;
        }
        conflicts += 1;
        if (conflicts > 3) {
          this.fail(entry, '素材用途连续与其他窗口冲突，请重试');
          return;
        }
        try {
          const remote = await this.port.read(assetId);
          entry.confirmedFolders = normalizeFormulaMaterialFolders(remote.folders);
          entry.revision = remote.foldersRevision;
          entry.editable = remote.editable;
          if (!remote.editable) {
            this.fail(entry, '当前批次只读，用途未保存');
            return;
          }
          // 本地 desired 保持不动；下一拍用服务端最新 revision 重放。
          entry.phase = 'saving';
          this.notify();
        } catch (readError) {
          this.fail(entry, readError instanceof Error ? readError.message : '冲突后无法重新读取用途');
          return;
        }
      }
    }
  }

  private fail(entry: MutableEntry, message: string): void {
    entry.phase = 'error';
    entry.error = message;
    this.lastSuccessfulWrite = false;
    this.notify();
  }

  private pendingCount(): number {
    return [...this.entries.values()].filter(entry =>
      !sameFolders(entry.desiredFolders, entry.confirmedFolders)).length;
  }

  private resolveIdle(): void {
    const waiters = [...this.idleWaiters];
    this.idleWaiters.clear();
    for (const resolve of waiters) resolve();
  }

  private notify(): void {
    if (this.notificationScheduled) return;
    this.notificationScheduled = true;
    queueMicrotask(() => {
      this.notificationScheduled = false;
      const entries = Object.fromEntries([...this.entries.entries()].map(([assetId, entry]) => [assetId, {
        assetId,
        desiredFolders: [...entry.desiredFolders],
        confirmedFolders: [...entry.confirmedFolders],
        revision: entry.revision,
        phase: entry.phase,
        error: entry.error,
      }]));
      const saving = Object.values(entries).filter(entry => entry.phase === 'saving').length;
      const failed = Object.values(entries).filter(entry => entry.phase === 'error').length;
      const pendingChanges = Object.values(entries).filter(entry =>
        !sameFolders(entry.desiredFolders, entry.confirmedFolders)).length;
      const state = failed ? 'error' : saving || this.active.size ? 'saving'
        : this.lastSuccessfulWrite ? 'saved' : 'idle';
      this.snapshot = {
        entries,
        state,
        active: this.active.size,
        saving,
        failed,
        pendingChanges,
      };
      for (const listener of this.listeners) listener();
      if (!this.active.size && !this.rerun.size) this.resolveIdle();
    });
  }
}

const managers = new Map<string, FormulaMaterialFolderSaveManager>();

/** 同一窗口内按 projectId+batchId 复用；票 10 可直接取同一个 manager 等保存。 */
export function getFormulaMaterialFolderSaveManager(projectId: string, batchId: string): FormulaMaterialFolderSaveManager {
  const key = `${projectId}:${batchId}`;
  let manager = managers.get(key);
  if (!manager) {
    manager = new FormulaMaterialFolderSaveManager();
    managers.set(key, manager);
  }
  return manager;
}
