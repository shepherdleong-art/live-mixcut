/**
 * 素材就绪（工单 03）：按正式生成规则解释整批素材缺口。
 *
 * 只读、纯计算：画面分析、人工片段、版本化自动边界和原声引用都由各自现有模块读取，
 * 这里不调用模型、不写库。准备素材看整批；生成设置与提交按当前勾选脚本再收窄。
 *
 * 「最近一次分析」回答这次跑完了没有；「整批待处理」回答现在能不能拿去成片。
 * 两者分开计数，不能把一次运行的成功数当成整批可用数。
 */
import type Database from 'better-sqlite3';
import { formulaLunaAsrReferenceMatches } from './luna-asr-evidence.ts';
import {
  buildFormulaGenerationBoundaryFreeze,
  frozenBoundaryIsGenerationReady,
  type FormulaFrozenBoundary,
} from './generation-boundaries.ts';
import { listFormulaSourceSpeechCaches, type FormulaSourceSpeechCache } from './speech-cache.ts';
import { captureFormulaSpeechService } from './speech-provider.ts';
import { readFormulaInputs } from './import-store.ts';
import { readFormulaMaterialNotes, type FormulaMaterialNoteItem } from './material-notes.ts';
import { readFormulaMaterialView } from './material-view.ts';

export type FormulaMaterialGapKind =
  | 'ready'
  | 'disabled'
  | 'unavailable'
  | 'no_analysis'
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
  kind: FormulaMaterialGapKind;
  label: string;
  reasons: string[];
  referencedScripts: string[];
}

export interface FormulaMaterialReadinessAsset {
  assetId: string;
  ready: boolean;
  disabled: boolean;
  available: boolean;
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
  counts: { total: number; ready: number; pending: number; disabled: number };
  lastRun: FormulaMaterialReadinessLastRun | null;
  assets: FormulaMaterialReadinessAsset[];
}

const LABELS: Record<FormulaMaterialGapKind, string> = {
  ready: '片段就绪',
  disabled: '本批已停用',
  unavailable: '原片不可用',
  no_analysis: '缺画面分析',
  coarse_pending: '粗定位证据不足',
  start_pending: '入点待复核',
  end_pending: '出点待复核',
  both_pending: '起止点待复核',
  needs_manual: '需人工设置片段',
  needs_evidence: '有效片段证据不足',
  invalid_boundary: '有效片段未通过检查',
  voice_unconfirmed: '口播身份待确认',
  speech_pending: '所需原声区间待确认',
};

export function formulaMaterialGapLabel(kind: FormulaMaterialGapKind): string {
  return LABELS[kind];
}

function unique<T>(values: Iterable<T>): T[] {
  return [...new Set(values)];
}

function speechReady(note: FormulaMaterialNoteItem, state: FormulaFrozenBoundary,
  caches: Map<string, FormulaSourceSpeechCache>): boolean {
  if (state.version !== 'luna_boundary_facts' || state.route !== 'speech_asr') return true;
  const reference = state.edges.start.reference ?? state.edges.end.reference;
  const cache = caches.get(note.source.contentFingerprint);
  return Boolean(cache && cache.status === 'transcribed' && cache.words.length
    && formulaLunaAsrReferenceMatches(cache, reference));
}

/**
 * 一条绑定的就绪判断。优先沿用生成侧的 `frozenBoundaryIsGenerationReady`；
 * 不通过时再按事实分类，界面才能给出可操作的原因，而不是笼统的「未完成」。
 */
function classify(note: FormulaMaterialNoteItem, state: FormulaFrozenBoundary | null,
  caches: Map<string, FormulaSourceSpeechCache>): { kind: FormulaMaterialGapKind; reasons: string[] } {
  if (note.excluded) return { kind: 'disabled', reasons: ['本批次已停用，原片仍保留'] };
  if (!note.available) return { kind: 'unavailable', reasons: ['原片离线或内容已变化，需要重新定位或重新导入'] };
  if (!state) return { kind: 'no_analysis', reasons: ['没有可读取的有效片段依据'] };
  const facts = note.analysis?.boundary?.automaticFacts ?? note.automaticBoundary?.automaticFacts ?? null;
  const hasManual = state.version === 'manual' && state.status === 'complete';
  if (frozenBoundaryIsGenerationReady(state) && speechReady(note, state, caches)) {
    return { kind: 'ready', reasons: [] };
  }
  if (!note.analysis && !hasManual) {
    return { kind: 'no_analysis', reasons: ['还没有画面分析；保存说明或人工片段不会代替分析'] };
  }
  if (state.version === 'luna_boundary_facts' && state.status === 'complete' && !speechReady(note, state, caches)) {
    return { kind: 'speech_pending', reasons: ['口播按实际原声取段，但当前原声引用不可用或已变化'] };
  }
  if (facts) {
    if (facts.coarseLocation.status !== 'complete') {
      return { kind: 'coarse_pending', reasons: unique([...facts.pendingReasons, '粗定位证据不足，入点和出点都还没法复核']) };
    }
    const startPending = facts.startReview.status === 'pending';
    const endPending = facts.endReview.status === 'pending';
    if (startPending && endPending) {
      return { kind: 'both_pending', reasons: unique([...facts.pendingReasons, '入点和出点复核都还没完成']) };
    }
    if (startPending) return { kind: 'start_pending', reasons: unique([...facts.pendingReasons, '入点复核还没完成']) };
    if (endPending) return { kind: 'end_pending', reasons: unique([...facts.pendingReasons, '出点复核还没完成']) };
    // 边界结果因为口播身份不明而停住时，先让剪辑师确认身份，再谈端点。
    if (facts.bindingInputs.speechType === 'unknown') {
      return { kind: 'voice_unconfirmed', reasons: unique([...facts.pendingReasons, '还不确定是不是对镜口播；确认后按对应规则重算有效片段']) };
    }
  }
  if (note.voiceType === 'unknown') {
    return { kind: 'voice_unconfirmed', reasons: ['还不确定是不是对镜口播；确认后按对应规则重算有效片段'] };
  }
  if (state.status === 'needs_manual') {
    return { kind: 'needs_manual', reasons: unique([...state.pendingReasons, '需要人工设定有效片段']) };
  }
  if (state.status === 'needs_evidence') {
    return { kind: 'needs_evidence', reasons: unique([...state.pendingReasons, '缺少有效片段依据']) };
  }
  if (state.status === 'failed') return { kind: 'invalid_boundary', reasons: unique([...state.pendingReasons, '边界分析失败']) };
  if (state.version === 'legacy_visual' || state.version === 'legacy_filming_commands') {
    return { kind: 'needs_evidence', reasons: ['旧版自动边界只能浏览，不能用于新规则成片；请补分析或人工设置片段'] };
  }
  // 状态没通过但事实没有留下原因时，不能假装就绪，也不能给空原因。
  return { kind: 'invalid_boundary', reasons: state.pendingReasons.length
    ? unique(state.pendingReasons) : ['有效片段未通过正式生成检查；请重新分析或人工设置片段'] };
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
  const view = readFormulaMaterialView(db, projectId, batchId);
  const inputs = readFormulaInputs(db, projectId, batchId);
  const freeze = buildFormulaGenerationBoundaryFreeze(db, projectId, batchId);
  const speechService = captureFormulaSpeechService();
  const caches = speechService.configured
    ? listFormulaSourceSpeechCaches(db, projectId, JSON.stringify(speechService.identity))
    : new Map<string, FormulaSourceSpeechCache>();
  const wanted = onlyCodes ? new Set(onlyCodes) : null;
  const scripts = (inputs.scripts?.rows ?? []).filter(row => 'codes' in row);
  const scriptsByCode = new Map<string, string[]>();
  for (const script of scripts) {
    for (const code of new Set(script.codes)) {
      scriptsByCode.set(code, [...(scriptsByCode.get(code) ?? []), script.scriptNumber]);
    }
  }
  const notesByBinding = new Map(notesView.items.map(note => [note.bindingId, note] as const));
  const assets = new Map<string, FormulaMaterialReadinessAsset>();
  for (const item of view.items) {
    const bindings: FormulaMaterialReadinessBinding[] = [];
    for (const source of item.sources) {
      const note = notesByBinding.get(source.bindingId);
      if (!note) continue;
      if (wanted && !(source.logicalCode && wanted.has(source.logicalCode))) continue;
      const state = freeze.byBinding[source.bindingId] ?? null;
      const { kind, reasons } = classify(note, state, caches);
      bindings.push({
        bindingId: source.bindingId,
        logicalCode: source.logicalCode,
        sourceName: source.sourceName,
        available: source.available && !source.excluded,
        disabled: source.excluded,
        kind,
        label: LABELS[kind],
        reasons,
        referencedScripts: source.logicalCode ? unique(scriptsByCode.get(source.logicalCode) ?? []) : [],
      });
    }
    if (!bindings.length) continue;
    const disabled = bindings.every(binding => binding.disabled);
    const readyBinding = bindings.find(binding => !binding.disabled && binding.kind === 'ready');
    const chosen = readyBinding ?? bindings.find(binding => !binding.disabled) ?? bindings[0]!;
    const ready = Boolean(readyBinding);
    assets.set(item.assetId, {
      assetId: item.assetId,
      ready,
      disabled,
      available: bindings.some(binding => binding.available),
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
  return { revision: notesView.revision, counts, lastRun, assets: all };
}

/** 编号索引里的引用只用于展示；就绪判断仍按绑定。 */
export function formulaMaterialReadinessCodes(view: FormulaMaterialReadinessView): string[] {
  return unique(view.assets.flatMap(asset => asset.codes));
}
