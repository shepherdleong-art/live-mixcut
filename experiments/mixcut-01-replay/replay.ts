/**
 * 工单 01 · 确定性合成重放/评估器。
 *
 * 给定同一组合成夹具 + 固定模型返回，重复运行必须得到相同的主镜、补镜、
 * 缺镜及原因。重放走生产纯计算模块：
 *   parseFormulaLineMatchingResponse → evaluateFormulaLines → resolveFormulaLineMatches
 *   → assignFormulaVoice → arrangeFormulaTime → validateFormulaShortFilm
 *
 * 不读真实素材、不连数据库、不调任何真实供应商；每次调用只消耗内存与本地 CPU。
 */
import { createHash } from 'node:crypto';
import {
  formulaLineNeedsAction,
  parseFormulaLineMatchingResponse,
  type FormulaLineMatch,
  type FormulaLineMatchCandidate,
  type FormulaLineMatchMaterial,
  type FormulaLineJudgmentLine,
  type FormulaLineManualChoices,
  type FormulaLineSourceLine,
} from '../../lib/live-mixcut/formula/line-matching.ts';
import {
  evaluateFormulaLines,
  resolveFormulaLineMatches,
} from '../../lib/live-mixcut/formula/line-matching.ts';
import {
  arrangeFormulaTime,
  assignFormulaVoice,
  validateFormulaShortFilm,
  type NarrationTake,
  type SchedulingFile,
  type SchedulingLineTake,
  type SchedulingSlotMaterial,
  type TimelinePlan,
  type VoicePlan,
} from '../../lib/live-mixcut/scheduling/index.ts';
import type { ViralPlatform } from '../../lib/live-mixcut/viral/platforms.ts';
import {
  MIXCUT_BASELINE_STAGES,
  MixcutInstrumentation,
  type MixcutInstrumentationSnapshot,
} from './instrumentation.ts';
import type {
  MixcutSyntheticCase,
  MixcutSyntheticJudgmentLine,
  MixcutSyntheticManualRules,
  MixcutSyntheticMaterial,
} from './fixtures.ts';

const US = 1_000_000;
const MODEL_IDENTITY = { id: 'synthetic-mixcut-01', name: '合成固定返回', model: 'mixcut-01-fixed' };

export interface ReplayLineResult {
  lineIndex: number;
  text: string;
  status: FormulaLineMatch['status'];
  code: string | null;
  assetId: string | null;
  score: number | null;
  takeInUs: number | null;
  takeOutUs: number | null;
  source: FormulaLineMatch['source'];
  reason: string;
  missing: string | null;
  candidates: Array<{
    code: string;
    assetId: string;
    score: number;
    eligible: boolean;
    rejectedReason: string | null;
    takeInUs: number | null;
    takeOutUs: number | null;
  }>;
}

export interface ReplayTimelineClipSummary {
  kind: string;
  logicalCode: string;
  assetId: string;
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  lineIndexes: number[];
  fillerCause?: string;
}

export interface ReplayGapSummary {
  lineIndex: number;
  status: string;
  text: string;
  missing: string | null;
  reason: string;
  timelineStartUs: number;
  timelineEndUs: number;
}

export interface ReplayCaseResult {
  caseId: string;
  title: string;
  family: string;
  recoverability: 'replayable' | 'unrecoverable';
  provenanceNote: string;
  modelCalls: number;
  modelRetries: number;
  modelFailures: number;
  cacheHits: number;
  lines: ReplayLineResult[];
  clips: ReplayTimelineClipSummary[];
  gaps: ReplayGapSummary[];
  marks: unknown[];
  warnings: string[];
  validationProblems: string[];
  totalDurationUs: number;
  totalFrames: number;
  lineCodes: Array<string | null>;
  statuses: string[];
  /** 结果规范化摘要；同一输入重复运行必须一致。 */
  deterministicHash: string;
  instrumentation: MixcutInstrumentationSnapshot;
  elapsedMs: number;
}

export interface ReplaySuiteResult {
  version: 'mixcut-01-replay/1';
  generatedAt: string;
  cases: ReplayCaseResult[];
  unrecoverable: Array<{ caseId: string; family: string; note: string }>;
  /** 断言失败明细；空的表示全部通过。 */
  failures: Array<{ caseId: string; description: string }>;
  /** 套件整体哈希（去掉时间/耗时字段），用于重复运行一致性断言。 */
  deterministicHash: string;
  totals: {
    cases: number;
    replayable: number;
    unrecoverable: number;
    modelCalls: number;
    retries: number;
    failures: number;
    gaps: number;
    assertions: number;
    assertionsPassed: number;
  };
}

function materialToLineMaterial(material: MixcutSyntheticMaterial): FormulaLineMatchMaterial {
  return {
    code: material.code,
    assetId: material.assetId,
    contentFingerprint: `synthetic-fp:${material.assetId}`,
    sourceName: material.fileName,
    bindingId: `binding:${material.assetId}`,
    disabled: material.disabled ?? false,
    excluded: material.excluded ?? false,
    available: material.available ?? (!(material.disabled ?? false) && !(material.excluded ?? false)),
    description: material.description,
    sellingPoints: [...material.sellingPoints],
    actionLabels: [...material.actionLabels],
    action: material.action ? {
      seen: material.action.seen,
      startUs: material.action.startUs,
      doneUs: material.action.doneUs,
      endUs: material.action.endUs,
    } : null,
    usableInUs: material.usableInUs,
    usableOutUs: material.usableOutUs,
    durationUs: material.durationUs,
    platforms: material.platforms as unknown as ViralPlatform[],
    voiceOver: material.voiceOver,
    plannedLine: material.plannedLine,
    speech: material.speech,
    wide: material.wide,
    wideExperience: material.wideExperience,
    folders: [...material.folders],
    group: null,
    actionKind: material.action?.kind ?? null,
  };
}

function sourceLinesOf(testCase: MixcutSyntheticCase): FormulaLineSourceLine[] {
  return testCase.script.bodyText.split('\n').map(text => text.trim()).filter(Boolean).map((text, lineIndex) => ({
    lineIndex,
    text,
    paragraph: /[？?]$/.test(text) ? 'hook' : /点|链接|关注|下单|评论/.test(text) ? 'cta' : 'selling_point',
  }));
}

function manualChoicesOf(manual: MixcutSyntheticManualRules | undefined, materials: readonly MixcutSyntheticMaterial[]): FormulaLineManualChoices {
  const fixed = new Map<number, { assetId: string; code: string }>();
  const primary = new Map<string, string>();
  for (const item of manual?.fixed ?? []) fixed.set(item.lineIndex, { assetId: item.assetId, code: item.code });
  for (const item of manual?.primary ?? []) primary.set(item.logicalCode, item.assetId);
  void materials;
  return { fixed, primary };
}

interface ModelTurn {
  lines: MixcutSyntheticJudgmentLine[];
  attempts: number;
  retries: number;
  failures: number;
  cacheHits: number;
}

/**
 * 固定模型返回：按夹具的 modelFailure 模式模拟一次/始终失败与一次重试。
 * 不发起网络调用。
 */
function runFixedModel(testCase: MixcutSyntheticCase): ModelTurn {
  const failure = testCase.modelFailure;
  const maxAttempts = 2;
  const turnLines: MixcutSyntheticJudgmentLine[] = [];
  let attempts = 0;
  let retries = 0;
  let failures = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts += 1;
    if (failure && (failure.mode === 'always' || (failure.mode === 'timeout-once' && attempt === 1) || (failure.mode === 'invalid-once' && attempt === 1))) {
      failures += 1;
      if (attempt < maxAttempts) { retries += 1; continue; }
      break;
    }
    if (!turnLines.length) turnLines.push(...testCase.modelReturn);
    break;
  }
  return { lines: turnLines, attempts, retries, failures, cacheHits: 0 };
}

function toSchedulingFile(material: MixcutSyntheticMaterial,
  take: { inUs: number | null; outUs: number | null } | null): SchedulingFile {
  const usableInUs = material.usableInUs ?? 0;
  const usableOutUs = material.usableOutUs ?? material.durationUs;
  return {
    assetId: material.assetId,
    contentFingerprint: `synthetic-fp:${material.assetId}`,
    fileName: material.fileName,
    logicalCode: material.code,
    durationUs: material.durationUs,
    usableInUs,
    usableOutUs,
    speech: material.speech && material.voiceOver ? {
      text: material.speech.text ?? '',
      words: [],
      startUs: material.speech.inUs ?? 0,
      endUs: material.speech.outUs ?? 0,
    } : null,
    action: material.action ? {
      startUs: material.action.startUs,
      doneUs: material.action.doneUs,
      endUs: material.action.endUs,
      seen: material.action.seen,
    } : null,
    ...(take && take.inUs !== null && take.outUs !== null
      ? { matchRange: { inUs: take.inUs, outUs: take.outUs } } : {}),
    visualEvidence: material.description,
  };
}

function narrationsFor(testCase: MixcutSyntheticCase, plan: VoicePlan): NarrationTake[] {
  return plan.lines.filter(line => !line.fate).map(line => {
    const explicit = testCase.narrationSeconds?.[line.index];
    const seconds = explicit ?? Math.max(1, Math.round((line.text.replace(/[，。！？,.!?\s]/g, '').length / 4.1) * 100) / 100);
    const durationUs = Math.round(seconds * US);
    return { lineIndex: line.index, text: line.text, durationUs, words: [] };
  });
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalize(item)]));
  }
  return value;
}

function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(value))).digest('hex');
}

export interface ReplayOptions {
  /** 每次重放使用的时钟（单调）；缺省用 performance.now。 */
  now?: () => number;
}

/** 重放单个合成夹具。 */
export function replaySyntheticCase(testCase: MixcutSyntheticCase, options: ReplayOptions = {}): ReplayCaseResult {
  const instrumentation = new MixcutInstrumentation({ now: options.now });
  const started = (options.now ?? (() => performance.now()))();

  if (testCase.provenance.recoverability === 'unrecoverable') {
    // PS838：本机没有关联逐句配镜记录，不能还原原始候选/分数/选片；只保留方向回归夹具的合成重放。
  }

  const lines = sourceLinesOf(testCase);
  const materials = testCase.materials.map(materialToLineMaterial);
  const manual = manualChoicesOf(testCase.manualRules, testCase.materials);
  const platform = testCase.script.platform as unknown as ViralPlatform;

  const codes = new Set(materials.map(material => material.code));
  const model = runFixedModel(testCase);
  const payloadOf = (linesToUse: readonly MixcutSyntheticJudgmentLine[]) => ({
    lines: linesToUse.map(item => ({
      lineIndex: item.lineIndex,
      candidates: item.candidates.map(candidate => ({
        code: candidate.code,
        score: candidate.score,
        subject: candidate.subject ?? null,
        detail: candidate.detail ?? null,
        action: candidate.action ?? null,
        moment: candidate.moment ?? null,
      })),
    })),
  });
  const firstParse = instrumentation.measure('line_matching', () =>
    testCase.modelFailure?.mode === 'invalid-once'
      ? null // 第一次返回无效，触发一次重试。
      : parseFormulaLineMatchingResponse(payloadOf(model.lines), { lines, codes }) ?? []);
  const parsed = firstParse ?? parseFormulaLineMatchingResponse(payloadOf(model.lines), { lines, codes }) ?? [];
  // need 来自夹具的显式需求（解析器只从首个候选的字段派生）。
  const judgment: FormulaLineJudgmentLine[] = lines.map(line => {
    const synthesized = parsed.find(item => item.lineIndex === line.lineIndex);
    const explicit = testCase.modelReturn.find(item => item.lineIndex === line.lineIndex);
    const need = {
      subject: explicit?.need?.subject ?? synthesized?.need.subject ?? null,
      detail: explicit?.need?.detail ?? synthesized?.need.detail ?? null,
      action: explicit?.need?.action ?? synthesized?.need.action ?? null,
    };
    return {
      lineIndex: line.lineIndex,
      text: line.text,
      paragraph: line.paragraph,
      need,
      candidates: synthesized?.candidates ?? [],
    };
  });
  const evaluated = evaluateFormulaLines(lines, judgment, materials, {
    platform, voiceMode: testCase.voiceMode, fixed: manual.fixed,
  });
  const usage = new Map<string, number>();
  const matches: FormulaLineMatch[] = resolveFormulaLineMatches({
    lines: evaluated, copyIndex: 1, scriptNumber: testCase.script.scriptNumber,
    platform, usage, manual,
  });

  // 定声音 + 排时间：把逐句匹配的结果转成排片输入。
  const byCode = new Map<string, MixcutSyntheticMaterial>();
  for (const material of testCase.materials) if (!byCode.has(material.code)) byCode.set(material.code, material);
  const nonVoMaterials: SchedulingSlotMaterial[] = testCase.materials
    .filter(material => !material.voiceOver)
    .map(material => ({
      logicalCode: material.code,
      kind: material.code.replace(/\d+$/, ''),
      files: [toSchedulingFile(material, null)],
      isVo: false,
      voLine: material.plannedLine,
      wide: material.wide,
      wideExperience: material.wideExperience,
      platforms: material.platforms as unknown as string[],
      folders: material.folders as SchedulingSlotMaterial['folders'],
    }));
  const voiceMaterials: SchedulingSlotMaterial[] = testCase.materials
    .filter(material => material.voiceOver)
    .map(material => ({
      logicalCode: material.code,
      kind: material.code.replace(/\d+$/, ''),
      files: [toSchedulingFile(material, null)],
      isVo: true,
      voLine: material.plannedLine,
      wide: material.wide,
      wideExperience: material.wideExperience,
      platforms: material.platforms as unknown as string[],
      folders: material.folders as SchedulingSlotMaterial['folders'],
    }));
  const lineTakes: SchedulingLineTake[] = matches.map(match => {
    const candidates: SchedulingFile[] = [];
    const seen = new Set<string>();
    for (const candidate of match.candidates) {
      if (!candidate.eligible || seen.has(candidate.assetId)) continue;
      const base = byCode.get(candidate.code)
        ?? testCase.materials.find(item => item.assetId === candidate.assetId);
      if (!base) continue;
      seen.add(candidate.assetId);
      candidates.push(toSchedulingFile(base, { inUs: candidate.takeInUs, outUs: candidate.takeOutUs }));
    }
    return {
      lineIndex: match.lineIndex,
      manual: match.source === 'manual',
      text: match.text,
      takeInUs: match.takeInUs,
      takeOutUs: match.takeOutUs,
      missing: match.missing,
      candidates,
    };
  });
  const formulaCodes = matches.map(match => match.code ?? '');
  const schedulingMaterials: SchedulingSlotMaterial[] = [...nonVoMaterials, ...voiceMaterials];
  const schedulingScript = {
    scriptNumber: testCase.script.scriptNumber,
    copyIndex: 1,
    lines: lines.map(line => line.text),
    codes: formulaCodes,
  };
  const plan = instrumentation.measure('voice_assignment', () => assignFormulaVoice({
    script: schedulingScript,
    materials: schedulingMaterials,
    judgment: null,
    voiceMode: testCase.voiceMode,
    lineTakes,
  }));
  const narrations = narrationsFor(testCase, plan);
  const timeline: TimelinePlan = instrumentation.measure('scheduling', () => arrangeFormulaTime({
    plan,
    materials: schedulingMaterials,
    narrations,
    judgment: null,
    scriptNumber: testCase.script.scriptNumber,
    copyIndex: 1,
    lineTakes,
  }));
  // 配音是合成时长，不产生真实数字音频；只记录调用数（0）。
  instrumentation.record('narration', 0, { calls: 0, note: '合成配音时长，无真实 TTS 调用' });
  const validationProblems = validateFormulaShortFilm({ plan, timeline, materials: schedulingMaterials });

  const resultLines: ReplayLineResult[] = matches.map((match, index) => ({
    lineIndex: match.lineIndex,
    text: match.text,
    status: match.status,
    code: match.code,
    assetId: match.assetId,
    score: match.score,
    takeInUs: match.takeInUs,
    takeOutUs: match.takeOutUs,
    source: match.source,
    reason: match.reason,
    missing: match.missing,
    candidates: match.candidates.map((candidate: FormulaLineMatchCandidate) => ({
      code: candidate.code,
      assetId: candidate.assetId,
      score: candidate.score,
      eligible: candidate.eligible,
      rejectedReason: candidate.rejectedReason,
      takeInUs: candidate.takeInUs,
      takeOutUs: candidate.takeOutUs,
    })),
  }));

  const clips: ReplayTimelineClipSummary[] = timeline.clips.map(clip => ({
    kind: clip.kind,
    logicalCode: clip.logicalCode,
    assetId: clip.assetId,
    sourceInUs: clip.sourceInUs,
    sourceOutUs: clip.sourceOutUs,
    timelineStartUs: clip.timelineStartUs,
    timelineEndUs: clip.timelineEndUs,
    lineIndexes: [...clip.lineIndexes],
    ...(clip.fillerCause ? { fillerCause: clip.fillerCause } : {}),
  }));
  const gaps: ReplayGapSummary[] = (timeline.lineGaps ?? []).map(gap => ({
    lineIndex: gap.lineIndex,
    status: gap.status,
    text: gap.text,
    missing: gap.missing,
    reason: gap.reason,
    timelineStartUs: gap.timelineStartUs,
    timelineEndUs: gap.timelineEndUs,
  }));
  const elapsedMs = Math.round(((options.now ?? (() => performance.now()))() - started) * 1000) / 1000;

  const stableResult = {
    caseId: testCase.id,
    lines: resultLines.map(line => ({
      lineIndex: line.lineIndex, status: line.status, code: line.code, score: line.score,
      takeInUs: line.takeInUs, takeOutUs: line.takeOutUs, source: line.source,
      reason: line.reason, missing: line.missing,
      candidates: line.candidates,
    })),
    clips: clips.map(clip => ({
      kind: clip.kind, logicalCode: clip.logicalCode, assetId: clip.assetId,
      sourceInUs: clip.sourceInUs, sourceOutUs: clip.sourceOutUs,
      timelineStartUs: clip.timelineStartUs, timelineEndUs: clip.timelineEndUs,
      lineIndexes: clip.lineIndexes, fillerCause: clip.fillerCause ?? null,
    })),
    gaps: gaps.map(gap => ({
      lineIndex: gap.lineIndex, status: gap.status, missing: gap.missing, reason: gap.reason,
      timelineStartUs: gap.timelineStartUs, timelineEndUs: gap.timelineEndUs,
    })),
    totalDurationUs: timeline.totalDurationUs,
    totalFrames: timeline.totalFrames,
    validationProblems,
  };
  return {
    caseId: testCase.id,
    title: testCase.title,
    family: testCase.provenance.family,
    recoverability: testCase.provenance.recoverability,
    provenanceNote: testCase.provenance.note,
    modelCalls: model.attempts,
    modelRetries: model.retries,
    modelFailures: model.failures,
    cacheHits: model.cacheHits,
    lines: resultLines,
    clips,
    gaps,
    marks: timeline.marks,
    warnings: timeline.warnings,
    validationProblems,
    totalDurationUs: timeline.totalDurationUs,
    totalFrames: timeline.totalFrames,
    lineCodes: matches.map(match => match.code),
    statuses: matches.map(match => match.status),
    deterministicHash: hashOf(stableResult),
    instrumentation: instrumentation.snapshot(),
    elapsedMs,
  };
}

/** 重放整个合成套件并评估每个夹具的验收断言。 */
export function replaySyntheticSuite(cases: readonly MixcutSyntheticCase[], options: ReplayOptions = {}): ReplaySuiteResult {
  const results = cases.map(testCase => replaySyntheticCase(testCase, options));
  let assertionsPassed = 0;
  let assertionsTotal = 0;
  const failures: Array<{ caseId: string; description: string }> = [];
  for (const testCase of cases) {
    const result = results.find(item => item.caseId === testCase.id)!;
    const expected = testCase.expected;
    const check = (condition: boolean, description: string) => {
      assertionsTotal += 1;
      if (condition) { assertionsPassed += 1; return; }
      // 不在重放阶段抛错，把失败写进报告，便于评估器一次列出全部问题。
      failures.push({ caseId: testCase.id, description });
    };
    check(result.validationProblems.length === 0, '排片校验零问题');
    check(JSON.stringify(result.lineCodes) === JSON.stringify(expected.lineCodes), '主镜头编号顺序一致');
    check(JSON.stringify(result.statuses) === JSON.stringify(expected.statuses), '每句状态一致');
    if (expected.takeInUs) {
      for (const [index, value] of Object.entries(expected.takeInUs)) {
        check(result.lines[Number(index)]?.takeInUs === value, `第 ${Number(index) + 1} 句 takeInUs`);
      }
    }
    if (expected.takeOutUs) {
      for (const [index, value] of Object.entries(expected.takeOutUs)) {
        check(result.lines[Number(index)]?.takeOutUs === value, `第 ${Number(index) + 1} 句 takeOutUs`);
      }
    }
    if (expected.lineGaps) {
      check(JSON.stringify(result.gaps.map(gap => ({ lineIndex: gap.lineIndex, status: gap.status })))
        === JSON.stringify(expected.lineGaps), '缺口句与状态一致');
    }
    if (expected.reasonIncludes) {
      for (const [index, text] of Object.entries(expected.reasonIncludes)) {
        check((result.lines[Number(index)]?.reason ?? '').includes(text), `第 ${Number(index) + 1} 句原因包含 ${text}`);
      }
    }
  }
  const deterministicHash = hashOf(results.map(item => ({
    caseId: item.caseId,
    deterministicHash: item.deterministicHash,
    lineCodes: item.lineCodes,
    statuses: item.statuses,
  })));
  return {
    version: 'mixcut-01-replay/1',
    generatedAt: new Date().toISOString(),
    cases: results,
    unrecoverable: results
      .filter(item => item.recoverability === 'unrecoverable')
      .map(item => ({ caseId: item.caseId, family: item.family, note: item.provenanceNote })),
    failures,
    deterministicHash,
    totals: {
      cases: results.length,
      replayable: results.filter(item => item.recoverability === 'replayable').length,
      unrecoverable: results.filter(item => item.recoverability === 'unrecoverable').length,
      assertions: assertionsTotal,
      modelCalls: results.reduce((sum, item) => sum + item.modelCalls, 0),
      retries: results.reduce((sum, item) => sum + item.modelRetries, 0),
      failures: results.reduce((sum, item) => sum + item.modelFailures, 0),
      gaps: results.reduce((sum, item) => sum + item.gaps.length, 0),
      assertionsPassed,
    },
  };
}

export { MIXCUT_BASELINE_STAGES };
