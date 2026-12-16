import type { VideoEffectiveBoundary } from './adapters/video-analysis.ts';
import { FORMAL_TAIL_POLICY, INLINE_FORMAL_TAIL_METHOD } from './luna-boundary/formal-tail.ts';
import {
  CURRENT_LUNA_FINAL_METHOD,
  isCurrentLunaFinalMethod,
  lunaFinalMethodIssue,
} from './luna-boundary/final-method.ts';
import {
  FINAL_EDIT_FPS,
  MIN_EFFECTIVE_RANGE_FRAMES,
  alignRangeInwardToFrames,
  timeUsToFrameCeil,
} from './render-contract.ts';
import { BOUNDARY_SPEECH_HEAD_MARGIN_US } from '../live-mixcut/source-speech-clean.ts';

export const AUTOMATIC_VIDEO_BOUNDARY_METHOD = 'filming-commands/1';
/** 版本化自动边界事实；与旧拍摄口令策略、画面观察方法分别演进。 */
export const LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD = 'luna-boundary-facts/1';
const TRIM_US = 1_000_000;
const ASR_PADDING_US = 200_000;
const UTTERANCE_GAP_US = 250_000;
/**
 * 解析端接受模型给的秒数时允许 5 毫秒的取整余量（`timeUs`），
 * 回读校验必须用同一余量，否则「解析时能过、回读时判非法」会把
 * 一段真实可用的素材卡成待处理。这里只用于边界位置/不确定区间，
 * 成片取用范围仍由 `renderRangeUs` 向内对齐，不受余量影响。
 */
export const BOUNDARY_TIME_TOLERANCE_US = 5_000;

export interface FilmingCommand { text: string; startUs: number; endUs: number }
export interface BoundarySpeech {
  status: 'transcribed' | 'no_speech' | 'no_audio_stream';
  text: string;
  words: FilmingCommand[];
}
export type BoundaryAudioStatus = BoundarySpeech['status'] | 'pending' | 'unconfigured' | 'failed' | 'invalid_timestamps';
export interface AutomaticVideoBoundaryPolicy {
  method: typeof AUTOMATIC_VIDEO_BOUNDARY_METHOD;
  defaultTrimUs: number;
  audioStatus: BoundaryAudioStatus;
  startSource: 'command' | 'default';
  endSource: 'command' | 'default';
  startCommand: FilmingCommand | null;
  endCommand: FilmingCommand | null;
}

export interface VideoAutomaticBoundaryRange { startUs: number; endUs: number }

/**
 * 自动边界的新事实版本。
 *
 * `speech_asr` 表示已确认口播并采用合法词级时间；两个 non_speech 分支分别表示
 * Luna 复核内缩和现场口令组合。人工范围不进入这里，只作为独立输入/结果保存。
 */
export type VideoAutomaticBoundaryRoute =
  | 'speech_asr'
  | 'non_speech_visual_inset'
  | 'non_speech_commands'
  | 'non_speech_mixed_commands'
  | 'unknown';

/** complete 之外的状态都不得被读取成一个完整有效片段。 */
export type VideoAutomaticBoundaryFactsStatus = 'complete' | 'needs_evidence' | 'needs_manual' | 'failed';
export type VideoAutomaticBoundaryStageStatus = 'complete' | 'pending' | 'failed' | 'not_required';
export type VideoAutomaticBoundaryAsrStatus =
  | 'complete' | 'not_applicable' | 'pending' | 'unconfigured' | 'invalid_timestamps' | 'failed';

export const COMBINED_VISUAL_BOUNDARY_METHOD = 'material-visual-boundary/1';
export const MERGED_OPENING_POLICY = 'merged-opening-command/1';

export function factsUseMergedOpeningPolicy(
  facts: { cacheIdentity?: { methods?: { opening?: string } } } | null | undefined,
): boolean {
  return facts?.cacheIdentity?.methods?.opening === MERGED_OPENING_POLICY;
}

export type VideoAutomaticBoundaryReferenceKind =
  | 'coarse_location' | 'start_review' | 'end_review' | 'visual_analysis' | 'asr' | 'filming_command';

export interface VideoAutomaticBoundaryReference {
  kind: VideoAutomaticBoundaryReferenceKind;
  method: string;
  cacheKey: string;
}

export interface VideoAutomaticBoundaryCoarseLocation {
  status: VideoAutomaticBoundaryStageStatus;
  method: string | null;
  rangeUs: VideoAutomaticBoundaryRange | null;
  /** New facts distinguish a confidently located range from an uncertain review candidate. */
  rangeStatus?: 'confident' | 'uncertain' | 'no_usable' | null;
  reference: VideoAutomaticBoundaryReference | null;
  message: string | null;
}

export interface VideoAutomaticBoundaryReviewStage {
  /** uncertain 只表示模型明确无法判断，不能与调用失败混为一谈。 */
  status: VideoAutomaticBoundaryStageStatus | 'uncertain';
  method: string | null;
  windowUs: VideoAutomaticBoundaryRange | null;
  endpointUs: number | null;
  /** 保留端点复核时的不确定区间；complete 后仍可用于追溯。 */
  uncertaintyUs?: VideoAutomaticBoundaryRange | null;
  /** 未由模型直接给点，而是由观察到的状态边缘或不确定区间保守合成。 */
  resolution?: 'bounded_uncertainty' | 'observed_formal_edge' | null;
  keepFormalTail?: true;
  reference: VideoAutomaticBoundaryReference | null;
  message: string | null;
}

export interface VideoAutomaticBoundaryCleanedAsr {
  text: string;
  wordRangeUs: VideoAutomaticBoundaryRange | null;
  removedHead: string[];
  removedTail: string[];
  headCutEndUs: number | null;
  tailCutStartUs: number | null;
}

export interface VideoAutomaticBoundaryAsr {
  status: VideoAutomaticBoundaryAsrStatus;
  reference: VideoAutomaticBoundaryReference | null;
  wordRangeUs: VideoAutomaticBoundaryRange | null;
  cleaned: VideoAutomaticBoundaryCleanedAsr | null;
  message: string | null;
}

export interface VideoAutomaticBoundaryCommand extends FilmingCommand {
  reference: VideoAutomaticBoundaryReference | null;
}

export type VideoAutomaticBoundaryEdgeSource = 'filming_command' | 'visual_review_inset' | 'asr_cleaned';
export type VideoAutomaticBoundaryEdgeStatus = 'resolved' | 'pending' | 'failed';

/** 两个端点分别保留依据、原值、确定性偏移和最终值。 */
export interface VideoAutomaticBoundaryEdge {
  source: VideoAutomaticBoundaryEdgeSource;
  status: VideoAutomaticBoundaryEdgeStatus;
  basisUs: number | null;
  offsetUs: number | null;
  finalUs: number | null;
  reference: VideoAutomaticBoundaryReference | null;
  reason: string;
}

export interface VideoAutomaticBoundaryAudio {
  status: BoundaryAudioStatus;
  checked: boolean;
  reference: VideoAutomaticBoundaryReference | null;
  message: string | null;
}

export interface VideoAutomaticBoundaryFailure {
  stage: 'coarse_location' | 'start_review' | 'end_review' | 'asr' | 'finalization';
  code: string;
  message: string;
}

/**
 * 底层证据身份。同一内容可复用图片/ASR/端点证据，但仍须核对实际提供方、
 * 模型、方法版本和视频流时间，不能只看内容指纹。
 */
export interface VideoAutomaticBoundaryCacheIdentity {
  reviewEvidence?: { method: string; sourceId: string };
  method: string;
  projectTaskScope: string;
  contentFingerprint: string;
  videoStream: {
    startUs: number;
    endUs: number;
    durationUs: number;
    frameRate: number | null;
    variableFrameRate: boolean | null;
  };
  provider: { id: string; model: string; executionScope: string };
  methods: {
    coarse: string | null;
    startReview: string | null;
    endReview: string | null;
    prompt: string | null;
    sampling: string | null;
    motion: string | null;
    parser: string | null;
    asr: string | null;
    formalTail?: typeof FORMAL_TAIL_POLICY;
    opening?: typeof MERGED_OPENING_POLICY;
  };
}

export type VideoAutomaticBoundarySpeechTypeSource =
  | 'manual'
  | 'planned_line'
  | 'legacy_code'
  | 'vision_observation'
  | 'audio'
  | 'vision_audio'
  | 'unknown';

/**
 * 绑定级输入与底层证据分开保存。同内容的不同绑定可以有不同计划台词、
 * 人工口播修正或人工范围修订，不能把最终结果串写到另一条绑定。
 */
export interface VideoAutomaticBoundaryBindingInputs {
  method: string;
  speechType: 'speech' | 'non_speech' | 'unknown';
  speechTypeSource: VideoAutomaticBoundarySpeechTypeSource;
  plannedLine: string | null;
  asrCleaningMethod: string | null;
  manualRangeRevision: number | null;
}

/**
 * 一份版本化的自动边界事实。粗定位、两端复核、ASR、现场口令和最终计算
 * 分别留痕；`reviewedRangeUs` 是应用一秒内缩前的范围，`finalRangeUs` 是
 * 确定性计算后的最终范围。重复读取只能采用这里的结果，不得再次内缩。
 */
export interface VideoAutomaticBoundaryFacts {
  method: typeof LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD;
  status: VideoAutomaticBoundaryFactsStatus;
  route: VideoAutomaticBoundaryRoute;
  durationUs: number;
  coarseLocation: VideoAutomaticBoundaryCoarseLocation;
  startReview: VideoAutomaticBoundaryReviewStage;
  endReview: VideoAutomaticBoundaryReviewStage;
  reviewedRangeUs: VideoAutomaticBoundaryRange | null;
  asr: VideoAutomaticBoundaryAsr;
  commands: { start: VideoAutomaticBoundaryCommand | null; end: VideoAutomaticBoundaryCommand | null };
  edges: { start: VideoAutomaticBoundaryEdge; end: VideoAutomaticBoundaryEdge };
  /** 确定性决策的精确范围；可以不是 25 fps 帧边界。 */
  finalRangeUs: VideoAutomaticBoundaryRange | null;
  /** 成片实际取用的范围；由 finalRangeUs 向内对齐完整 25 fps 输出帧。 */
  renderRangeUs: VideoAutomaticBoundaryRange | null;
  audio: VideoAutomaticBoundaryAudio;
  /** 待补证据等可重试原因；与 failed 的异常分开。 */
  pendingReasons: string[];
  warnings: string[];
  failure: VideoAutomaticBoundaryFailure | null;
  cacheIdentity: VideoAutomaticBoundaryCacheIdentity;
  bindingInputs: VideoAutomaticBoundaryBindingInputs;
}

/** persisted boundary 的三种已确认语义；未知 policy 版本不会被猜成任一种。 */
export type StoredVideoEffectiveBoundaryVersion =
  | 'legacy_visual'
  | 'legacy_filming_commands'
  | 'luna_boundary_facts'
  | 'unknown';

export interface ReadAutomaticVideoBoundaryFactsResult {
  version: StoredVideoEffectiveBoundaryVersion;
  facts: VideoAutomaticBoundaryFacts | null;
  issues: string[];
}

function plain(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
}

const COUNTDOWN_START = /^(?:好|好的)?(?:321|三二一|21|二一|三秒|3|三)(?:action|开始|开拍|开始拍摄|start|go|走|zou|开|来|嚟|跑)$/;

/**
 * 现场口令词表。真实拍摄常说「三二一开」「三二一来」「卡」「OK」，
 * 这些在孤立成句时视为完整口令；普通「好」「可以」仍不裁切。
 */
function commandKind(text: string): 'start' | 'end' | null {
  // 「三秒走」是「三二一走」的常见 ASR 误听；「21走 / 二一走」常见于开头漏录「3」；
  // 「zou」是 ASR 把「走」拼成字母；「嚟」是粤语「来」的字形。都只在完整孤立成句时接受。
  if (COUNTDOWN_START.test(text) || /^(?:action|开拍|开始拍摄)$/.test(text)) {
    return 'start';
  }
  if (/^(?:(?:ok|好|好的)?(?:cut|咔|咔了|卡|卡了)(?:ok|哦)?|(?:好|好的)?(?:停止拍摄|结束拍摄|停机|ok))$/.test(text)) {
    return 'end';
  }
  return null;
}

/** A fused countdown provides an interval but no separate timestamp for the start cue. */
export function mergedCountdownConflictsWithVisualStart(command: FilmingCommand | null,
  words: readonly FilmingCommand[], visualStartUs: number | null): boolean {
  return Boolean(command && visualStartUs !== null && Number.isSafeInteger(visualStartUs) && visualStartUs >= 0
    && command.endUs - Math.max(visualStartUs, command.startUs) >= TRIM_US
    && COUNTDOWN_START.test(plain(command.text))
    && words.some(word => word.startUs === command.startUs && word.endUs === command.endUs
      && plain(word.text) === plain(command.text)));
}

export interface ReadBoundaryFilmingCommandsResult {
  valid: boolean;
  start: FilmingCommand | null;
  end: FilmingCommand | null;
}

/** Keep original word timestamps: never interpolate a command hidden inside a larger ASR token. */
export function readBoundaryFilmingCommands(
  speech: BoundarySpeech,
  durationUs: number,
  plannedLine: string,
): ReadBoundaryFilmingCommandsResult {
  const words = speech.words.filter(word => plain(word.text));
  const normalized = words.map(word => plain(word.text));
  const invalid = Boolean(plain(speech.text)) && plain(speech.text) !== normalized.join('')
    || words.some((word, index) => !Number.isSafeInteger(word.startUs) || !Number.isSafeInteger(word.endUs)
    || word.startUs < 0 || word.endUs <= word.startUs || word.endUs > durationUs
    || (index > 0 && word.startUs < words[index - 1].endUs));
  if (invalid) return { valid: false, start: null, end: null };
  const planned = plain(plannedLine);
  // Punctuation helps when ASR returns adjacent word timestamps without silence.
  // Only use text offsets when the transcript and timed words agree exactly.
  const breaks = new Set<number>();
  let offset = 0;
  for (const char of speech.text.normalize('NFKC')) {
    if (/[,.!?;:，。！？；：\n]/u.test(char)) breaks.add(offset);
    offset += plain(char).length;
  }
  if (plain(speech.text) !== normalized.join('')) breaks.clear();
  const offsets = [0];
  for (const text of normalized) offsets.push(offsets.at(-1)! + text.length);
  const pauseBefore = (index: number) => index === 0
    || words[index].startUs - words[index - 1].endUs >= UTTERANCE_GAP_US;
  const pauseAfter = (index: number) => index === words.length - 1 || pauseBefore(index + 1);
  const isolatedBefore = (index: number) => pauseBefore(index) || breaks.has(offsets[index]);
  const isolatedAfter = (index: number) => pauseAfter(index) || breaks.has(offsets[index + 1]);
  const found: Array<FilmingCommand & { kind: 'start' | 'end' }> = [];
  for (let from = 0; from < words.length; from += 1) {
    if (!isolatedBefore(from)) continue;
    let joined = '';
    for (let to = from; to < Math.min(words.length, from + 10); to += 1) {
      if (to > from && words[to].startUs - words[to - 1].endUs > TRIM_US) break;
      joined += normalized[to];
      if (joined.length > 30) break;
      const kind = commandKind(joined);
      if (!kind || !isolatedAfter(to) || (planned && planned.includes(joined))) continue;
      // A bare OK can be a spoken preface such as "OK, come". Punctuation alone is insufficient.
      if (/^(?:好|好的)?ok$/.test(joined) && !(pauseBefore(from) && pauseAfter(to))) continue;
      found.push({ kind, text: words.slice(from, to + 1).map(word => word.text).join(' '),
        startUs: words[from].startUs, endUs: words[to].endUs });
    }
  }
  // 现场常见「第一次口令没开成、不停机再喊一次」。此时取最后一次开拍口令，
  // 并配对它之后的第一条停拍口令；没有停拍口令则只锁开拍端。
  const starts = found.filter(item => item.kind === 'start')
    .sort((a, b) => a.startUs - b.startUs || b.endUs - a.endUs);
  const ends = found.filter(item => item.kind === 'end')
    .sort((a, b) => a.startUs - b.startUs || b.endUs - a.endUs);
  const start = starts.at(-1) ?? null;
  const end = (start ? ends.find(item => item.startUs >= start.endUs) : ends[0]) ?? null;
  return { valid: true, start, end };
}

/** Current automatic policy. Manual ranges are applied by the caller, before this suggestion. */
export function resolveAutomaticVideoBoundary(input: {
  durationUs: number;
  speech?: BoundarySpeech | null;
  audioStatus?: BoundaryAudioStatus;
  plannedLine?: string | null;
}): VideoEffectiveBoundary {
  const speech = input.speech;
  const cues = speech?.status === 'transcribed'
    ? readBoundaryFilmingCommands(speech, input.durationUs, input.plannedLine ?? '')
    : { valid: true, start: null, end: null };
  const startUs = cues.start?.endUs ?? TRIM_US;
  const endUs = cues.end?.startUs ?? input.durationUs - TRIM_US;
  const policy: AutomaticVideoBoundaryPolicy = {
    method: AUTOMATIC_VIDEO_BOUNDARY_METHOD, defaultTrimUs: TRIM_US,
    audioStatus: !cues.valid ? 'invalid_timestamps' : speech?.status ?? input.audioStatus ?? 'pending',
    startSource: cues.start ? 'command' : 'default', endSource: cues.end ? 'command' : 'default',
    startCommand: cues.start, endCommand: cues.end,
  };
  const corrections: string[] = [];
  if (!cues.valid) corrections.push('原声时间戳无效，未采用口令时间；暂按首尾各裁 1 秒');
  const valid = Number.isSafeInteger(input.durationUs) && input.durationUs > 0
    && startUs >= 0 && endUs <= input.durationUs
    && Math.floor(endUs * FINAL_EDIT_FPS / 1_000_000) - Math.ceil(startUs * FINAL_EDIT_FPS / 1_000_000)
      >= timeUsToFrameCeil(500_000, FINAL_EDIT_FPS);
  if (!valid) corrections.push('自动裁剪后不足 13 个完整输出帧，请手动设置有效片段');
  return {
    status: valid ? 'automatic' : 'incomplete', startUs: valid ? startUs : null, endUs: valid ? endUs : null,
    policy, raw: null, corrections,
    evidence: {
      startReason: cues.start ? `开拍口令「${cues.start.text}」结束后开始` : '未识别到明确开拍口令，开头裁掉 1 秒',
      endReason: cues.end ? `停拍口令「${cues.end.text}」开始前结束` : '未识别到明确停拍口令，结尾裁掉 1 秒',
      startEvidence: cues.start ? [cues.start.text] : [], endEvidence: cues.end ? [cues.end.text] : [],
      usedAudioEvidence: Boolean(cues.start || cues.end), reviewed: false,
    },
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function hasFormalTailReviewReference(value: unknown, coarseReference: unknown): boolean {
  const review = record(value);
  const reference = record(review?.reference);
  if (reference?.kind === 'end_review') return true;
  const coarse = record(coarseReference);
  return reference?.kind === 'visual_analysis' && reference.method === INLINE_FORMAL_TAIL_METHOD
    && review?.method === INLINE_FORMAL_TAIL_METHOD && coarse?.kind === 'visual_analysis'
    && coarse.method === COMBINED_VISUAL_BOUNDARY_METHOD && nonEmptyText(reference.cacheKey)
    && reference.cacheKey === coarse.cacheKey;
}

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function safeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function validRange(value: unknown): value is VideoAutomaticBoundaryRange {
  const range = record(value);
  return Boolean(range && safeInteger(range.startUs) && safeInteger(range.endUs)
    && range.startUs >= 0 && range.endUs > range.startUs);
}

function rangeIssue(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null;
  if (!validRange(value)) return `${label}非法：需要非负且终点大于起点的整数微秒范围`;
  return null;
}

function durationIssue(value: unknown, label: string, durationUs: number): string | null {
  if (!safeInteger(value)) return `${label}必须是整数微秒`;
  if (value < 0 || value > durationUs) return `${label}超出素材时长`;
  return null;
}

function rangeDurationIssue(value: unknown, label: string, durationUs: number): string | null {
  if (value === null || value === undefined) return null;
  if (!validRange(value)) return `${label}非法：需要非负且终点大于起点的整数微秒范围`;
  if (value.endUs > durationUs) return `${label}超出素材时长`;
  return null;
}

function uncertaintyRangeIssue(value: unknown, label: string, durationUs: number): string | null {
  if (value === null || value === undefined) return null;
  const range = record(value);
  if (!range || !safeInteger(range.startUs) || !safeInteger(range.endUs)
    || range.startUs < 0 || range.endUs < range.startUs) {
    return `${label}非法：需要非负且终点不早于起点的整数微秒范围`;
  }
  // 与解析端同一取整余量：模型给的是秒，换成微秒时可能比探测时长多出几毫秒。
  if (range.endUs > durationUs + BOUNDARY_TIME_TOLERANCE_US) return `${label}超出素材时长`;
  return null;
}

function referenceIssue(value: unknown, label: string): string | null {
  if (value === null || value === undefined) return null;
  const reference = record(value);
  if (!reference) return `${label}不是对象`;
  const kinds: VideoAutomaticBoundaryReferenceKind[] = [
    'coarse_location', 'start_review', 'end_review', 'visual_analysis', 'asr', 'filming_command',
  ];
  if (!kinds.includes(reference.kind as VideoAutomaticBoundaryReferenceKind)) return `${label}.kind 非法`;
  if (!nonEmptyText(reference.method)) return `${label}.method 缺失`;
  if (!nonEmptyText(reference.cacheKey)) return `${label}.cacheKey 缺失`;
  return null;
}

function readStringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : null;
}

function expectedEdgeOffset(field: 'start' | 'end', source: unknown, basisUs: unknown, keepFormalTail: boolean): number | null {
  if (source === 'filming_command') return 0;
  // 入点只在复核落到素材 0 秒边沿时才固定内缩；模型给出明确正式起幅时偏移为 0。
  if (source === 'visual_review_inset') {
    if (field === 'end') return keepFormalTail ? 0 : -TRIM_US;
    return safeInteger(basisUs) && basisUs > 0 ? 0 : TRIM_US;
  }
  if (source === 'asr_cleaned') return field === 'start' ? BOUNDARY_SPEECH_HEAD_MARGIN_US : -ASR_PADDING_US;
  return null;
}

function edgeIssues(value: unknown, field: 'start' | 'end', label: string, durationUs: number, keepFormalTail = false): string[] {
  const edge = record(value);
  if (!edge) return [`${label}不是对象`];
  const issues: string[] = [];
  const sources: VideoAutomaticBoundaryEdgeSource[] = ['filming_command', 'visual_review_inset', 'asr_cleaned'];
  const statuses: VideoAutomaticBoundaryEdgeStatus[] = ['resolved', 'pending', 'failed'];
  if (!sources.includes(edge.source as VideoAutomaticBoundaryEdgeSource)) issues.push(`${label}.source 非法`);
  if (!statuses.includes(edge.status as VideoAutomaticBoundaryEdgeStatus)) issues.push(`${label}.status 非法`);
  for (const key of ['basisUs', 'offsetUs', 'finalUs'] as const) {
    if (edge[key] !== null && !safeInteger(edge[key])) issues.push(`${label}.${key} 必须是整数或 null`);
  }
  for (const key of ['basisUs', 'finalUs'] as const) {
    if (edge[key] !== null) {
      const issue = durationIssue(edge[key], `${label}.${key}`, durationUs);
      if (issue) issues.push(issue);
    }
  }
  const expectedOffset = expectedEdgeOffset(field, edge.source, edge.basisUs, keepFormalTail && edge.status === 'resolved');
  if (expectedOffset !== null && edge.offsetUs !== expectedOffset) {
    issues.push(`${label}.offsetUs 与该端点来源的确定性偏移不一致`);
  }
  if (!nonEmptyText(edge.reason)) issues.push(`${label}.reason 缺失`);
  const reference = referenceIssue(edge.reference, `${label}.reference`);
  if (reference) issues.push(reference);
  return issues;
}

function commandIssues(value: unknown, label: string, durationUs: number): string[] {
  if (value === null || value === undefined) return [];
  const command = record(value);
  if (!command) return [`${label}不是对象`];
  const issues: string[] = [];
  if (!nonEmptyText(command.text)) issues.push(`${label}.text 缺失`);
  if (!safeInteger(command.startUs) || !safeInteger(command.endUs)
    || command.startUs < 0 || command.endUs <= command.startUs
    || command.endUs > durationUs) issues.push(`${label}时间非法或超出素材时长`);
  const reference = referenceIssue(command.reference, `${label}.reference`);
  if (reference) issues.push(reference);
  return issues;
}

function cleanedAsrIssues(value: unknown, durationUs: number): string[] {
  if (value === null) return [];
  const cleaned = record(value);
  if (!cleaned) return ['asr.cleaned 非法'];
  const issues: string[] = [];
  if (typeof cleaned.text !== 'string') issues.push('asr.cleaned.text 非法');
  const range = rangeDurationIssue(cleaned.wordRangeUs, 'asr.cleaned.wordRangeUs', durationUs);
  if (range) issues.push(range);
  if (!readStringList(cleaned.removedHead)) issues.push('asr.cleaned.removedHead 必须是字符串数组');
  if (!readStringList(cleaned.removedTail)) issues.push('asr.cleaned.removedTail 必须是字符串数组');
  if (cleaned.headCutEndUs !== null) {
    const issue = durationIssue(cleaned.headCutEndUs, 'asr.cleaned.headCutEndUs', durationUs);
    if (issue) issues.push(issue);
  }
  if (cleaned.tailCutStartUs !== null) {
    const issue = durationIssue(cleaned.tailCutStartUs, 'asr.cleaned.tailCutStartUs', durationUs);
    if (issue) issues.push(issue);
  }
  return issues;
}

function reviewedRangeEdgeIssues(facts: VideoAutomaticBoundaryFacts, field: 'start' | 'end'): string[] {
  const range = facts.finalRangeUs;
  if (!range) return [`自动边界状态 complete 但缺少 finalRangeUs`];
  const edge = facts.edges[field];
  const expected = field === 'start' ? range.startUs : range.endUs;
  const issues: string[] = [];
  if (edge.status !== 'resolved') issues.push(`${field === 'start' ? '入点' : '出点'}尚未解决`);
  if (edge.basisUs === null || edge.offsetUs === null || edge.finalUs === null) {
    issues.push(`${field === 'start' ? '入点' : '出点'}缺少基准、偏移或最终值`);
  }
  if (!edge.reference) issues.push(`${field === 'start' ? '入点' : '出点'}缺少证据引用`);
  if (edge.finalUs !== expected) issues.push(`${field === 'start' ? '入点' : '出点'}finalUs 与 finalRangeUs 不一致`);
  return issues;
}

function automaticFactsIssues(value: unknown): string[] {
  const facts = record(value);
  if (!facts) return ['自动边界事实不是对象'];
  const issues: string[] = [];
  if (facts.method !== LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD) issues.push('自动边界事实 method 不匹配');
  const statuses: VideoAutomaticBoundaryFactsStatus[] = ['complete', 'needs_evidence', 'needs_manual', 'failed'];
  if (!statuses.includes(facts.status as VideoAutomaticBoundaryFactsStatus)) issues.push('自动边界事实 status 非法');
  const routes: VideoAutomaticBoundaryRoute[] = [
    'speech_asr', 'non_speech_visual_inset', 'non_speech_commands', 'non_speech_mixed_commands', 'unknown',
  ];
  if (!routes.includes(facts.route as VideoAutomaticBoundaryRoute)) issues.push('自动边界事实 route 非法');
  if (!safeInteger(facts.durationUs) || facts.durationUs <= 0) issues.push('自动边界事实 durationUs 非法');
  const durationUs = safeInteger(facts.durationUs) && facts.durationUs > 0 ? facts.durationUs : 0;

  const coarse = record(facts.coarseLocation);
  const coarseStatuses: VideoAutomaticBoundaryStageStatus[] = ['complete', 'pending', 'failed', 'not_required'];
  if (!coarse || !coarseStatuses.includes(coarse.status as VideoAutomaticBoundaryStageStatus)) {
    issues.push('coarseLocation.status 非法');
  } else if (coarse.method !== null && !nonEmptyText(coarse.method)) {
    issues.push('coarseLocation.method 非法');
  }
  const coarseRange = rangeIssue(coarse?.rangeUs, 'coarseLocation.rangeUs');
  if (coarseRange) issues.push(coarseRange);
  const coarseDuration = rangeDurationIssue(coarse?.rangeUs, 'coarseLocation.rangeUs', durationUs);
  if (coarseDuration) issues.push(coarseDuration);
  if (coarse?.rangeStatus !== undefined && coarse.rangeStatus !== null
    && coarse.rangeStatus !== 'confident' && coarse.rangeStatus !== 'uncertain'
    && coarse.rangeStatus !== 'no_usable') {
    issues.push('coarseLocation.rangeStatus 非法');
  }
  const coarseReference = referenceIssue(coarse?.reference, 'coarseLocation.reference');
  if (coarseReference) issues.push(coarseReference);
  if (coarse?.message !== null && coarse?.message !== undefined && typeof coarse.message !== 'string') {
    issues.push('coarseLocation.message 非法');
  }

  for (const field of ['startReview', 'endReview'] as const) {
    const review = record(facts[field]);
    const reviewStatuses = [...coarseStatuses, 'uncertain'];
    if (!review || !reviewStatuses.includes(review.status as VideoAutomaticBoundaryStageStatus | 'uncertain')) {
      issues.push(`${field}.status 非法`);
      continue;
    }
    if (review.method !== null && !nonEmptyText(review.method)) issues.push(`${field}.method 非法`);
    const windowIssue = rangeDurationIssue(review.windowUs, `${field}.windowUs`, durationUs);
    if (windowIssue) issues.push(windowIssue);
    if (review.endpointUs !== null) {
      const endpointIssue = durationIssue(review.endpointUs, `${field}.endpointUs`, durationUs);
      if (endpointIssue) issues.push(endpointIssue);
    }
    const uncertaintyIssue = uncertaintyRangeIssue(review.uncertaintyUs, `${field}.uncertaintyUs`, durationUs);
    if (uncertaintyIssue) issues.push(uncertaintyIssue);
    if (review.resolution !== undefined && review.resolution !== null
      && review.resolution !== 'bounded_uncertainty'
      && review.resolution !== 'observed_formal_edge') {
      issues.push(`${field}.resolution 非法`);
    }
    if (review.keepFormalTail !== undefined && (review.keepFormalTail !== true || field !== 'endReview'
      || review.status !== 'complete' || review.endpointUs !== durationUs || review.resolution != null
      || !hasFormalTailReviewReference(review, coarse?.reference)
      || record(record(facts.cacheIdentity)?.methods)?.formalTail !== FORMAL_TAIL_POLICY)) {
      issues.push(`${field}.keepFormalTail 缺少正式片尾复核证据`);
    }
    const reference = referenceIssue(review.reference, `${field}.reference`);
    if (reference) issues.push(reference);
    if (review.message !== null && typeof review.message !== 'string') issues.push(`${field}.message 非法`);
  }

  const reviewedRange = rangeIssue(facts.reviewedRangeUs, 'reviewedRangeUs');
  if (reviewedRange) issues.push(reviewedRange);
  const reviewedDuration = rangeDurationIssue(facts.reviewedRangeUs, 'reviewedRangeUs', durationUs);
  if (reviewedDuration) issues.push(reviewedDuration);
  const finalRange = rangeIssue(facts.finalRangeUs, 'finalRangeUs');
  if (finalRange) issues.push(finalRange);
  const finalDuration = rangeDurationIssue(facts.finalRangeUs, 'finalRangeUs', durationUs);
  if (finalDuration) issues.push(finalDuration);
  const renderRange = rangeIssue(facts.renderRangeUs, 'renderRangeUs');
  if (renderRange) issues.push(renderRange);
  const renderDuration = rangeDurationIssue(facts.renderRangeUs, 'renderRangeUs', durationUs);
  if (renderDuration) issues.push(renderDuration);
  if (validRange(facts.finalRangeUs)) {
    const expectedRender = alignRangeInwardToFrames(facts.finalRangeUs, durationUs);
    if (facts.renderRangeUs !== null && facts.renderRangeUs !== undefined
      && (!validRange(facts.renderRangeUs)
        || facts.renderRangeUs.startUs !== expectedRender?.startUs
        || facts.renderRangeUs.endUs !== expectedRender?.endUs)) {
      issues.push('renderRangeUs 不是 finalRangeUs 向内对齐的完整输出帧范围');
    }
    if (facts.status === 'complete' && !expectedRender) {
      issues.push(`最终有效片段不足 ${MIN_EFFECTIVE_RANGE_FRAMES} 个完整输出帧`);
    }
  }

  const asr = record(facts.asr);
  const asrStatuses: VideoAutomaticBoundaryAsrStatus[] = [
    'complete', 'not_applicable', 'pending', 'unconfigured', 'invalid_timestamps', 'failed',
  ];
  if (!asr || !asrStatuses.includes(asr.status as VideoAutomaticBoundaryAsrStatus)) {
    issues.push('asr.status 非法');
  } else {
    const reference = referenceIssue(asr.reference, 'asr.reference');
    if (reference) issues.push(reference);
    const range = rangeDurationIssue(asr.wordRangeUs, 'asr.wordRangeUs', durationUs);
    if (range) issues.push(range);
    issues.push(...cleanedAsrIssues(asr.cleaned, durationUs));
    if (asr.message !== null && typeof asr.message !== 'string') issues.push('asr.message 非法');
  }

  const commands = record(facts.commands);
  if (!commands) {
    issues.push('commands 不是对象');
  } else {
    issues.push(...commandIssues(commands.start, 'commands.start', durationUs));
    issues.push(...commandIssues(commands.end, 'commands.end', durationUs));
  }

  const edges = record(facts.edges);
  if (!edges) {
    issues.push('edges 不是对象');
  } else {
    issues.push(...edgeIssues(edges.start, 'start', 'edges.start', durationUs));
    issues.push(...edgeIssues(edges.end, 'end', 'edges.end', durationUs, record(facts.endReview)?.keepFormalTail === true));
  }

  const audio = record(facts.audio);
  const audioStatuses: BoundaryAudioStatus[] = [
    'transcribed', 'no_speech', 'no_audio_stream', 'pending', 'unconfigured', 'failed', 'invalid_timestamps',
  ];
  if (!audio || !audioStatuses.includes(audio.status as BoundaryAudioStatus)) {
    issues.push('audio.status 非法');
  } else {
    if (typeof audio.checked !== 'boolean') issues.push('audio.checked 必须是布尔值');
    const reference = referenceIssue(audio.reference, 'audio.reference');
    if (reference) issues.push(reference);
    if (audio.message !== null && typeof audio.message !== 'string') issues.push('audio.message 非法');
  }

  const pendingReasons = readStringList(facts.pendingReasons);
  const warnings = readStringList(facts.warnings);
  if (!pendingReasons) issues.push('pendingReasons 必须是字符串数组');
  if (!warnings) issues.push('warnings 必须是字符串数组');
  if (facts.failure !== null) {
    const failure = record(facts.failure);
    const stages = ['coarse_location', 'start_review', 'end_review', 'asr', 'finalization'];
    if (!failure || !stages.includes(String(failure.stage)) || !nonEmptyText(failure.code) || !nonEmptyText(failure.message)) {
      issues.push('failure 结构非法');
    }
  }

  const cache = record(facts.cacheIdentity);
  if (!cache) {
    issues.push('cacheIdentity 不是对象');
  } else {
    if (!nonEmptyText(cache.method)) issues.push('cacheIdentity.method 缺失');
    if (!nonEmptyText(cache.projectTaskScope)) issues.push('cacheIdentity.projectTaskScope 缺失');
    if (!nonEmptyText(cache.contentFingerprint)) issues.push('cacheIdentity.contentFingerprint 缺失');
    const video = record(cache.videoStream);
    if (!video || !safeInteger(video.startUs) || !safeInteger(video.endUs)
      || !safeInteger(video.durationUs) || video.startUs < 0 || video.endUs <= video.startUs
      || video.durationUs <= 0) issues.push('cacheIdentity.videoStream 非法');
    if (video && video.frameRate !== null
      && (typeof video.frameRate !== 'number' || !Number.isFinite(video.frameRate) || video.frameRate <= 0)) {
      issues.push('cacheIdentity.videoStream.frameRate 非法');
    }
    if (video && video.variableFrameRate !== null && typeof video.variableFrameRate !== 'boolean') {
      issues.push('cacheIdentity.videoStream.variableFrameRate 非法');
    }
    const provider = record(cache.provider);
    if (!provider || !nonEmptyText(provider.id) || !nonEmptyText(provider.model)
      || !nonEmptyText(provider.executionScope)) issues.push('cacheIdentity.provider 非法');
    const methods = record(cache.methods);
    if (!methods) {
      issues.push('cacheIdentity.methods 不是对象');
    } else {
      for (const field of ['coarse', 'startReview', 'endReview', 'prompt', 'sampling', 'motion', 'parser', 'asr'] as const) {
        if (methods[field] !== null && !nonEmptyText(methods[field])) {
          issues.push(`cacheIdentity.methods.${field} 非法`);
        }
      }
      if (methods.formalTail !== undefined && methods.formalTail !== FORMAL_TAIL_POLICY) {
        issues.push('cacheIdentity.methods.formalTail 非法');
      }
      if (methods.opening !== undefined && (methods.opening !== MERGED_OPENING_POLICY || facts.status !== 'needs_manual'
        || record(edges?.start)?.source !== 'filming_command' || record(edges?.start)?.status !== 'pending')) {
        issues.push('cacheIdentity.methods.opening 缺少待确认的开拍口令证据');
      }
    }
  }

  const inputs = record(facts.bindingInputs);
  if (!inputs) {
    issues.push('bindingInputs 不是对象');
  } else {
    if (!nonEmptyText(inputs.method)) issues.push('bindingInputs.method 缺失');
    if (!['speech', 'non_speech', 'unknown'].includes(String(inputs.speechType))) {
      issues.push('bindingInputs.speechType 非法');
    }
    if (!['manual', 'planned_line', 'legacy_code', 'vision_observation', 'audio', 'vision_audio', 'unknown']
      .includes(String(inputs.speechTypeSource))) {
      issues.push('bindingInputs.speechTypeSource 非法');
    }
    if (inputs.plannedLine !== null && typeof inputs.plannedLine !== 'string') {
      issues.push('bindingInputs.plannedLine 非法');
    }
    if (inputs.asrCleaningMethod !== null && !nonEmptyText(inputs.asrCleaningMethod)) {
      issues.push('bindingInputs.asrCleaningMethod 非法');
    }
    if (inputs.manualRangeRevision !== null
      && (!safeInteger(inputs.manualRangeRevision) || inputs.manualRangeRevision < 0)) {
      issues.push('bindingInputs.manualRangeRevision 非法');
    }
  }

  if (facts.status === 'complete') {
    const typed = facts as unknown as VideoAutomaticBoundaryFacts;
    if (typed.route === 'unknown') issues.push('口播身份未知的自动边界不能标记 complete');
    if (!typed.finalRangeUs) issues.push('自动边界状态 complete 但缺少 finalRangeUs');
    if (!typed.renderRangeUs) issues.push('自动边界状态 complete 但缺少 renderRangeUs');
    if (typed.failure) issues.push('自动边界状态 complete 不应同时记录 failure');
    if (edges) {
      issues.push(...reviewedRangeEdgeIssues(typed, 'start'));
      issues.push(...reviewedRangeEdgeIssues(typed, 'end'));
      if (typed.route === 'speech_asr') {
        if (typed.asr?.status !== 'complete' || !typed.asr.wordRangeUs) {
          issues.push('口播边界 complete 但缺少合法 ASR 词级时间');
        }
        if (!typed.asr?.reference || !typed.asr?.cleaned) issues.push('口播边界缺少 ASR 证据引用或清洗结果');
        if (typed.edges?.start.source !== 'asr_cleaned' || typed.edges?.end.source !== 'asr_cleaned') {
          issues.push('口播边界的两个端点都必须来自 ASR');
        }
      }
      if (typed.route === 'non_speech_visual_inset') {
        const coarseUsable = typed.coarseLocation?.status === 'complete'
          || typed.coarseLocation?.status === 'pending'
            && typed.coarseLocation.rangeStatus === 'uncertain'
            && Boolean(typed.coarseLocation.rangeUs);
        if (!coarseUsable || typed.startReview?.status !== 'complete'
          || typed.endReview?.status !== 'complete' || !typed.reviewedRangeUs) {
          issues.push('画面复核边界 complete 但缺少粗定位或端点复核事实');
        }
        if (!typed.coarseLocation?.method || !typed.coarseLocation?.rangeUs || !typed.coarseLocation?.reference
          || !typed.startReview?.method || !typed.startReview?.windowUs || typed.startReview.endpointUs === null
          || !typed.startReview?.reference || !typed.endReview?.method || !typed.endReview?.windowUs
          || typed.endReview.endpointUs === null || !typed.endReview?.reference) {
          issues.push('画面复核边界缺少方法、窗口、端点或证据引用');
        }
        if (typed.edges?.start.source !== 'visual_review_inset'
          || typed.edges?.end.source !== 'visual_review_inset') {
          issues.push('画面复核边界的两个端点都必须来自 Luna 复核内缩');
        }
      }
      if (typed.route === 'non_speech_commands') {
        if (!typed.commands?.start || !typed.commands?.end) issues.push('完整口令边界缺少一端口令');
        if (!typed.commands?.start?.reference || !typed.commands?.end?.reference) {
          issues.push('完整口令边界缺少口令证据引用');
        }
        if (typed.edges?.start.source !== 'filming_command' || typed.edges?.end.source !== 'filming_command') {
          issues.push('完整口令边界的两个端点都必须来自现场口令');
        }
      }
      if (typed.route === 'non_speech_mixed_commands') {
        const commandEdges = [typed.edges?.start.source, typed.edges?.end.source].filter(source => source === 'filming_command');
        if (commandEdges.length !== 1) issues.push('混合口令边界必须恰有一端来自现场口令');
        const commandField = typed.edges?.start.source === 'filming_command' ? 'start' : 'end';
        if (!typed.commands?.[commandField]) issues.push('混合口令边界的口令事实缺失');
        const visualEdge = typed.edges?.start.source === 'visual_review_inset'
          ? typed.startReview : typed.endReview;
        if (visualEdge?.status !== 'complete' || !typed.reviewedRangeUs) {
          issues.push('混合口令边界的视觉端缺少复核事实');
        }
      }
    }
  }
  if (facts.status === 'failed' && facts.failure === null) issues.push('自动边界状态 failed 但缺少 failure');
  if (facts.status === 'needs_manual' && pendingReasons?.length === 0) {
    issues.push('自动边界状态 needs_manual 但缺少原因');
  }
  return issues;
}

function storedBoundaryVersion(value: unknown): StoredVideoEffectiveBoundaryVersion {
  const boundary = record(value);
  if (!boundary) return 'unknown';
  if (Object.prototype.hasOwnProperty.call(boundary, 'automaticFacts')) {
    const facts = record(boundary.automaticFacts);
    return facts?.method === LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD ? 'luna_boundary_facts' : 'unknown';
  }
  if (boundary.method === LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD) return 'luna_boundary_facts';
  if ('route' in boundary || 'cacheIdentity' in boundary || 'bindingInputs' in boundary) return 'unknown';
  if ('policy' in boundary) {
    const policy = record(boundary.policy);
    return policy?.method === AUTOMATIC_VIDEO_BOUNDARY_METHOD ? 'legacy_filming_commands' : 'unknown';
  }
  return typeof boundary.status === 'string' ? 'legacy_visual' : 'unknown';
}

export function readStoredVideoBoundaryVersion(value: unknown): StoredVideoEffectiveBoundaryVersion {
  return storedBoundaryVersion(value);
}

/**
 * 只认显式的新方法键。`policy` 字段是否存在不再是版本判据；旧口令策略和
 * 旧视觉边界都保留原语义，没有新事实的旧结果不会被说成 Luna 复盘完成。
 */
export function readAutomaticVideoBoundaryFacts(value: unknown): ReadAutomaticVideoBoundaryFactsResult {
  const boundary = record(value);
  if (!boundary) return { version: 'unknown', facts: null, issues: ['自动边界记录不是对象'] };
  const version = storedBoundaryVersion(boundary);
  if (Object.prototype.hasOwnProperty.call(boundary, 'automaticFacts')) {
    const factsValue = boundary.automaticFacts;
    if (factsValue === null || factsValue === undefined) {
      return { version: 'luna_boundary_facts', facts: null, issues: ['缺少自动边界事实'] };
    }
    const candidate = record(factsValue);
    if (!candidate) return { version: 'unknown', facts: null, issues: ['自动边界事实不是对象'] };
    if (candidate.method !== LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD) {
      return { version: 'unknown', facts: null, issues: ['自动边界事实 method 不匹配'] };
    }
    const issues = automaticFactsIssues(candidate);
    return {
      version: 'luna_boundary_facts',
      facts: issues.length ? null : candidate as unknown as VideoAutomaticBoundaryFacts,
      issues,
    };
  }
  if (boundary.method === LUNA_AUTOMATIC_VIDEO_BOUNDARY_METHOD) {
    const issues = automaticFactsIssues(boundary);
    return {
      version: 'luna_boundary_facts',
      facts: issues.length ? null : boundary as unknown as VideoAutomaticBoundaryFacts,
      issues,
    };
  }
  if (version === 'unknown') return { version, facts: null, issues: ['无法识别自动边界事实版本'] };
  return { version, facts: null, issues: [] };
}

function legacyEvidence(value: Record<string, unknown>): VideoEffectiveBoundary['evidence'] {
  const evidence = record(value.evidence);
  const text = (input: unknown): string => typeof input === 'string' ? input : '';
  const list = (input: unknown): string[] => readStringList(input) ?? [];
  return {
    startReason: text(evidence?.startReason),
    endReason: text(evidence?.endReason),
    startEvidence: list(evidence?.startEvidence),
    endEvidence: list(evidence?.endEvidence),
    usedAudioEvidence: evidence?.usedAudioEvidence === true,
    reviewed: evidence?.reviewed === true,
  };
}

function automaticFactsEvidence(facts: VideoAutomaticBoundaryFacts): VideoEffectiveBoundary['evidence'] {
  const coarseUsable = facts.coarseLocation.status === 'complete'
    || facts.coarseLocation.status === 'pending' && facts.coarseLocation.rangeStatus === 'uncertain';
  return {
    startReason: facts.edges.start.reason,
    endReason: facts.edges.end.reason,
    startEvidence: facts.coarseLocation.rangeUs ? [facts.coarseLocation.method === COMBINED_VISUAL_BOUNDARY_METHOD
      ? '画面分析' : 'Luna 粗定位'] : [],
    endEvidence: facts.asr.wordRangeUs ? ['ASR 词级时间'] : [],
    usedAudioEvidence: Boolean(facts.commands.start || facts.commands.end || facts.asr.status === 'complete'),
    reviewed: coarseUsable
      && facts.startReview.status === 'complete' && facts.endReview.status === 'complete'
      && facts.startReview.method !== COMBINED_VISUAL_BOUNDARY_METHOD && facts.endReview.method !== COMBINED_VISUAL_BOUNDARY_METHOD,
  };
}

function incompleteBoundary(value: Record<string, unknown>, corrections: string[],
  automaticFacts?: VideoAutomaticBoundaryFacts): VideoEffectiveBoundary {
  const existingCorrections = readStringList(value.corrections) ?? [];
  return {
    status: 'incomplete',
    startUs: null,
    endUs: null,
    evidence: automaticFacts ? automaticFactsEvidence(automaticFacts) : legacyEvidence(value),
    raw: value.raw ?? null,
    corrections: [...new Set([...existingCorrections, ...corrections])],
    ...(automaticFacts ? { automaticFacts } : {}),
  };
}

/**
 * 读取持久化的有效片段。新事实完整时以 `renderRangeUs` 为准，绝不再次应用内缩；
 * 事实缺字段、状态未完成或和顶层范围冲突时 fail closed，不回退整段。
 */
export function readStoredVideoEffectiveBoundary(value: unknown): VideoEffectiveBoundary | null {
  const boundary = record(value);
  if (!boundary) return null;
  const factsRead = readAutomaticVideoBoundaryFacts(boundary);
  if (factsRead.version === 'luna_boundary_facts') {
    if (!factsRead.facts || factsRead.issues.length) {
      return incompleteBoundary(boundary, factsRead.issues.length ? factsRead.issues : ['自动边界事实不可用']);
    }
    const facts = factsRead.facts;
    const finalMethodIssue = lunaFinalMethodIssue(facts.cacheIdentity.method);
    if (finalMethodIssue) return incompleteBoundary(boundary, [finalMethodIssue], facts);
    if (facts.status !== 'complete') {
      return incompleteBoundary(boundary, [
        `自动边界事实状态为 ${facts.status}`,
        ...facts.pendingReasons,
        ...(facts.failure ? [facts.failure.message] : []),
      ], facts);
    }
    if (!facts.renderRangeUs) return incompleteBoundary(boundary, ['缺少可渲染的有效片段'], facts);
    const inconsistencies: string[] = [];
    for (const key of ['startUs', 'endUs'] as const) {
      const persisted = boundary[key];
      if (persisted === null || persisted === undefined) continue;
      const expected = key === 'startUs' ? facts.renderRangeUs.startUs : facts.renderRangeUs.endUs;
      if (persisted !== expected) inconsistencies.push(`顶层 ${key} 与自动边界事实不一致`);
    }
    if (inconsistencies.length) return incompleteBoundary(boundary, inconsistencies, facts);
    return {
      status: 'automatic',
      startUs: facts.renderRangeUs.startUs,
      endUs: facts.renderRangeUs.endUs,
      evidence: automaticFactsEvidence(facts),
      raw: boundary.raw ?? null,
      corrections: readStringList(boundary.corrections) ?? [],
      automaticFacts: facts,
    };
  }

  if (factsRead.version === 'unknown') return incompleteBoundary(boundary, factsRead.issues);
  const status = boundary.status;
  const statuses = ['model_entire', 'partial', 'reviewed_entire', 'reviewed_partial', 'incomplete', 'automatic'];
  if (typeof status !== 'string' || !statuses.includes(status)) {
    return incompleteBoundary(boundary, ['自动边界 status 非法']);
  }
  if (status === 'incomplete') return incompleteBoundary(boundary, []);
  const startUs = boundary.startUs;
  const endUs = boundary.endUs;
  if (!safeInteger(startUs) || !safeInteger(endUs) || startUs < 0 || endUs <= startUs) {
    return incompleteBoundary(boundary, ['有效片段起止时间非法']);
  }
  const policy = factsRead.version === 'legacy_filming_commands'
    ? record(boundary.policy) as unknown as AutomaticVideoBoundaryPolicy : undefined;
  return {
    status: status as VideoEffectiveBoundary['status'],
    startUs,
    endUs,
    evidence: legacyEvidence(boundary),
    raw: boundary.raw ?? null,
    corrections: readStringList(boundary.corrections) ?? [],
    ...(policy ? { policy } : {}),
    ...(record(boundary.review) ? { review: boundary.review as NonNullable<VideoEffectiveBoundary['review']> } : {}),
  };
}

export function videoBoundaryLabel(boundary: VideoEffectiveBoundary): string {
  if (boundary.automaticFacts) {
    const facts = boundary.automaticFacts;
    if (!isCurrentLunaFinalMethod(facts.cacheIdentity.method)) {
      return `旧版 Luna 最终方法（当前要求 ${CURRENT_LUNA_FINAL_METHOD}）`;
    }
    if (facts.status === 'needs_evidence') return '边界待补证据';
    if (facts.status === 'needs_manual') return '需手动设置有效片段';
    if (facts.status === 'failed') return '边界分析失败';
    if (facts.route === 'speech_asr') return '按实际 ASR 台词取段';
    const combined = facts.coarseLocation.method === COMBINED_VISUAL_BOUNDARY_METHOD;
    if (facts.route === 'non_speech_visual_inset') return combined ? '按画面判断取段' : '按 Luna 复核内缩一秒';
    if (facts.route === 'non_speech_commands') return '按现场口令取段';
    if (facts.route === 'non_speech_mixed_commands') return combined ? '按现场口令与画面取段' : '按现场口令与 Luna 复核取段';
    return '口播身份待确认';
  }
  if (boundary.policy) return boundary.status === 'incomplete' ? '需手动设置有效片段'
    : boundary.evidence.usedAudioEvidence ? '按拍摄口令裁剪' : '首尾各裁 1 秒';
  return boundary.status === 'incomplete' ? '边界未完成'
    : boundary.status === 'model_entire' ? '整段有效（旧模型判断）'
      : boundary.status === 'reviewed_entire' ? '整段有效（旧复核结果）' : '部分有效（旧分析）';
}

export function videoBoundaryAudioLabel(boundary: VideoEffectiveBoundary): string {
  if (boundary.automaticFacts) {
    const audio = boundary.automaticFacts.audio;
    if (audio.message) return audio.message;
    const labels: Record<BoundaryAudioStatus, string> = {
      transcribed: boundary.automaticFacts.commands.start || boundary.automaticFacts.commands.end
        ? '已识别现场口令'
        : boundary.automaticFacts.route === 'speech_asr'
          ? '已识别口播台词'
          : '已检查声音，未发现完整现场口令',
      no_speech: '已检查声音，未检测到人声',
      no_audio_stream: '没有音轨；口播身份另用画面观察或人工确认',
      unconfigured: '声音未确认：未配置识别，视觉结果可单独使用',
      pending: '声音未确认：识别待完成',
      failed: '声音检查失败；视觉边界成功仍可保留并重试',
      invalid_timestamps: '声音时间戳无效，不能用于边界',
    };
    return labels[audio.status];
  }
  if (!boundary.policy) return boundary.evidence.usedAudioEvidence ? '旧分析使用了声音证据' : '旧画面边界依据';
  const labels: Record<BoundaryAudioStatus, string> = {
    transcribed: boundary.evidence.usedAudioEvidence ? '已识别拍摄口令' : '已检查声音，未发现明确拍摄口令',
    no_speech: '已检查声音，未检测到人声', no_audio_stream: '没有音轨，使用默认裁剪',
    unconfigured: '未配置声音识别，暂用默认裁剪', pending: '声音待识别，暂用默认裁剪',
    failed: '声音识别失败，暂用默认裁剪', invalid_timestamps: '声音时间戳无效，暂用默认裁剪',
  };
  return labels[boundary.policy.audioStatus];
}
