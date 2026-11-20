import type Database from 'better-sqlite3';
import {
  MIN_EFFECTIVE_RANGE_FRAMES,
  alignRangeInwardToFrames,
  timeUsToFrameCeil,
  timeUsToFrameFloor,
} from '../../media-core/render-contract.ts';
import {
  readAutomaticVideoBoundaryFacts,
  readStoredVideoBoundaryVersion,
  readStoredVideoEffectiveBoundary,
  type BoundaryAudioStatus,
  type StoredVideoEffectiveBoundaryVersion,
  type VideoAutomaticBoundaryBindingInputs,
  type VideoAutomaticBoundaryCacheIdentity,
  type VideoAutomaticBoundaryFacts,
  type VideoAutomaticBoundaryFactsStatus,
  type VideoAutomaticBoundaryRange,
  type VideoAutomaticBoundaryReference,
} from '../../media-core/effective-boundary-policy.ts';
import type { VideoEffectiveBoundary } from '../../media-core/adapters/video-analysis.ts';
import {
  isCurrentLunaFinalMethod,
  lunaFinalMethodIssue,
} from '../../media-core/luna-boundary/final-method.ts';
import type { FormulaSourceSpeechCache } from './speech-cache.ts';
import { formulaLunaAsrReferenceMatches } from './luna-asr-evidence.ts';
import { readFormulaAssetRanges } from './asset-ranges.ts';
import type { FormulaSavedAssetRanges } from './range-contract.ts';
import { readFormulaMaterialNotes, type FormulaMaterialNoteItem } from './material-notes.ts';

export const FORMULA_GENERATION_BOUNDARY_FREEZE_VERSION = 'formula-generation-boundary-freeze/1' as const;
export const FORMULA_GENERATION_EFFECTIVE_BOUNDARY_VERSION = 'formula-generation-effective-boundary/1' as const;

export type FormulaFrozenBoundaryVersion =
  | 'manual'
  | StoredVideoEffectiveBoundaryVersion;

export type FormulaFrozenBoundaryStatus =
  | VideoAutomaticBoundaryFactsStatus
  | 'unknown'
  | 'invalid';

export type FormulaFrozenBoundaryEdgeSource =
  | 'manual'
  | 'filming_command'
  | 'visual_review_inset'
  | 'asr_cleaned'
  | 'legacy_visual'
  | 'legacy_default'
  | 'unknown';

export interface FormulaFrozenBoundaryEdge {
  source: FormulaFrozenBoundaryEdgeSource;
  status: 'resolved' | 'pending' | 'failed' | 'not_required' | 'unknown';
  basisUs: number | null;
  offsetUs: number | null;
  finalUs: number | null;
  reference: VideoAutomaticBoundaryReference | null;
  reason: string;
}

export interface FormulaFrozenBoundaryAudio {
  status: BoundaryAudioStatus;
  checked: boolean;
  reference: VideoAutomaticBoundaryReference | null;
  message: string | null;
}

export interface FormulaFrozenManualRange {
  id: string;
  revision: number;
  exactRangeUs: VideoAutomaticBoundaryRange;
  renderRangeUs: VideoAutomaticBoundaryRange;
}

/**
 * The generation-facing boundary. Exact and render ranges are both frozen:
 * exact keeps the decision value (for audit), render is the only range any
 * timeline consumer may use.
 */
export interface FormulaFrozenBoundary {
  schemaVersion: typeof FORMULA_GENERATION_EFFECTIVE_BOUNDARY_VERSION;
  assetId: string;
  contentFingerprint: string;
  bindingId: string;
  logicalCode: string | null;
  version: FormulaFrozenBoundaryVersion;
  /** Version key of the source facts, not merely whether `policy` exists. */
  method: string;
  status: FormulaFrozenBoundaryStatus;
  route: string;
  durationUs: number;
  exactRangeUs: VideoAutomaticBoundaryRange | null;
  renderRangeUs: VideoAutomaticBoundaryRange | null;
  edges: { start: FormulaFrozenBoundaryEdge; end: FormulaFrozenBoundaryEdge };
  manualRange: FormulaFrozenManualRange | null;
  audio: FormulaFrozenBoundaryAudio | null;
  warnings: string[];
  pendingReasons: string[];
  cacheIdentity: VideoAutomaticBoundaryCacheIdentity | null;
  bindingInputs: VideoAutomaticBoundaryBindingInputs | null;
  factsStatus: VideoAutomaticBoundaryFactsStatus | null;
  stale: boolean;
}

export interface FormulaGenerationBoundaryFreeze {
  structureVersion: typeof FORMULA_GENERATION_BOUNDARY_FREEZE_VERSION;
  byBinding: Record<string, FormulaFrozenBoundary>;
  byAsset: Record<string, FormulaFrozenBoundary>;
}

export interface FormulaGenerationBoundaryGap {
  missingCodes: string[];
  missingByCode: Record<string, number>;
  missingSources: number;
}

function safeDuration(...values: Array<number | null | undefined>): number {
  for (const value of values) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  }
  return 0;
}

function manualExact(manual: FormulaSavedAssetRanges | null, contentFingerprint: string):
VideoAutomaticBoundaryRange | null {
  if (!manual || manual.contentFingerprint !== contentFingerprint || manual.ranges.length !== 1) return null;
  const range = manual.ranges[0];
  if (!Number.isSafeInteger(range.inUs) || !Number.isSafeInteger(range.outUs)
    || range.inUs < 0 || range.outUs <= range.inUs) return null;
  return { startUs: range.inUs, endUs: range.outUs };
}

function manualEdge(field: 'start' | 'end', range: VideoAutomaticBoundaryRange): FormulaFrozenBoundaryEdge {
  return {
    source: 'manual', status: 'resolved',
    basisUs: field === 'start' ? range.startUs : range.endUs,
    offsetUs: 0,
    finalUs: field === 'start' ? range.startUs : range.endUs,
    reference: null,
    reason: '人工有效片段优先',
  };
}

function unknownEdge(reason: string): FormulaFrozenBoundaryEdge {
  return { source: 'unknown', status: 'unknown', basisUs: null, offsetUs: null, finalUs: null,
    reference: null, reason };
}

function legacyEdges(boundary: VideoEffectiveBoundary): { start: FormulaFrozenBoundaryEdge; end: FormulaFrozenBoundaryEdge } {
  const policy = boundary.policy;
  const startSource: FormulaFrozenBoundaryEdgeSource = policy
    ? policy.startSource === 'command' ? 'filming_command' : 'legacy_default'
    : 'legacy_visual';
  const endSource: FormulaFrozenBoundaryEdgeSource = policy
    ? policy.endSource === 'command' ? 'filming_command' : 'legacy_default'
    : 'legacy_visual';
  return {
    start: {
      source: startSource, status: 'resolved',
      basisUs: policy?.startCommand?.endUs ?? boundary.startUs,
      offsetUs: startSource === 'filming_command' || startSource === 'legacy_visual' ? 0 : 1_000_000,
      finalUs: boundary.startUs, reference: null,
      reason: boundary.evidence.startReason,
    },
    end: {
      source: endSource, status: 'resolved',
      basisUs: policy?.endCommand?.startUs ?? boundary.endUs,
      offsetUs: endSource === 'filming_command' || endSource === 'legacy_visual' ? 0 : -1_000_000,
      finalUs: boundary.endUs, reference: null,
      reason: boundary.evidence.endReason,
    },
  };
}

function legacyAudio(boundary: VideoEffectiveBoundary): FormulaFrozenBoundaryAudio | null {
  if (!boundary.policy) return null;
  const checked = ['transcribed', 'no_speech', 'invalid_timestamps'].includes(boundary.policy.audioStatus);
  return {
    status: boundary.policy.audioStatus, checked, reference: null,
    message: boundary.policy.audioStatus === 'transcribed'
      ? boundary.evidence.usedAudioEvidence ? '已识别现场口令' : '已识别声音'
      : boundary.policy.audioStatus === 'no_speech' ? '已检查声音，未检测到人声'
        : boundary.policy.audioStatus === 'no_audio_stream' ? '没有音轨'
          : boundary.policy.audioStatus === 'unconfigured' ? '声音未确认：未配置识别'
            : boundary.policy.audioStatus === 'pending' ? '声音未确认：识别待完成'
              : boundary.policy.audioStatus === 'failed' ? '声音检查失败'
                : '声音时间戳无效',
  };
}

function factsEdges(facts: VideoAutomaticBoundaryFacts): { start: FormulaFrozenBoundaryEdge; end: FormulaFrozenBoundaryEdge } {
  return {
    start: {
      source: facts.edges.start.source, status: facts.edges.start.status,
      basisUs: facts.edges.start.basisUs, offsetUs: facts.edges.start.offsetUs,
      finalUs: facts.edges.start.finalUs, reference: facts.edges.start.reference,
      reason: facts.edges.start.reason,
    },
    end: {
      source: facts.edges.end.source, status: facts.edges.end.status,
      basisUs: facts.edges.end.basisUs, offsetUs: facts.edges.end.offsetUs,
      finalUs: facts.edges.end.finalUs, reference: facts.edges.end.reference,
      reason: facts.edges.end.reason,
    },
  };
}

function baseState(note: FormulaMaterialNoteItem, contentFingerprint: string, durationUs: number): FormulaFrozenBoundary {
  return {
    schemaVersion: FORMULA_GENERATION_EFFECTIVE_BOUNDARY_VERSION,
    assetId: note.source.assetId,
    contentFingerprint,
    bindingId: note.bindingId,
    logicalCode: note.logicalCode,
    version: 'unknown', method: 'unknown', status: 'unknown', route: 'unknown',
    durationUs, exactRangeUs: null, renderRangeUs: null,
    edges: { start: unknownEdge('缺少有效片段依据'), end: unknownEdge('缺少有效片段依据') },
    manualRange: null, audio: null, warnings: [], pendingReasons: [],
    cacheIdentity: null, bindingInputs: null, factsStatus: null, stale: false,
  };
}

function withManual(note: FormulaMaterialNoteItem, contentFingerprint: string, durationUs: number,
  exact: VideoAutomaticBoundaryRange, manual: FormulaSavedAssetRanges, automatic: VideoEffectiveBoundary | null): FormulaFrozenBoundary {
  const render = durationUs > 0 ? alignRangeInwardToFrames(exact, durationUs) : null;
  const facts = automatic?.automaticFacts ?? null;
  const state = baseState(note, contentFingerprint, durationUs);
  state.version = 'manual';
  state.method = 'manual-range/1';
  state.exactRangeUs = exact;
  state.renderRangeUs = render;
  state.manualRange = render ? {
    id: manual.id, revision: manual.revision, exactRangeUs: exact, renderRangeUs: render,
  } : null;
  state.edges = { start: manualEdge('start', exact), end: manualEdge('end', exact) };
  state.audio = facts ? {
    status: facts.audio.status, checked: facts.audio.checked,
    reference: facts.audio.reference, message: facts.audio.message,
  } : automatic ? legacyAudio(automatic) : null;
  state.warnings = facts ? [...facts.warnings] : [];
  state.status = render ? 'complete' : 'needs_manual';
  state.route = 'manual';
  state.pendingReasons = render ? [] : [`人工有效片段不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧`];
  state.cacheIdentity = facts?.cacheIdentity ?? null;
  state.bindingInputs = facts?.bindingInputs ?? null;
  state.factsStatus = facts?.status ?? null;
  return state;
}

function withLunaFacts(note: FormulaMaterialNoteItem, contentFingerprint: string, durationUs: number,
  facts: VideoAutomaticBoundaryFacts, issues: string[]): FormulaFrozenBoundary {
  const state = baseState(note, contentFingerprint, durationUs);
  state.version = 'luna_boundary_facts';
  state.method = facts.method;
  state.route = facts.route;
  state.factsStatus = facts.status;
  state.cacheIdentity = facts.cacheIdentity;
  state.bindingInputs = facts.bindingInputs;
  state.warnings = [...facts.warnings];
  state.pendingReasons = [...facts.pendingReasons];
  state.audio = {
    status: facts.audio.status, checked: facts.audio.checked,
    reference: facts.audio.reference, message: facts.audio.message,
  };
  state.edges = factsEdges(facts);
  state.exactRangeUs = facts.finalRangeUs;
  state.renderRangeUs = facts.status === 'complete' ? facts.renderRangeUs : null;
  const methodIssue = lunaFinalMethodIssue(facts.cacheIdentity.method);
  if (methodIssue) {
    state.status = 'needs_evidence';
    state.renderRangeUs = null;
    state.stale = true;
    state.pendingReasons = [...new Set([...state.pendingReasons, methodIssue])];
  }
  if (issues.length) {
    state.status = 'invalid';
    state.renderRangeUs = null;
    state.pendingReasons = [...new Set([...state.pendingReasons, ...issues])];
    state.stale = issues.some(issue => /stale|变化|失效|不匹配/.test(issue));
  } else if (!methodIssue && facts.status !== 'complete') {
    state.status = facts.status;
  } else if (!methodIssue && !facts.renderRangeUs) {
    state.status = 'needs_manual';
    state.pendingReasons = [...new Set([...state.pendingReasons,
      `有效片段不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧`])];
  } else if (!methodIssue) {
    state.status = 'complete';
  }
  if (state.status === 'complete' && state.renderRangeUs && durationUs > 0) {
    const expected = facts.finalRangeUs ? alignRangeInwardToFrames(facts.finalRangeUs, durationUs) : null;
    if (!expected || expected.startUs !== state.renderRangeUs.startUs || expected.endUs !== state.renderRangeUs.endUs) {
      state.status = 'invalid';
      state.renderRangeUs = null;
      state.pendingReasons.push('renderRangeUs 不是 finalRangeUs 向内对齐的完整输出帧范围');
    }
  }
  if (state.status === 'complete' && facts.bindingInputs.plannedLine !== note.plannedLine) {
    state.status = 'needs_evidence';
    state.renderRangeUs = null;
    state.stale = true;
    state.pendingReasons.push('计划台词已变化，需要重新计算自动边界');
  }
  return state;
}

function withLegacyBoundary(note: FormulaMaterialNoteItem, contentFingerprint: string, durationUs: number,
  boundary: VideoEffectiveBoundary, version: Extract<FormulaFrozenBoundaryVersion,
    'legacy_visual' | 'legacy_filming_commands'>): FormulaFrozenBoundary {
  const state = baseState(note, contentFingerprint, durationUs);
  state.version = version;
  state.method = version === 'legacy_filming_commands'
    ? boundary.policy?.method ?? 'filming-commands/1' : 'legacy-visual/1';
  state.route = version === 'legacy_filming_commands' ? 'legacy_filming_commands' : 'legacy_visual';
  state.audio = legacyAudio(boundary);
  if (boundary.status === 'incomplete' || boundary.startUs === null || boundary.endUs === null
    || boundary.startUs < 0 || boundary.endUs <= boundary.startUs
    || (durationUs > 0 && boundary.endUs > durationUs)) {
    state.status = 'needs_manual';
    state.pendingReasons = [...boundary.corrections];
    return state;
  }
  const exact = { startUs: boundary.startUs, endUs: boundary.endUs };
  const render = durationUs > 0 ? alignRangeInwardToFrames(exact, durationUs) : null;
  state.exactRangeUs = exact;
  state.renderRangeUs = render;
  state.edges = legacyEdges(boundary);
  state.warnings = [];
  if (render) {
    state.status = 'complete';
  } else {
    state.status = 'needs_manual';
    state.pendingReasons = [`有效片段不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧`];
  }
  return state;
}

function withAnalysisRange(note: FormulaMaterialNoteItem, contentFingerprint: string, durationUs: number):
FormulaFrozenBoundary | null {
  const analysis = note.analysis;
  if (!analysis || !(analysis.usableOutUs > analysis.usableInUs)) return null;
  const exact = { startUs: analysis.usableInUs, endUs: analysis.usableOutUs };
  const render = durationUs > 0 ? alignRangeInwardToFrames(exact, durationUs) : null;
  if (!render) return null;
  const state = baseState(note, contentFingerprint, durationUs);
  state.version = 'legacy_visual';
  state.method = 'legacy-analysis-range/1';
  state.status = 'complete';
  state.route = 'legacy_visual';
  state.exactRangeUs = exact;
  state.renderRangeUs = render;
  state.edges = {
    start: { source: 'legacy_visual', status: 'resolved', basisUs: exact.startUs, offsetUs: 0,
      finalUs: exact.startUs, reference: null, reason: '旧分析有效片段' },
    end: { source: 'legacy_visual', status: 'resolved', basisUs: exact.endUs, offsetUs: 0,
      finalUs: exact.endUs, reference: null, reason: '旧分析有效片段' },
  };
  return state;
}

function freezeOne(note: FormulaMaterialNoteItem, manual: FormulaSavedAssetRanges | null): FormulaFrozenBoundary {
  // `analysis.boundary` is the binding-scoped projection from ticket 04.
  // `automaticBoundary` is the older note-level fallback and can still hold
  // the pre-decision value when a binding decision was just projected.
  const automatic = note.analysis?.boundary ?? note.automaticBoundary ?? null;
  const facts = automatic?.automaticFacts ?? null;
  const durationUs = safeDuration(facts?.durationUs, note.analysis?.durationUs, note.speech?.durationUs,
    manual?.mediaDurationUs, automatic?.endUs, note.analysis?.usableOutUs);
  const contentFingerprint = note.source.contentFingerprint;
  const exactManual = manualExact(manual, contentFingerprint);
  if (manual && exactManual) return withManual(note, contentFingerprint, durationUs, exactManual, manual, automatic);
  if (manual && manual.contentFingerprint === contentFingerprint && !exactManual) {
    const state = baseState(note, contentFingerprint, durationUs);
    state.version = 'manual';
    state.method = 'manual-range/1';
    state.status = 'needs_manual';
    state.route = 'manual';
    state.pendingReasons = ['人工有效片段必须只有一个合法连续区间'];
    return state;
  }
  if (note.analysis?.boundaryVersion === 'unknown') {
    const state = baseState(note, contentFingerprint, durationUs);
    state.status = 'unknown';
    state.pendingReasons = ['无法识别自动边界事实版本'];
    return state;
  }

  if (automatic) {
    const version = readStoredVideoBoundaryVersion(automatic);
    if (version === 'luna_boundary_facts') {
      const read = readAutomaticVideoBoundaryFacts(automatic);
      if (read.facts) return withLunaFacts(note, contentFingerprint, durationUs, read.facts, read.issues);
      const state = baseState(note, contentFingerprint, durationUs);
      state.version = 'luna_boundary_facts';
      state.method = 'luna-boundary-facts/1';
      state.status = 'invalid';
      state.pendingReasons = read.issues.length ? read.issues : ['自动边界事实不可用'];
      return state;
    }
    if (version === 'legacy_filming_commands' || version === 'legacy_visual') {
      const parsed = readStoredVideoEffectiveBoundary(automatic);
      if (parsed) return withLegacyBoundary(note, contentFingerprint, durationUs, parsed, version);
    }
    const unknown = baseState(note, contentFingerprint, durationUs);
    unknown.status = 'unknown';
    unknown.pendingReasons = version === 'unknown' ? ['无法识别自动边界事实版本'] : [];
    return unknown;
  }

  const fromAnalysis = withAnalysisRange(note, contentFingerprint, durationUs);
  if (fromAnalysis) return fromAnalysis;
  const state = baseState(note, contentFingerprint, durationUs);
  state.status = 'needs_evidence';
  state.pendingReasons = ['缺少有效片段（人工或自动）'];
  return state;
}

export function buildFormulaGenerationBoundaryFreeze(db: Database.Database, projectId: string,
  batchId: string): FormulaGenerationBoundaryFreeze {
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  const ranges = readFormulaAssetRanges(db, projectId, batchId);
  const manualByAsset = new Map(ranges.items.map(item => [item.assetId, item.saved] as const));
  const byBinding: Record<string, FormulaFrozenBoundary> = {};
  const byAsset: Record<string, FormulaFrozenBoundary> = {};
  const rank = (state: FormulaFrozenBoundary): number => {
    if (state.status === 'complete' && state.version === 'manual') return 5;
    if (state.status === 'complete' && state.version === 'luna_boundary_facts') return 4;
    if (state.status === 'complete') return 3;
    if (state.status === 'needs_manual') return 2;
    if (state.status === 'needs_evidence') return 1;
    return 0;
  };
  for (const note of [...notes.items].sort((left, right) => left.bindingId.localeCompare(right.bindingId))) {
    const state = freezeOne(note, manualByAsset.get(note.source.assetId) ?? null);
    byBinding[note.bindingId] = state;
    const current = byAsset[state.assetId];
    if (!current || rank(state) > rank(current)
      || (rank(state) === rank(current) && state.bindingId < current.bindingId)) {
      byAsset[state.assetId] = state;
    }
  }
  return { structureVersion: FORMULA_GENERATION_BOUNDARY_FREEZE_VERSION, byBinding, byAsset };
}

function frameCount(range: VideoAutomaticBoundaryRange, durationUs: number): number {
  if (!Number.isSafeInteger(durationUs) || durationUs <= 0
    || !Number.isSafeInteger(range.startUs) || !Number.isSafeInteger(range.endUs)
    || range.startUs < 0 || range.endUs <= range.startUs || range.endUs > durationUs) return 0;
  return timeUsToFrameFloor(range.endUs) - timeUsToFrameCeil(range.startUs);
}

export function frozenBoundaryIsGenerationReady(state: FormulaFrozenBoundary | null | undefined): boolean {
  if (!state || state.status !== 'complete' || state.stale) return false;
  if (state.version !== 'manual' && state.version !== 'luna_boundary_facts') return false;
  if (!state.exactRangeUs || !state.renderRangeUs) return false;
  if (state.version === 'luna_boundary_facts'
    && !isCurrentLunaFinalMethod(state.cacheIdentity?.method)) return false;
  if (state.version === 'luna_boundary_facts' && state.factsStatus !== 'complete') return false;
  if (frameCount(state.renderRangeUs, state.durationUs) < MIN_EFFECTIVE_RANGE_FRAMES) return false;
  const aligned = alignRangeInwardToFrames(state.exactRangeUs, state.durationUs);
  return Boolean(aligned && aligned.startUs === state.renderRangeUs.startUs
    && aligned.endUs === state.renderRangeUs.endUs);
}

/**
 * New-rule generation accepts a valid manual range or complete Luna facts.
 * Legacy visual/command results stay readable for history but cannot silently
 * stand in for the new review flow.
 */
export function formulaGenerationBoundaryGap(
  snapshot: {
    boundaries?: FormulaGenerationBoundaryFreeze;
    sourceSpeech?: FormulaSourceSpeechCache[];
    view: { items: Array<{
      available: boolean;
      contentFingerprint: string;
      speechReference?: { speechCacheId: string | null } | null;
      sources: Array<{ bindingId: string; assetId: string; logicalCode: string | null; available: boolean; excluded: boolean }>;
    }> };
  },
  onlyCodes?: readonly string[],
): FormulaGenerationBoundaryGap {
  const wanted = onlyCodes ? new Set(onlyCodes) : null;
  const missingByCode: Record<string, number> = {};
  let missingSources = 0;
  const seen = new Set<string>();
  for (const item of snapshot.view.items) {
    if (!item.available) continue;
    for (const source of item.sources) {
      const code = source.logicalCode;
      if (!code || !source.available || source.excluded || (wanted && !wanted.has(code))) continue;
      const key = `${source.bindingId}:${code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const state = snapshot.boundaries?.byBinding[source.bindingId] ?? null;
      if (!frozenBoundaryIsGenerationReady(state)) {
        missingByCode[code] = (missingByCode[code] ?? 0) + 1;
        missingSources += 1;
        continue;
      }
      if (state!.version === 'luna_boundary_facts' && state!.route === 'speech_asr') {
        const frozenSpeech = snapshot.sourceSpeech?.some(entry =>
          entry.contentFingerprint === item.contentFingerprint && entry.status === 'transcribed'
          && entry.words.length > 0
          && formulaLunaAsrReferenceMatches(entry, state!.edges.start.reference ?? state!.edges.end.reference));
        if (!frozenSpeech) {
          missingByCode[code] = (missingByCode[code] ?? 0) + 1;
          missingSources += 1;
        }
      }
    }
  }
  return {
    missingCodes: Object.keys(missingByCode).sort((left, right) => left.localeCompare(right, 'en', { numeric: true })),
    missingByCode, missingSources,
  };
}
