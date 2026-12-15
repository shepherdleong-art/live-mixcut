/**
 * 素材就绪（工单 03）：按正式生成规则解释整批素材缺口。
 *
 * 只读、纯计算：画面分析、人工片段、版本化自动边界和原声引用都由各自现有模块读取，
 * 这里不调用模型、不写库。准备素材看整批；生成设置与提交按当前勾选脚本再收窄。
 *
 * 「整批待处理」还包含未补齐的画面分析失败。按编号检查成片时仍只判断取段和原声。
 * 两者分开计数，不能把一次运行的成功数当成整批可用数。
 */
import type Database from 'better-sqlite3';
import { formulaLunaAsrReferenceMatches } from './luna-asr-evidence.ts';
import {
  frozenBoundaryIsGenerationReady,
  type FormulaFrozenBoundary,
} from './generation-boundaries.ts';
import type { FormulaSourceSpeechCache } from './speech-cache.ts';
import { captureFormulaSpeechService } from './speech-provider.ts';
import { readFormulaInputs } from './import-store.ts';
import { readFormulaMaterialNotes, type FormulaMaterialNoteItem } from './material-notes.ts';
import { captureFormulaGenerationMaterialSnapshot } from './generation-materials.ts';
import {
  humanizeBoundaryDetails,
  summarizeIncompleteBoundaryFacts,
} from './material-boundary-presentation.ts';
import { alignRangeInwardToFrames } from '../../media-core/render-contract.ts';
import type { ViralPlatform } from '../viral/platforms.ts';

export type FormulaMaterialGapKind =
  | 'ready'
  | 'disabled'
  | 'unavailable'
  | 'no_analysis'
  | 'analysis_failed'
  | 'coarse_pending'
  | 'start_pending'
  | 'end_pending'
  | 'both_pending'
  | 'needs_manual'
  | 'needs_evidence'
  | 'invalid_boundary'
  | 'voice_unconfirmed'
  | 'speech_pending';

export interface FormulaMaterialReadinessBinding {
  bindingId: string;
  logicalCode: string | null;
  sourceName: string;
  available: boolean;
  disabled: boolean;
  /** 这份来源被排除的原因：预览代理不能被标成废片，废片可以恢复使用。 */
  excludedReason: 'preview' | 'disabled' | null;
  kind: FormulaMaterialGapKind;
  label: string;
  reasons: string[];
  platforms: ViralPlatform[];
  referencedScripts: string[];
}

export interface FormulaMaterialReadinessAsset {
  assetId: string;
  ready: boolean;
  disabled: boolean;
  available: boolean;
  /** 已知原片时长（微秒）；可用于一键「使用全片」。 */
  durationUs: number | null;
  /** 可用且时长满足最短成片帧数时，允许一键设为使用全片。 */
  canUseFullClip: boolean;
  /** 至少有一份正式来源时才能标为废片或恢复使用；只有预览代理的素材不行。 */
  canMarkDiscarded: boolean;
  /** 原片所在的直接目录名（如「AI」「实拍」），便于区分来源。 */
  sourceFolder: string | null;
  /** 已有的简短画面说明，便于在卡片上快速识别内容。 */
  description: string;
  kind: FormulaMaterialGapKind;
  label: string;
  reasons: string[];
  codes: string[];
  sourceNames: string[];
  referencedScripts: string[];
  bindings: FormulaMaterialReadinessBinding[];
}

export interface FormulaMaterialReadinessLastRun {
  id: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  message: string | null;
  /** 这次运行覆盖的素材编号；空数组表示没有编号。 */
  codes: string[];
  scopeLabel: string;
}

export interface FormulaMaterialReadinessView {
  revision: number;
  /** 资料集合版本：批量标废片 / 恢复使用拿它做并发校验。 */
  collectionRevision: number;
  counts: { total: number; ready: number; pending: number; disabled: number };
  lastRun: FormulaMaterialReadinessLastRun | null;
  assets: FormulaMaterialReadinessAsset[];
}

const LABELS: Record<FormulaMaterialGapKind, string> = {
  ready: '片段就绪',
  disabled: '废片',
  unavailable: '原片找不到或已变动',
  no_analysis: '还没分析画面',
  analysis_failed: '画面分析失败',
  coarse_pending: '画面扫描未完成',
  start_pending: '开头看不准',
  end_pending: '结尾看不准',
  both_pending: '开头和结尾看不准',
  needs_manual: '需手动选片段',
  needs_evidence: '未能自动定好片段',
  invalid_boundary: '片段范围异常',
  voice_unconfirmed: '未确认是否口播',
  speech_pending: '口播原声待处理',
};

export function formulaMaterialGapLabel(kind: FormulaMaterialGapKind): string {
  return LABELS[kind];
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

function parentFolderName(sourcePaths: readonly string[]): string | null {
  for (const raw of sourcePaths) {
    const parts = raw.split(/[\\/]+/).map(part => part.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const parent = parts[parts.length - 2];
      if (parent && !/^[a-zA-Z]:$/.test(parent)) return parent;
    }
  }
  return null;
}

function readAssetLinkedFolders(db: Database.Database, projectId: string): Map<string, string> {
  const rows = db.prepare('SELECT id, locationJson FROM live_mixcut_assets WHERE projectId = ?')
    .all(projectId) as Array<{ id: string; locationJson: string }>;
  const folders = new Map<string, string>();
  for (const row of rows) {
    try {
      const location = JSON.parse(row.locationJson) as { absolutePath?: unknown; sourcePath?: unknown };
      const candidate = typeof location.absolutePath === 'string'
        ? location.absolutePath
        : typeof location.sourcePath === 'string' ? location.sourcePath : null;
      const folder = candidate ? parentFolderName([candidate]) : null;
      if (folder) folders.set(row.id, folder);
    } catch {
      // Ignore malformed locationJson rows.
    }
  }
  return folders;
}

function speechReady(note: FormulaMaterialNoteItem, state: FormulaFrozenBoundary,
  caches: FormulaSourceSpeechCache[]): boolean {
  if (state.version !== 'luna_boundary_facts' || state.route !== 'speech_asr') return true;
  const reference = state.edges.start.reference ?? state.edges.end.reference;
  return caches.some(cache => cache.contentFingerprint === note.source.contentFingerprint
    && cache.status === 'transcribed' && cache.words.length && formulaLunaAsrReferenceMatches(cache, reference));
}

/**
 * 一条绑定的就绪判断。优先沿用生成侧的 `frozenBoundaryIsGenerationReady`；
 * 不通过时再按事实分类，界面才能给出可操作的原因，而不是笼统的「未完成」。
 */
function classify(note: FormulaMaterialNoteItem, state: FormulaFrozenBoundary | null,
  caches: FormulaSourceSpeechCache[]): { kind: FormulaMaterialGapKind; reasons: string[] } {
  if (note.excluded) return { kind: 'disabled', reasons: ['已标为废片，本批次不再取用；原片保留，可随时恢复使用'] };
  if (!note.available) return { kind: 'unavailable', reasons: ['原片找不到或文件已改动，请重新定位或重新导入'] };
  if (!state) return { kind: 'no_analysis', reasons: ['还没有分析画面，请先点「补分析待处理」或直接使用全片'] };
  const facts = note.analysis?.boundary?.automaticFacts ?? note.automaticBoundary?.automaticFacts ?? null;
  const hasManual = state.version === 'manual' && state.status === 'complete';
  if (frozenBoundaryIsGenerationReady(state) && speechReady(note, state, caches)) {
    return { kind: 'ready', reasons: [] };
  }
  if (!note.analysis && !hasManual) {
    return { kind: 'no_analysis', reasons: ['还没有完成画面分析，请重新分析，或先手动选片段'] };
  }
  if (state.version === 'luna_boundary_facts' && state.status === 'complete' && !speechReady(note, state, caches)) {
    return { kind: 'speech_pending', reasons: ['口播镜头需要按原声裁切，但当前原声记录不可用或已变化'] };
  }
  if (note.voiceType === 'unknown') {
    return {
      kind: 'voice_unconfirmed',
      reasons: ['画面没看清是不是口播镜头；可打开改为「画面镜头」，或直接点「使用全片」'],
    };
  }
  if (facts) {
    const summary = summarizeIncompleteBoundaryFacts(facts);
    if (note.voiceType === 'yes' && facts.route === 'speech_asr'
      && (facts.status === 'needs_evidence' || facts.asr.status === 'failed')) {
      if (note.speechTimestampIssue) return { kind: 'speech_pending', reasons: [note.speechTimestampIssue] };
      return { kind: 'speech_pending', reasons: summary.length ? summary : ['没识别到口播原声，可重试或手动选片段'] };
    }
    const startResolved = facts.edges.start.status === 'resolved';
    const endResolved = facts.edges.end.status === 'resolved';
    if (facts.coarseLocation.status === 'pending' || facts.coarseLocation.status === 'failed') {
      if (startResolved && !endResolved) {
        return { kind: 'end_pending', reasons: summary };
      }
      if (!startResolved && endResolved) {
        return { kind: 'start_pending', reasons: summary };
      }
      return { kind: 'coarse_pending', reasons: summary };
    }
    const startPending = !startResolved && facts.startReview.status !== 'complete' && facts.startReview.status !== 'not_required';
    const endPending = !endResolved && facts.endReview.status !== 'complete' && facts.endReview.status !== 'not_required';
    if (startPending && endPending) {
      return { kind: 'both_pending', reasons: summary };
    }
    if (startPending) return { kind: 'start_pending', reasons: summary };
    if (endPending) return { kind: 'end_pending', reasons: summary };
  }
  const fallbackReasons = humanizeBoundaryDetails(state.pendingReasons);
  if (state.status === 'needs_manual') {
    return { kind: 'needs_manual', reasons: fallbackReasons.length ? fallbackReasons : ['自动裁剪后留下的画面太短，需要手动选片段或使用全片'] };
  }
  if (state.status === 'needs_evidence') {
    return { kind: 'needs_evidence', reasons: fallbackReasons.length ? fallbackReasons : ['没能自动定出开头和结尾，可重新分析或直接使用全片'] };
  }
  if (state.status === 'failed') {
    return { kind: 'invalid_boundary', reasons: fallbackReasons.length ? fallbackReasons : ['自动识别失败，可重新分析、手动选片段或使用全片'] };
  }
  if (state.version === 'legacy_visual' || state.version === 'legacy_filming_commands') {
    return { kind: 'needs_evidence', reasons: ['这是旧版分析结果，需要重新分析或手动选片段（也可直接使用全片）'] };
  }
  // 状态没通过但事实没有留下原因时，不能假装就绪，也不能给空原因。
  return { kind: 'invalid_boundary', reasons: fallbackReasons.length
    ? fallbackReasons : ['片段范围没通过检查，请重新分析或手动选片段'] };
}

function runCodes(notes: FormulaMaterialNoteItem[], bindingIds: readonly string[]): string[] {
  const byBinding = new Map(notes.map(note => [note.bindingId, note] as const));
  return unique(bindingIds.flatMap(id => {
    const code = byBinding.get(id)?.logicalCode;
    return code ? [code] : [];
  }));
}

/**
 * 读取整批素材就绪视图。
 *
 * `onlyCodes` 用于生成设置按当前勾选脚本收窄；不传时看整批。
 * 同一绑定被多条脚本引用只算一次；缺口段数按绑定计，受影响脚本按编号引用计。
 */
export function readFormulaMaterialReadiness(db: Database.Database, projectId: string,
  batchId: string, onlyCodes?: readonly string[]): FormulaMaterialReadinessView {
  const notesView = readFormulaMaterialNotes(db, projectId, batchId);
  const { view, boundaries, sourceSpeech } = captureFormulaGenerationMaterialSnapshot(
    db, projectId, batchId, captureFormulaSpeechService(), new Date().toISOString());
  const inputs = readFormulaInputs(db, projectId, batchId);
  const wanted = onlyCodes ? new Set(onlyCodes) : null;
  const scripts = (inputs.scripts?.rows ?? []).filter(row => 'codes' in row);
  const scriptsByCode = new Map<string, string[]>();
  for (const script of scripts) {
    for (const code of new Set(script.codes)) {
      scriptsByCode.set(code, [...(scriptsByCode.get(code) ?? []), script.scriptNumber]);
    }
  }
  const notesByBinding = new Map(notesView.items.map(note => [note.bindingId, note] as const));
  const linkedFolders = readAssetLinkedFolders(db, projectId);
  const assets = new Map<string, FormulaMaterialReadinessAsset>();
  for (const item of view.items) {
    const bindings: FormulaMaterialReadinessBinding[] = [];
    for (const source of item.sources) {
      const note = notesByBinding.get(source.bindingId);
      if (!note) continue;
      if (wanted && !(source.logicalCode && wanted.has(source.logicalCode))) continue;
      const state = boundaries?.byBinding[source.bindingId] ?? null;
      // 人工片段解决取段问题，不能清除尚未得到画面说明的失败。按编号检查生成时仍沿用原取段规则。
      const failed = !wanted && !source.excluded && source.available && note.videoAnalysisError;
      const { kind, reasons } = failed
        ? { kind: 'analysis_failed' as const, reasons: [
          ...(state?.version === 'manual' && state.status === 'complete' ? ['人工片段已保存，仍需补画面分析'] : []),
          failed,
        ] }
        : classify(note, state, sourceSpeech);
      bindings.push({
        bindingId: source.bindingId,
        logicalCode: source.logicalCode,
        sourceName: source.sourceName,
        available: source.available && !source.excluded,
        disabled: source.excluded,
        excludedReason: source.excludedReason,
        kind,
        label: LABELS[kind],
        reasons,
        platforms: [...source.platforms],
        referencedScripts: source.logicalCode ? unique(scriptsByCode.get(source.logicalCode) ?? []) : [],
      });
    }
    if (!bindings.length) continue;
    const disabled = bindings.every(binding => binding.disabled);
    const failed = bindings.find(binding => binding.kind === 'analysis_failed');
    const readyBinding = bindings.find(binding => !binding.disabled && binding.kind === 'ready');
    const chosen = failed ?? readyBinding ?? bindings.find(binding => !binding.disabled) ?? bindings[0]!;
    const ready = chosen.kind === 'ready';
    const available = bindings.some(binding => binding.available);
    const durationUs = item.mediaDurationUs ?? item.analysis?.durationUs ?? null;
    const canUseFullClip = !disabled && !(failed && item.rangeStatus === 'current')
      && available && durationUs !== null && durationUs > 0
      && Boolean(alignRangeInwardToFrames({ startUs: 0, endUs: durationUs }, durationUs));
    const sourceFolder = parentFolderName(item.sources.map(source => source.sourcePath))
      ?? linkedFolders.get(item.assetId) ?? null;
    assets.set(item.assetId, {
      assetId: item.assetId,
      ready,
      disabled,
      available,
      durationUs,
      canUseFullClip,
      canMarkDiscarded: bindings.some(binding => binding.excludedReason !== 'preview'),
      sourceFolder,
      description: item.description?.trim() ?? '',
      kind: ready ? 'ready' : chosen.kind,
      label: ready ? LABELS.ready : chosen.label,
      reasons: ready ? [] : unique(bindings.flatMap(binding => binding.kind === 'ready' ? [] : binding.reasons)),
      codes: unique(bindings.flatMap(binding => binding.logicalCode ? [binding.logicalCode] : [])),
      sourceNames: unique(bindings.map(binding => binding.sourceName)),
      referencedScripts: unique(bindings.flatMap(binding => binding.referencedScripts)),
      bindings,
    });
  }
  const all = [...assets.values()].sort((left, right) => {
    const leftCode = left.codes[0] ?? '';
    const rightCode = right.codes[0] ?? '';
    return leftCode.localeCompare(rightCode, 'en', { numeric: true });
  });
  const counts = {
    total: all.length,
    ready: all.filter(asset => !asset.disabled && asset.ready).length,
    pending: all.filter(asset => !asset.disabled && !asset.ready).length,
    disabled: all.filter(asset => asset.disabled).length,
  };
  const run = notesView.run;
  const lastRun: FormulaMaterialReadinessLastRun | null = run ? {
    id: run.id,
    state: run.state,
    total: run.total,
    succeeded: run.succeeded,
    failed: run.errors.length,
    skipped: run.skipped,
    message: run.message,
    codes: runCodes(notesView.items, run.bindingIds),
    scopeLabel: run.total ? `本次范围 ${run.total} 段` : '本次没有选中素材',
  } : null;
  return { revision: notesView.revision, collectionRevision: view.revision, counts, lastRun, assets: all };
}

/** 编号索引里的引用只用于展示；就绪判断仍按绑定。 */
export function formulaMaterialReadinessCodes(view: FormulaMaterialReadinessView): string[] {
  return unique(view.assets.flatMap(asset => asset.codes));
}
