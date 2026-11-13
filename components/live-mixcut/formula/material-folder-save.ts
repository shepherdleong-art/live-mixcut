import {
  normalizeFormulaMaterialFolders,
  type FormulaMaterialFolder,
  type FormulaMaterialFolderBatchResult,
  type FormulaMaterialFolderUndoChange,
  type FormulaMaterialFolderUndoResult,
  type FormulaMaterialFolderWriteIntent,
} from '../../../lib/live-mixcut/formula/material-folders.ts';
import type { FormulaMaterialSavedDetailChange } from '../../../lib/live-mixcut/formula/material-details-contract.ts';

/**
 * 单条自动保存、主动批量提交与最近一次撤销的统一客户端契约。
 *
 * - 同一素材串行提交；提交中再次勾选会合并到下一拍，最终值等于最后选择。
 * - 409 后先重读服务端 revision，再重放本地仍有效的意图；能识别只读时停止重放。
 * - 失败保留 desired 与 confirmed 两份值，可重试或撤销未提交改动。
 * - 批量复用同一版本锚点，一次提交全部成功后才更新确认值；失败意图可整批重试。
 * - 成功后的前后值只保存在本次会话内；撤销按同样版本校验，冲突不覆盖其他窗口。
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
  readMany?(assetIds: readonly string[]): Promise<FormulaMaterialFolderClientState[]>;
  writeBatch?(items: readonly FormulaMaterialFolderWriteIntent[]): Promise<FormulaMaterialFolderBatchResult>;
  undo?(changes: readonly FormulaMaterialFolderUndoChange[]): Promise<FormulaMaterialFolderUndoResult>;
  undoMaterial?(change: FormulaMaterialSavedDetailChange): Promise<{ revision: number }>;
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

export interface FormulaMaterialFolderBatchSnapshot {
  assetIds: string[];
  folders: FormulaMaterialFolder[];
  phase: 'saving' | 'saved' | 'error';
  error: string | null;
  conflict: boolean;
}

export interface FormulaMaterialFolderUndoSnapshot {
  kind: 'single' | 'batch' | 'material';
  assetIds: string[];
  phase: 'ready' | 'undoing' | 'saved' | 'error';
  error: string | null;
  conflict: boolean;
}

export interface FormulaMaterialFolderSaveSnapshot {
  entries: Readonly<Record<string, FormulaMaterialFolderSaveEntry>>;
  state: 'idle' | 'saving' | 'saved' | 'error';
  active: number;
  saving: number;
  failed: number;
  pendingChanges: number;
  batch: FormulaMaterialFolderBatchSnapshot | null;
  undo: FormulaMaterialFolderUndoSnapshot | null;
}

interface MutableEntry extends FormulaMaterialFolderSaveEntry {
  editable: boolean;
  desiredVersion: number;
  burstBeforeFolders: FormulaMaterialFolder[] | null;
}

interface BatchIntent {
  assetIds: string[];
  folders: FormulaMaterialFolder[];
}

type UndoAction =
  | { kind: 'single' | 'batch'; changes: FormulaMaterialFolderUndoChange[] }
  | { kind: 'material'; change: FormulaMaterialSavedDetailChange };

const sameFolders = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((folder, index) => folder === right[index]);

export class FormulaMaterialFolderSaveManager {
  private port: FormulaMaterialFolderSavePort | null;
  private readonly entries = new Map<string, MutableEntry>();
  private readonly active = new Map<string, Promise<void>>();
  private readonly rerun = new Set<string>();
  private listeners = new Set<() => void>();
  private snapshot: FormulaMaterialFolderSaveSnapshot = {
    entries: {}, state: 'idle', active: 0, saving: 0, failed: 0, pendingChanges: 0, batch: null, undo: null,
  };
  private idleWaiters = new Set<() => void>();
  private notificationScheduled = false;
  private lastSuccessfulWrite = false;
  private batchIntent: BatchIntent | null = null;
  private batchState: FormulaMaterialFolderBatchSnapshot | null = null;
  private undoAction: UndoAction | null = null;
  private undoState: FormulaMaterialFolderUndoSnapshot | null = null;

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
          burstBeforeFolders: null,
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
    if (!current.burstBeforeFolders) current.burstBeforeFolders = [...current.confirmedFolders];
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
    current.burstBeforeFolders = null;
    current.error = null;
    current.phase = sameFolders(current.desiredFolders, current.confirmedFolders) ? 'idle' : 'saving';
    this.notify();
    if (current.phase === 'saving') void this.start(assetId);
  }

  /**
   * 主动发起的批量替换。先等待所选素材已发起的单条保存结束，再用服务端
   * 确认的 revision 一次提交；失败保留同一意图供重试，不拆成逐条写入。
   */
  async commitBatch(
    assetIds: readonly string[],
    folders: readonly FormulaMaterialFolder[],
  ): Promise<{ ok: boolean; error: string | null; conflict: boolean }> {
    if (this.batchState?.phase === 'saving') {
      return { ok: false, error: '批量分类正在保存', conflict: false };
    }
    const ids = [...new Set(assetIds)];
    const target = normalizeFormulaMaterialFolders(folders);
    if (!ids.length) return { ok: false, error: '请先选择素材', conflict: false };
    const missing = ids.find(assetId => !this.entries.has(assetId));
    if (missing) return { ok: false, error: '所选素材已不在当前资料集合中', conflict: false };
    this.batchIntent = { assetIds: ids, folders: target };
    await this.waitForIdle();
    return this.writeBatchIntent();
  }

  retryBatch(): Promise<{ ok: boolean; error: string | null; conflict: boolean }> {
    if (!this.batchIntent) return Promise.resolve({ ok: false, error: '没有可重试的批量分类', conflict: false });
    return this.writeBatchIntent();
  }

  dismissBatch(): void {
    if (this.batchState?.phase === 'saving') return;
    this.batchIntent = null;
    this.batchState = null;
    this.notify();
  }

  /**
   * 撤销本会话最近一次成功的人工修改。用途单条/批量与素材资料编辑共用
   * 同一槽位和同一「当前值＋字段版本」校验口径，但不做跨字段快照回滚。
   */
  async undo(): Promise<{ ok: boolean; error: string | null; conflict: boolean }> {
    const action = this.undoAction;
    if (!action || !this.port || this.undoState?.phase === 'undoing') {
      return { ok: false, error: '没有可撤销的分类修改', conflict: false };
    }
    if (action.kind === 'material') {
      if (!this.port.undoMaterial) return { ok: false, error: '撤销服务尚未就绪', conflict: false };
      this.undoState = {
        kind: 'material',
        assetIds: [action.change.assetId],
        phase: 'undoing',
        error: null,
        conflict: false,
      };
      this.notify();
      try {
        await this.port.undoMaterial(action.change);
        this.undoAction = null;
        this.undoState = {
          kind: 'material',
          assetIds: [action.change.assetId],
          phase: 'saved',
          error: null,
          conflict: false,
        };
        this.lastSuccessfulWrite = true;
        this.notify();
        return { ok: true, error: null, conflict: false };
      } catch (error) {
        const conflict = error instanceof FormulaMaterialFolderSaveConflict;
        const message = error instanceof Error ? error.message : '撤销素材资料修改失败';
        this.undoState = { ...this.undoState, phase: 'error', error: message, conflict };
        this.notify();
        return { ok: false, error: message, conflict };
      }
    }
    if (!this.port.undo) return { ok: false, error: '撤销服务尚未就绪', conflict: false };
    this.undoState = {
      kind: action.kind,
      assetIds: action.changes.map(change => change.assetId),
      phase: 'undoing',
      error: null,
      conflict: false,
    };
    this.notify();
    try {
      const result = await this.port.undo(action.changes);
      for (const item of result.items) {
        const entry = this.entries.get(item.assetId);
        if (!entry) continue;
        entry.confirmedFolders = normalizeFormulaMaterialFolders(item.folders);
        entry.desiredFolders = [...entry.confirmedFolders];
        entry.revision = item.foldersRevision;
        entry.phase = 'saved';
        entry.error = null;
        entry.burstBeforeFolders = null;
      }
      this.undoAction = null;
      this.undoState = {
        kind: this.undoState.kind,
        assetIds: result.items.map(item => item.assetId),
        phase: 'saved',
        error: null,
        conflict: false,
      };
      this.batchIntent = null;
      this.batchState = null;
      this.lastSuccessfulWrite = true;
      this.notify();
      return { ok: true, error: null, conflict: false };
    } catch (error) {
      const conflict = error instanceof FormulaMaterialFolderSaveConflict;
      const message = error instanceof Error ? error.message : '撤销分类修改失败';
      this.undoState = this.undoState ? { ...this.undoState, phase: 'error', error: message, conflict } : null;
      this.notify();
      return { ok: false, error: message, conflict };
    }
  }

  dismissUndo(): void {
    if (this.undoState?.phase === 'undoing') return;
    this.undoAction = null;
    this.undoState = null;
    this.notify();
  }

  private async writeBatchIntent(): Promise<{ ok: boolean; error: string | null; conflict: boolean }> {
    const intent = this.batchIntent;
    if (!intent) return { ok: false, error: '没有可保存的批量分类', conflict: false };
    if (!this.port?.writeBatch) {
      const message = '批量保存服务尚未就绪';
      this.batchState = { ...intent, phase: 'error', error: message, conflict: false };
      this.notify();
      return { ok: false, error: message, conflict: false };
    }
    this.batchState = { ...intent, phase: 'saving', error: null, conflict: false };
    this.notify();
    const items = intent.assetIds.map(assetId => {
      const entry = this.entries.get(assetId)!;
      return { assetId, folders: [...intent.folders], expectedRevision: entry.revision };
    });
    try {
      const result = await this.port.writeBatch(items);
      for (const item of result.items) {
        const entry = this.entries.get(item.assetId);
        if (!entry) continue;
        entry.confirmedFolders = normalizeFormulaMaterialFolders(item.folders);
        entry.desiredFolders = [...entry.confirmedFolders];
        entry.revision = item.foldersRevision;
        entry.phase = 'saved';
        entry.error = null;
        entry.burstBeforeFolders = null;
      }
      const changed = result.items.filter(item => item.changed);
      if (changed.length) {
        this.recordUndo({
          kind: 'batch',
          changes: changed.map(item => ({
            assetId: item.assetId,
            beforeFolders: normalizeFormulaMaterialFolders(item.beforeFolders),
            afterFolders: normalizeFormulaMaterialFolders(item.folders),
            expectedRevision: item.foldersRevision,
          })),
        });
      }
      this.batchState = { ...intent, phase: 'saved', error: null, conflict: false };
      this.lastSuccessfulWrite = true;
      this.notify();
      return { ok: true, error: null, conflict: false };
    } catch (error) {
      const conflict = error instanceof FormulaMaterialFolderSaveConflict;
      const message = error instanceof Error ? error.message : '批量分类保存失败';
      if (conflict) await this.refreshEntries(intent.assetIds);
      this.batchState = { ...intent, phase: 'error', error: message, conflict };
      this.notify();
      return { ok: false, error: message, conflict };
    }
  }

  private async refreshEntries(assetIds: readonly string[]): Promise<void> {
    if (!this.port) return;
    try {
      const states = this.port.readMany
        ? await this.port.readMany(assetIds)
        : await Promise.all(assetIds.map(assetId => this.port!.read(assetId)));
      for (const state of states) {
        const entry = this.entries.get(state.assetId);
        if (!entry) continue;
        entry.confirmedFolders = normalizeFormulaMaterialFolders(state.folders);
        entry.desiredFolders = [...entry.confirmedFolders];
        entry.revision = state.foldersRevision;
        entry.editable = state.editable;
        entry.phase = 'idle';
        entry.error = null;
        entry.burstBeforeFolders = null;
      }
    } catch {
      // 刷新失败不影响冲突提示；重试时仍会用旧版本再得到明确冲突。
    }
  }

  private finishSingleUndo(entry: MutableEntry): void {
    const before = entry.burstBeforeFolders;
    entry.burstBeforeFolders = null;
    if (!before || sameFolders(before, entry.confirmedFolders)) return;
    this.recordUndo({
      kind: 'single',
      changes: [{
        assetId: entry.assetId,
        beforeFolders: [...before],
        afterFolders: [...entry.confirmedFolders],
        expectedRevision: entry.revision,
      }],
    });
  }

  private recordUndo(action: UndoAction): void {
    this.undoAction = action;
    this.undoState = {
      kind: action.kind,
      assetIds: action.kind === 'material'
        ? [action.change.assetId]
        : action.changes.map(change => change.assetId),
      phase: 'ready',
      error: null,
      conflict: false,
    };
  }

  /** 资料编辑成功后登记为同一会话的「最近一次修改」，覆盖更早的用途撤销槽。 */
  recordMaterialUndo(change: FormulaMaterialSavedDetailChange | null): void {
    if (!change) return;
    this.recordUndo({ kind: 'material', change });
    this.notify();
  }

  hasBlockingChanges(): boolean {
    return [...this.entries.values()].some(entry => !sameFolders(entry.desiredFolders, entry.confirmedFolders))
      || this.batchState?.phase === 'saving'
      || this.batchState?.phase === 'error';
  }

  /** 等当前所有用途请求（含整批提交）结束；失败也会返回，由调用方再看 hasBlockingChanges。 */
  async waitForIdle(): Promise<{ ok: boolean; pendingChanges: number; failed: number }> {
    if (this.active.size === 0 && this.rerun.size === 0 && this.batchState?.phase !== 'saving') {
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
        this.finishSingleUndo(entry);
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
        if (sameFolders(entry.desiredFolders, entry.confirmedFolders)) this.finishSingleUndo(entry);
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
          if (entry.burstBeforeFolders && sameFolders(entry.confirmedFolders, entry.burstBeforeFolders)) {
            entry.burstBeforeFolders = normalizeFormulaMaterialFolders(remote.folders);
          }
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
    const dirty = [...this.entries.values()].filter(entry =>
      !sameFolders(entry.desiredFolders, entry.confirmedFolders)).length;
    return dirty + (this.batchState?.phase === 'saving' || this.batchState?.phase === 'error'
      ? this.batchState.assetIds.length
      : 0);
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
      const singlePending = Object.values(entries).filter(entry =>
        !sameFolders(entry.desiredFolders, entry.confirmedFolders)).length;
      const batch = this.batchState ? {
        ...this.batchState,
        assetIds: [...this.batchState.assetIds],
        folders: [...this.batchState.folders],
      } : null;
      const undo = this.undoState ? {
        ...this.undoState,
        assetIds: [...this.undoState.assetIds],
      } : null;
      const pendingChanges = singlePending + (batch?.phase === 'saving' || batch?.phase === 'error'
        ? batch.assetIds.length
        : 0);
      const state = failed || batch?.phase === 'error' || undo?.phase === 'error' ? 'error'
        : saving || this.active.size || batch?.phase === 'saving' || undo?.phase === 'undoing' ? 'saving'
          : this.lastSuccessfulWrite ? 'saved' : 'idle';
      this.snapshot = {
        entries,
        state,
        active: this.active.size,
        saving,
        failed,
        pendingChanges,
        batch,
        undo,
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
