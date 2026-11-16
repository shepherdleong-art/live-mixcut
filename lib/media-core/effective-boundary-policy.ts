import type { VideoEffectiveBoundary } from './adapters/video-analysis.ts';
import { FINAL_EDIT_FPS, timeUsToFrameCeil } from './render-contract.ts';

export const AUTOMATIC_VIDEO_BOUNDARY_METHOD = 'filming-commands/1';
const TRIM_US = 1_000_000;
const UTTERANCE_GAP_US = 250_000;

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

function plain(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
}

/** Only complete commands; ordinary “OK”, “好” and “可以” cannot cut footage. */
function commandKind(text: string): 'start' | 'end' | null {
  if (/^(?:(?:321|三二一)(?:action|开始|开拍|start|go|走)|action|开拍|开始拍摄)$/.test(text)) return 'start';
  if (/^(?:(?:ok|好)?cut(?:ok)?|停止拍摄|结束拍摄|停机|咔|咔了|卡了)$/.test(text)) return 'end';
  return null;
}

/** Keep original word timestamps: never interpolate a command hidden inside a larger ASR token. */
function commands(speech: BoundarySpeech, durationUs: number, plannedLine: string):
{ valid: boolean; start: FilmingCommand | null; end: FilmingCommand | null } {
  const words = speech.words.filter(word => plain(word.text));
  const invalid = words.some((word, index) => !Number.isSafeInteger(word.startUs) || !Number.isSafeInteger(word.endUs)
    || word.startUs < 0 || word.endUs <= word.startUs || word.endUs > durationUs
    || (index > 0 && word.startUs < words[index - 1].endUs));
  if (invalid) return { valid: false, start: null, end: null };
  const normalized = words.map(word => plain(word.text));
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
  const isolatedBefore = (index: number) => index === 0 || breaks.has(offsets[index])
    || words[index].startUs - words[index - 1].endUs >= UTTERANCE_GAP_US;
  const isolatedAfter = (index: number) => index === words.length - 1 || breaks.has(offsets[index + 1])
    || words[index + 1].startUs - words[index].endUs >= UTTERANCE_GAP_US;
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
      found.push({ kind, text: words.slice(from, to + 1).map(word => word.text).join(' '),
        startUs: words[from].startUs, endUs: words[to].endUs });
    }
  }
  // For split “OK, cut”, keep OK too; for split countdowns keep the complete group.
  const starts = found.filter(item => item.kind === 'start').sort((a, b) => a.startUs - b.startUs || b.endUs - a.endUs);
  const start = starts[0] ?? null;
  const ends = found.filter(item => item.kind === 'end' && (!start || item.startUs >= start.endUs))
    .sort((a, b) => a.startUs - b.startUs || b.endUs - a.endUs);
  return { valid: true, start, end: ends[0] ?? null };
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
    ? commands(speech, input.durationUs, input.plannedLine ?? '') : { valid: true, start: null, end: null };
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

export function videoBoundaryLabel(boundary: VideoEffectiveBoundary): string {
  if (boundary.policy) return boundary.status === 'incomplete' ? '需手动设置有效片段'
    : boundary.evidence.usedAudioEvidence ? '按拍摄口令裁剪' : '首尾各裁 1 秒';
  return boundary.status === 'incomplete' ? '边界未完成'
    : boundary.status === 'model_entire' ? '整段有效（旧模型判断）'
      : boundary.status === 'reviewed_entire' ? '整段有效（旧复核结果）' : '部分有效（旧分析）';
}

export function videoBoundaryAudioLabel(boundary: VideoEffectiveBoundary): string {
  if (!boundary.policy) return boundary.evidence.usedAudioEvidence ? '旧分析使用了声音证据' : '旧画面边界依据';
  const labels: Record<BoundaryAudioStatus, string> = {
    transcribed: boundary.evidence.usedAudioEvidence ? '已识别拍摄口令' : '已检查声音，未发现明确拍摄口令',
    no_speech: '已检查声音，未检测到人声', no_audio_stream: '没有音轨，使用默认裁剪',
    unconfigured: '未配置声音识别，暂用默认裁剪', pending: '声音待识别，暂用默认裁剪',
    failed: '声音识别失败，暂用默认裁剪', invalid_timestamps: '声音时间戳无效，暂用默认裁剪',
  };
  return labels[boundary.policy.audioStatus];
}
