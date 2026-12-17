/**
 * 封面全景/整体外观的纯启发式。只读消费已冻结的素材事实，不读库、不调模型、
 * 也不修改封面、画幅或渲染输入。带建议时间的结果只采用已有分析建议帧；
 * 「产品边缘/标题安全」不在名称推断范围内，必须人工看目标画幅预览。
 */

import { filenameShotScale } from './parse.ts';

export interface CoverRecommendationAnalysis {
  description?: string | null;
  durationUs?: number | null;
  /** 既有画面分析保存的代表帧；契约之外的值在读取时忽略，不拿 40% 等推算补位。 */
  coverFrameTimesUs?: readonly unknown[] | null;
}

export interface CoverCandidateSource {
  assetId: string;
  displayName?: string | null;
  sourceName?: string | null;
  logicalCode?: string | null;
  wide?: boolean;
  wideExperience?: boolean;
  /** 原片当前可用且仍在可编辑的冻结素材中。省略按 true 兼容。 */
  available?: boolean;
  excluded?: boolean;
  voiceOver?: boolean;
  analysis?: CoverRecommendationAnalysis | null;
}

export interface CoverCandidateClip {
  assetId: string;
  logicalCode?: string | null;
  hasSourceSpeech?: boolean;
  sourceInUs: number;
  sourceOutUs: number;
}

export interface CoverRecommendationCandidate {
  assetId: string;
  displayName: string;
  /** 仅取自已分析的建议帧；没有可靠帧时为 null，不猜时间。 */
  timeUs: number | null;
  /** 现有依据摘要，例如整体外观、全景体验、当前成片使用、降权原因。 */
  reason: string;
  reasons: string[];
  wide: boolean;
  wideExperience: boolean;
  available: boolean;
  unavailableReason: string | null;
}

export interface CoverRecommendationResult {
  candidates: CoverRecommendationCandidate[];
  /** 没有任何可用推荐时的原因；仍有手动选帧、标题与构图入口。 */
  unavailableReason: string | null;
}

export interface CoverRecommendationInput {
  pool: readonly CoverCandidateSource[];
  clips?: readonly CoverCandidateClip[];
}

export interface CoverDefaultBinding {
  assetId: string;
  sourceName?: string | null;
  logicalCode?: string | null;
  wide?: boolean;
  wideExperience?: boolean;
}

export interface CoverDefaultNote {
  source: { assetId: string };
  analysis?: {
    description?: string | null;
    durationUs?: number | null;
    coverFrameTimesUs?: readonly number[] | null;
  } | null;
}

export interface CoverDefaultClip {
  assetId: string;
  logicalCode?: string | null;
  hasSourceSpeech?: boolean;
  sourceInUs: number;
  sourceOutUs: number;
}

export interface CoverDefaultInput {
  bindings: readonly CoverDefaultBinding[];
  notes?: readonly CoverDefaultNote[];
  clips: readonly CoverDefaultClip[];
}

export interface PickedDefaultCover {
  assetId: string;
  timeUs: number;
}

const NAME_OVERALL_APPEARANCE = /整体外观/u;
const NAME_PANORAMA = /全景/u;
const NAME_ANY_WIDE = /整体外观|全景/u;
const NAME_PERSON_PRIORITY = /单人出镜|人物使用|有人出镜|两人|模特/u;
const NAME_DESCRIPTION_WIDE = /全景|整体/u;
const NAME_VOICEOVER_CODE = /^VO/;

function positiveDuration(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** 只接受已有分析中的正整数建议帧，并排除明显超出已知素材时长的值。 */
function reliableFrameTime(analysis: CoverRecommendationAnalysis | null | undefined): number | null {
  if (!analysis || !Array.isArray(analysis.coverFrameTimesUs)) return null;
  const durationUs = positiveDuration(analysis.durationUs);
  for (const value of analysis.coverFrameTimesUs) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) continue;
    if (durationUs !== null && value >= durationUs) continue;
    return value;
  }
  return null;
}

function legacyUsageScore(name: string, description: string, code: string, hasSourceSpeech: boolean): number {
  let value = hasSourceSpeech || NAME_VOICEOVER_CODE.test(code) ? 100 : 0;
  if (NAME_PERSON_PRIORITY.test(name)) value += 8;
  if (/无人出镜/u.test(name)) value -= 8;
  if (NAME_ANY_WIDE.test(name)) value -= 6;
  if (NAME_DESCRIPTION_WIDE.test(description)) value -= 4;
  if (/^S/.test(code)) value -= 2;
  else if (/^P/.test(code)) value -= 1;
  return value;
}

/**
 * 生成封面的默认选法保持原行为：先按文件名形态从绑定里确定性地取一镜，
 * 没有匹配时才按原打分取时间轴内的镜头。保留旧版在没有分析帧时的 40% 兜底，
 * 这个兜底只属于默认选法，不会作为「可靠推荐时间」暴露给推荐列表。
 */
export function pickDefaultCover(
  input: CoverDefaultInput,
  pickWideIndex: (candidateCount: number) => number,
): PickedDefaultCover | null {
  const bindings = input.bindings;
  const notes = input.notes ?? [];
  const noteByAsset = new Map(notes.map(note => [note.source.assetId, note.analysis ?? null]));
  const wide = bindings.filter(binding => {
    const name = binding.sourceName ?? '';
    return /整体外观/u.test(name) && !/单人出镜|人物使用/u.test(name);
  });
  const candidates = wide.length ? wide : bindings.filter(binding => {
    const name = binding.sourceName ?? '';
    return /整体外观|全景/u.test(name) && !/单人出镜|人物使用/u.test(name);
  });
  if (candidates.length) {
    const binding = candidates[pickWideIndex(candidates.length)] ?? candidates[0];
    const analysis = noteByAsset.get(binding.assetId);
    const duration = analysis?.durationUs ?? 0;
    const times = analysis?.coverFrameTimesUs ?? [];
    const timeUs = times.find(time => time > 0) ?? Math.round(duration * 0.4);
    return { assetId: binding.assetId, timeUs };
  }
  const bindingByAsset = new Map(bindings.map(binding => [binding.assetId, binding]));
  const score = (clip: CoverDefaultClip): number => {
    const binding = bindingByAsset.get(clip.assetId);
    const code = binding?.logicalCode ?? clip.logicalCode ?? '';
    const name = binding?.sourceName ?? '';
    const description = noteByAsset.get(clip.assetId)?.description ?? '';
    return legacyUsageScore(name, description, code, clip.hasSourceSpeech === true);
  };
  const clip = [...input.clips].sort((left, right) => score(left) - score(right))[0] ?? input.clips[0];
  if (!clip) return null;
  return {
    assetId: clip.assetId,
    timeUs: Math.round(clip.sourceInUs + (clip.sourceOutUs - clip.sourceInUs) * 0.4),
  };
}

interface RankedCandidate {
  candidate: CoverRecommendationCandidate;
  bucket: number;
  fine: number;
  inputIndex: number;
}

/**
 * 对当前冻结素材池给出只读排序：整体外观的干净全景优先，其次全景体验、
 * 当前成片使用的普通镜头；带单人/人物使用或口播依据的素材降权。
 * 没有分析建议帧、原片不可用或已排除的素材明确标注不可用，不自行造时间。
 */
export function recommendCoverCandidates(input: CoverRecommendationInput): CoverRecommendationResult {
  const clips = input.clips ?? [];
  const usageByAsset = new Map<string, { hasSourceSpeech: boolean; logicalCode: string | null }>();
  for (const clip of clips) {
    const existing = usageByAsset.get(clip.assetId) ?? { hasSourceSpeech: false, logicalCode: null };
    if (clip.hasSourceSpeech === true) existing.hasSourceSpeech = true;
    if (!existing.logicalCode && clip.logicalCode) existing.logicalCode = clip.logicalCode;
    usageByAsset.set(clip.assetId, existing);
  }

  const seen = new Set<string>();
  const ranked: RankedCandidate[] = [];
  for (const source of input.pool) {
    if (!source.assetId || seen.has(source.assetId)) continue;
    seen.add(source.assetId);
    const usage = usageByAsset.get(source.assetId);
    const used = usage !== undefined;
    const name = `${source.sourceName ?? ''}`.trim() || `${source.displayName ?? ''}`.trim();
    const code = source.logicalCode ?? usage?.logicalCode ?? '';
    const description = source.analysis?.description ?? '';
    const explicitFlags = typeof source.wide === 'boolean' || typeof source.wideExperience === 'boolean';
    const personFocus = NAME_PERSON_PRIORITY.test(name);
    const wide = source.wide === true
      || (!explicitFlags && !personFocus && NAME_OVERALL_APPEARANCE.test(name));
    // 成片补镜用的全景标记会排除带模特的 S 类镜头，独立封面仍可按景别推荐。
    const wideExperience = source.wideExperience === true
      || (!wide && (filenameShotScale(name) === 'wide' || (!explicitFlags && NAME_PANORAMA.test(name))));
    if (!wide && !wideExperience && !used) continue;

    const voiceOver = source.voiceOver === true || NAME_VOICEOVER_CODE.test(code)
      || usage?.hasSourceSpeech === true || NAME_VOICEOVER_CODE.test(usage?.logicalCode ?? '');
    const clean = !personFocus && !voiceOver;
    const descriptionWide = NAME_DESCRIPTION_WIDE.test(description);

    let bucket: number;
    if (wide && clean) bucket = 0;
    else if (wideExperience && clean) bucket = 1;
    else if (used && clean) bucket = 2;
    else if (wide || wideExperience) bucket = 3;
    else bucket = 4;

    const reasons: string[] = [];
    const addReason = (reason: string) => { if (!reasons.includes(reason)) reasons.push(reason); };
    if (wide) addReason('整体外观');
    if (wideExperience) addReason('全景体验');
    if (bucket === 0) addReason('全景优先');
    if (bucket === 1) addReason('体验镜头');
    if (!clean && personFocus) addReason('单人／人物使用标注，降权');
    if (!clean && voiceOver) addReason('口播素材，降权');
    if (used) addReason('当前成片使用');
    if (!wide && !wideExperience && descriptionWide) addReason('已有描述提及全景／整体');
    if (!wide && !wideExperience && bucket === 2) addReason('成片备选');
    if (!reasons.length) addReason('素材池备选');

    let fine = 0;
    if ((!wide && !wideExperience && used) || !clean) {
      fine = legacyUsageScore(name, description, code, usage?.hasSourceSpeech === true);
      if (personFocus) fine += 8;
      if (voiceOver) fine += 100;
    }

    const timeUs = reliableFrameTime(source.analysis);
    let unavailableReason: string | null = null;
    if (source.excluded === true) unavailableReason = '素材已排除出本批次';
    else if (source.available === false) unavailableReason = '素材当前不可用';
    else if (!source.analysis) unavailableReason = '缺少画面分析，无法给出可靠建议帧';
    else if (timeUs === null) unavailableReason = '画面分析没有可用的封面建议帧';
    const available = unavailableReason === null && timeUs !== null;
    const displayName = source.displayName?.trim() || source.sourceName?.trim() || source.assetId;
    const candidate: CoverRecommendationCandidate = {
      assetId: source.assetId,
      displayName,
      timeUs,
      reason: reasons.join(' · '),
      reasons,
      wide,
      wideExperience,
      available,
      unavailableReason,
    };
    ranked.push({ candidate, bucket, fine, inputIndex: ranked.length });
  }

  ranked.sort((left, right) => (
    Number(right.candidate.available) - Number(left.candidate.available)
    || left.bucket - right.bucket
    || left.fine - right.fine
    || left.inputIndex - right.inputIndex
  ));
  const candidates = ranked.map(item => item.candidate);
  const available = candidates.filter(candidate => candidate.available);
  let unavailableReason: string | null = null;
  if (available.length === 0) {
    if (candidates.length === 0) {
      unavailableReason = input.pool.length === 0
        ? '当前素材池为空，请手动选择封面'
        : '素材池中没有全景素材或已在成片中使用过的镜头，仍可手动选择封面';
    } else {
      const reasons = [...new Set(candidates
        .map(candidate => candidate.unavailableReason)
        .filter((reason): reason is string => Boolean(reason)))];
      unavailableReason = `暂无可靠推荐：${reasons.join('；')}`;
    }
  }
  return { candidates, unavailableReason };
}
