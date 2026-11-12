import { cleanSourceSpeech, splitSpeechSentences } from './source-speech-clean.ts';
import { AUTO_GAIN_LIMIT_DB } from '../media-core/audio-contract.ts';

export type OutputSelfCheckTone = 'red' | 'yellow' | 'gray';

export type OutputSelfCheckLocation =
  | { kind: 'clip'; clipId: string; clipNumber: number | null }
  | { kind: 'cue'; cueId: string; cueNumber: number | null; text: string }
  | { kind: 'music'; trackId: string }
  | { kind: 'body' };

export interface OutputSelfCheckFinding {
  tone: OutputSelfCheckTone;
  code: string;
  message: string;
  bodyTimeUs: number;
  location: OutputSelfCheckLocation;
  clipId?: string;
  soundId?: string;
  cueId?: string;
  lineIndex?: number;
}

export interface OutputSelfCheckWord {
  text: string;
  startUs: number;
  endUs: number;
}

export interface OutputSelfCheckSourceSpeech {
  text: string;
  words: OutputSelfCheckWord[];
  plannedLine?: string | null;
}

export interface OutputSelfCheckClip {
  clipId: string;
  assetId: string;
  contentFingerprint: string;
  sourceStartUs: number;
  sourceEndUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  clipNumber?: number;
  action?: OutputSelfCheckAction | null;
}

export interface OutputSelfCheckAction {
  startUs: number;
  doneUs: number | null;
  endUs: number;
  seen: boolean;
  stepUs: number;
}

export interface OutputSelfCheckSound {
  id: string;
  mediaId: string;
  kind: 'source' | 'narration';
  linkedVideoClipId?: string;
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  autoGainDb?: number;
  measuredLufs?: number | null;
  autoGainLimited?: boolean;
  status?: 'measured' | 'too_short' | 'unmeasured';
}

export interface OutputSelfCheckCue {
  id: string;
  sourceSegmentId: string;
  text: string;
  startUs: number;
  endUs: number;
  cueNumber?: number;
}

export interface OutputSelfCheckMusic {
  trackId: string;
  loudnessStatus: 'measured' | 'too_short' | 'unmeasured';
  autoGainLimited?: boolean;
}

export interface OutputSelfCheckInput {
  bodyDurationUs: number;
  clips: OutputSelfCheckClip[];
  sounds: OutputSelfCheckSound[];
  subtitleCues: OutputSelfCheckCue[];
  sourceSpeech: Readonly<Record<string, OutputSelfCheckSourceSpeech>>;
  music?: OutputSelfCheckMusic | null;
}

function edgeIsClapper(text: string, edge: 'head' | 'tail', plannedLine?: string | null): boolean {
  // 加一句正常台词再按标点切开，避免“整条字幕都是口令”被清洗器当作空台词原样返回。
  const probe = edge === 'head' ? `${text}。正常` : `正常。${text}`;
  const plain = edge === 'head' ? `${text}正常` : `正常${text}`;
  const words = [...plain].map((char, index) => ({ text: char, startUs: index, endUs: index + 1 }));
  const cleaned = cleanSourceSpeech({ text: probe, words, plannedLine: plannedLine ?? null });
  return edge === 'head' ? cleaned.removedHead.length > 0 : cleaned.removedTail.length > 0;
}

const OPENING_SILENCE_US = 500_000;
const MIDDLE_SILENCE_US = 1_000_000;
const TAIL_SILENCE_US = 1_500_000;
const SHORT_EDGE_CHARS = 2;

const seconds = (timeUs: number): string => (timeUs / 1_000_000).toFixed(2);

export function describeOutputSelfCheckLocation(location: OutputSelfCheckLocation): string {
  if (location.kind === 'clip') {
    return location.clipNumber === null ? `片段 ${location.clipId}` : `镜头 ${location.clipNumber}`;
  }
  if (location.kind === 'cue') {
    return location.cueNumber === null ? `字幕「${location.text}」` : `字幕 ${location.cueNumber}「${location.text}」`;
  }
  if (location.kind === 'music') return `配乐 ${location.trackId}`;
  return '成片时间轴';
}

function clipLocation(input: OutputSelfCheckInput, clipId: string): OutputSelfCheckLocation {
  return {
    kind: 'clip',
    clipId,
    clipNumber: input.clips.find(clip => clip.clipId === clipId)?.clipNumber
      ?? (input.clips.findIndex(clip => clip.clipId === clipId) + 1 || null),
  };
}

function soundLocation(input: OutputSelfCheckInput, sound: OutputSelfCheckSound): OutputSelfCheckLocation {
  return sound.linkedVideoClipId ? clipLocation(input, sound.linkedVideoClipId) : { kind: 'body' };
}

function cueLocation(input: OutputSelfCheckInput, cue: OutputSelfCheckCue): OutputSelfCheckLocation {
  return {
    kind: 'cue',
    cueId: cue.id,
    cueNumber: cue.cueNumber ?? (input.subtitleCues.findIndex(item => item.id === cue.id) + 1 || null),
    text: cue.text,
  };
}

interface SpeechSpan { startUs: number; endUs: number }

/** 一段声音的“有人说话”区间：第一个字到最后一个字；没有逐字时间时按整段。 */
function speechSpan(sound: OutputSelfCheckSound, input: OutputSelfCheckInput): SpeechSpan {
  const speech = input.sourceSpeech[sound.mediaId];
  const words = (speech?.words ?? []).filter(word => word.endUs > sound.sourceInUs && word.startUs < sound.sourceOutUs);
  if (!words.length) return { startUs: sound.timelineStartUs, endUs: sound.timelineEndUs };
  const toTimeline = (sourceUs: number) => sound.timelineStartUs + Math.max(0, sourceUs - sound.sourceInUs);
  return {
    startUs: toTimeline(Math.max(sound.sourceInUs, words[0].startUs)),
    endUs: Math.min(sound.timelineEndUs, toTimeline(Math.min(sound.sourceOutUs, words.at(-1)!.endUs))),
  };
}

interface ShortSentenceFinding { edge: 'head' | 'tail'; text: string; sourceTimeUs: number }

/** 清洗后、且在成片当前取用区间内仍留在开头或结尾的不超过两个字小句。 */
function shortEdgeSentences(speech: OutputSelfCheckSourceSpeech, sourceInUs: number,
  sourceOutUs: number): ShortSentenceFinding[] {
  const cleaned = cleanSourceSpeech({ text: speech.text, words: speech.words, plannedLine: speech.plannedLine ?? null });
  if (!cleaned.words.length) return [];
  const plain = speech.words.map(word => word.text).join('');
  const sentences = splitSpeechSentences(speech.text, plain.length);
  if (!sentences.length) return [];
  let offset = 0;
  const offsets = speech.words.map(word => {
    const start = offset;
    offset += word.text.length;
    return { word, start, end: offset };
  });
  const active = offsets.filter(item => cleaned.words.some(word => word.startUs === item.word.startUs
    && word.text === item.word.text) && item.word.endUs > sourceInUs && item.word.startUs < sourceOutUs);
  if (!active.length) return [];
  const keptStart = active[0];
  const keptEnd = active.at(-1)!;
  const sentenceAt = (charIndex: number) => sentences.find(sentence => charIndex >= sentence.from && charIndex < sentence.to)
    ?? sentences.find(sentence => sentence.to === charIndex) ?? null;
  const headSentence = sentenceAt(keptStart.start);
  const tailSentence = sentenceAt(keptEnd.end - 1);
  const out: ShortSentenceFinding[] = [];
  const seen = new Set<string>();
  if (headSentence) {
    const text = plain.slice(Math.max(headSentence.from, keptStart.start), headSentence.to);
    const key = `${headSentence.from}:${headSentence.to}:${text}`;
    if ([...text].length <= SHORT_EDGE_CHARS && !seen.has(key)) {
      seen.add(key);
      out.push({ edge: 'head', text, sourceTimeUs: Math.max(sourceInUs, keptStart.word.startUs) });
    }
  }
  if (tailSentence) {
    const text = plain.slice(tailSentence.from, Math.min(tailSentence.to, keptEnd.end));
    const key = `${tailSentence.from}:${tailSentence.to}:${text}`;
    if ([...text].length <= SHORT_EDGE_CHARS && !seen.has(key)) {
      seen.add(key);
      out.push({ edge: 'tail', text, sourceTimeUs: Math.min(sourceOutUs, keptEnd.word.endUs) });
    }
  }
  return out;
}

function normCueText(value: string): string {
  return value.replace(/[\p{P}\p{S}\s]/gu, '');
}

function isUnleveled(sound: OutputSelfCheckSound): boolean {
  if (sound.autoGainLimited === true) return true;
  if (sound.status === 'unmeasured' || sound.status === undefined) return true;
  return Math.abs(sound.autoGainDb ?? 0) >= AUTO_GAIN_LIMIT_DB;
}

function checkMusicFindings(input: OutputSelfCheckInput): OutputSelfCheckFinding[] {
  if (!input.music || (input.music.loudnessStatus === 'measured' && !input.music.autoGainLimited)) return [];
  return [{
    tone: 'yellow',
    code: 'unleveled_music',
    message: '配乐没有调平：整首响度无法测量，或自动音量已到上限',
    bodyTimeUs: 0,
    location: { kind: 'music', trackId: input.music.trackId },
  }];
}

function checkSoundSpeechFindings(input: OutputSelfCheckInput,
  soundSpans: Array<{ sound: OutputSelfCheckSound; span: SpeechSpan }>): OutputSelfCheckFinding[] {
  const findings: OutputSelfCheckFinding[] = [];
  for (const sound of input.sounds) {
    const span = speechSpan(sound, input);
    soundSpans.push({ sound, span });
    if (isUnleveled(sound)) {
      findings.push({
        tone: 'yellow',
        code: 'unleveled_audio',
        message: `第 ${seconds(sound.timelineStartUs)} 秒的声音没有调平（响度无法测量或自动音量已到上限）`,
        bodyTimeUs: sound.timelineStartUs,
        location: soundLocation(input, sound),
        soundId: sound.id,
        ...(sound.linkedVideoClipId ? { clipId: sound.linkedVideoClipId } : {}),
      });
    }
    if (sound.kind !== 'source') continue;
    const speech = input.sourceSpeech[sound.mediaId];
    if (!speech) continue;
    const cleaned = cleanSourceSpeech({ text: speech.text, words: speech.words, plannedLine: speech.plannedLine ?? null });
    const includesRemovedHead = cleaned.headCutEndUs != null && sound.sourceInUs < cleaned.headCutEndUs;
    const includesRemovedTail = cleaned.tailCutStartUs != null && sound.sourceOutUs > cleaned.tailCutStartUs;
    if (includesRemovedHead || includesRemovedTail) {
      findings.push({
        tone: 'red',
        code: 'source_clapper',
        message: '这段原声仍有倒数或口令，当前清洗规矩会把它剪掉',
        bodyTimeUs: sound.timelineStartUs,
        location: soundLocation(input, sound),
        soundId: sound.id,
        ...(sound.linkedVideoClipId ? { clipId: sound.linkedVideoClipId } : {}),
      });
      continue;
    }

    const cues = input.subtitleCues
      .filter(cue => cue.sourceSegmentId === sound.id)
      .sort((left, right) => left.startUs - right.startUs);
    const first = cues[0];
    const last = cues.at(-1);
    if (first && edgeIsClapper(first.text, 'head', speech.plannedLine)) {
      findings.push({
        tone: 'red',
        code: 'source_clapper',
        message: '这段原声的第一条字幕以倒数或口令开头',
        bodyTimeUs: first.startUs,
        location: cueLocation(input, first),
        soundId: sound.id,
        cueId: first.id,
      });
    } else if (last && edgeIsClapper(last.text, 'tail', speech.plannedLine)) {
      findings.push({
        tone: 'red',
        code: 'source_clapper',
        message: '这段原声的最后一条字幕以倒数或口令结尾',
        bodyTimeUs: last.endUs,
        location: cueLocation(input, last),
        soundId: sound.id,
        cueId: last.id,
      });
    }

    for (const short of shortEdgeSentences(speech, sound.sourceInUs, sound.sourceOutUs)) {
      const bodyTimeUs = sound.timelineStartUs + Math.min(sound.timelineEndUs - sound.timelineStartUs,
        Math.max(0, short.sourceTimeUs - sound.sourceInUs));
      findings.push({
        tone: 'yellow',
        code: 'short_edge_sentence',
        message: `这段原声的${short.edge === 'head' ? '开头' : '结尾'}还剩短句「${short.text}」，请确认是不是没剪干净的口令`,
        bodyTimeUs,
        location: soundLocation(input, sound),
        soundId: sound.id,
        ...(sound.linkedVideoClipId ? { clipId: sound.linkedVideoClipId } : {}),
      });
    }
  }
  return findings;
}

function checkSilenceFindings(input: OutputSelfCheckInput,
  soundSpans: ReadonlyArray<{ sound: OutputSelfCheckSound; span: SpeechSpan }>): OutputSelfCheckFinding[] {
  const findings: OutputSelfCheckFinding[] = [];
  const ordered = [...soundSpans].sort((left, right) => left.span.startUs - right.span.startUs || left.span.endUs - right.span.endUs);
  if (ordered.length) {
    const first = ordered[0];
    if (first.span.startUs > OPENING_SILENCE_US) {
      findings.push({
        tone: 'yellow',
        code: 'opening_silence',
        message: `正片开头有 ${seconds(first.span.startUs)} 秒没人说话`,
        bodyTimeUs: 0,
        location: soundLocation(input, first.sound),
        soundId: first.sound.id,
        ...(first.sound.linkedVideoClipId ? { clipId: first.sound.linkedVideoClipId } : {}),
      });
    }
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      const gap = current.span.startUs - previous.span.endUs;
      if (gap > MIDDLE_SILENCE_US) {
        findings.push({
          tone: 'yellow',
          code: 'middle_silence',
          message: `第 ${seconds(previous.span.endUs)} 秒后空了 ${seconds(gap)} 秒，中间没人说话`,
          bodyTimeUs: previous.span.endUs,
          location: soundLocation(input, previous.sound),
          soundId: previous.sound.id,
          ...(previous.sound.linkedVideoClipId ? { clipId: previous.sound.linkedVideoClipId } : {}),
        });
      }
    }
    const last = ordered.at(-1)!;
    const tail = input.bodyDurationUs - last.span.endUs;
    if (tail > TAIL_SILENCE_US) {
      findings.push({
        tone: 'yellow',
        code: 'tail_silence',
        message: `片尾空了 ${seconds(tail)} 秒，超过 1.50 秒`,
        bodyTimeUs: last.span.endUs,
        location: soundLocation(input, last.sound),
        soundId: last.sound.id,
        ...(last.sound.linkedVideoClipId ? { clipId: last.sound.linkedVideoClipId } : {}),
      });
    }
  } else if (input.bodyDurationUs > OPENING_SILENCE_US) {
    findings.push({
      tone: 'yellow',
      code: 'opening_silence',
      message: `正片开头有 ${seconds(input.bodyDurationUs)} 秒没人说话`,
      bodyTimeUs: 0,
      location: { kind: 'body' },
    });
  }
  return findings;
}

function checkActionFindings(input: OutputSelfCheckInput): OutputSelfCheckFinding[] {
  const findings: OutputSelfCheckFinding[] = [];
  for (const clip of input.clips) {
    const action = clip.action;
    if (!action?.seen) continue;
    const tolerance = Math.max(0, action.stepUs);
    if (clip.sourceStartUs + tolerance < action.startUs) {
      findings.push({
        tone: 'yellow',
        code: 'action_prep',
        message: `第 ${seconds(clip.timelineStartUs)} 秒的镜头取到了动作开始前的准备画面`,
        bodyTimeUs: clip.timelineStartUs,
        location: clipLocation(input, clip.clipId),
        clipId: clip.clipId,
      });
    }
    if (action.doneUs !== null && clip.sourceEndUs + tolerance < action.doneUs) {
      findings.push({
        tone: 'yellow',
        code: 'action_incomplete',
        message: `第 ${seconds(clip.timelineStartUs)} 秒的镜头没有演到动作做完`,
        bodyTimeUs: clip.timelineStartUs,
        location: clipLocation(input, clip.clipId),
        clipId: clip.clipId,
      });
    }
  }
  return findings;
}

function checkSubtitleFindings(input: OutputSelfCheckInput): OutputSelfCheckFinding[] {
  const findings: OutputSelfCheckFinding[] = [];
  for (const cue of input.subtitleCues) {
    if ([...normCueText(cue.text)].length === 1) {
      findings.push({
        tone: 'yellow',
        code: 'single_char_subtitle',
        message: `第 ${seconds(cue.startUs)} 秒的字幕只有 1 个字「${normCueText(cue.text)}」`,
        bodyTimeUs: cue.startUs,
        location: cueLocation(input, cue),
        cueId: cue.id,
      });
    }
  }
  return findings;
}

/** 纯计算：按成片当前内容与冻结事实，找出需要审片人处理的红、黄提示。 */
export function checkOutputSelfCheck(input: OutputSelfCheckInput): OutputSelfCheckFinding[] {
  const soundSpans: Array<{ sound: OutputSelfCheckSound; span: SpeechSpan }> = [];
  return [
    ...checkMusicFindings(input),
    ...checkSoundSpeechFindings(input, soundSpans),
    ...checkSilenceFindings(input, soundSpans),
    ...checkActionFindings(input),
    ...checkSubtitleFindings(input),
  ];
}
