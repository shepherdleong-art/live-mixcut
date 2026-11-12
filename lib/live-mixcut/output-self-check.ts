import { cleanSourceSpeech, splitSpeechSentences } from './source-speech-clean.ts';

export type OutputSelfCheckTone = 'red' | 'yellow' | 'gray';

export interface OutputSelfCheckFinding {
  tone: OutputSelfCheckTone;
  code: string;
  message: string;
  bodyTimeUs: number;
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
}

export interface OutputSelfCheckInput {
  bodyDurationUs: number;
  clips: OutputSelfCheckClip[];
  sounds: OutputSelfCheckSound[];
  subtitleCues: OutputSelfCheckCue[];
  sourceSpeech: Readonly<Record<string, OutputSelfCheckSourceSpeech>>;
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
const AUDIO_GAIN_LIMIT_DB = 20;

const seconds = (timeUs: number): string => (timeUs / 1_000_000).toFixed(2);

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

/** 清洗后仍留在开头或结尾、且不超过两个字的小句。 */
function shortEdgeSentences(speech: OutputSelfCheckSourceSpeech): ShortSentenceFinding[] {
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
  const keptStart = offsets.find(item => item.word.startUs === cleaned.words[0].startUs && item.word.text === cleaned.words[0].text);
  const keptEnd = [...offsets].reverse().find(item => item.word.startUs === cleaned.words.at(-1)!.startUs
    && item.word.text === cleaned.words.at(-1)!.text);
  if (!keptStart || !keptEnd) return [];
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
      out.push({ edge: 'head', text, sourceTimeUs: cleaned.startUs });
    }
  }
  if (tailSentence) {
    const text = plain.slice(tailSentence.from, Math.min(tailSentence.to, keptEnd.end));
    const key = `${tailSentence.from}:${tailSentence.to}:${text}`;
    if ([...text].length <= SHORT_EDGE_CHARS && !seen.has(key)) {
      seen.add(key);
      out.push({ edge: 'tail', text, sourceTimeUs: cleaned.endUs });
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
  return Math.abs(sound.autoGainDb ?? 0) >= AUDIO_GAIN_LIMIT_DB;
}

/** 纯计算：按成片当前内容与冻结事实，找出需要审片人处理的红、黄提示。 */
export function checkOutputSelfCheck(input: OutputSelfCheckInput): OutputSelfCheckFinding[] {
  const findings: OutputSelfCheckFinding[] = [];
  const soundSpans: Array<{ sound: OutputSelfCheckSound; span: SpeechSpan }> = [];
  for (const sound of input.sounds) {
    const span = speechSpan(sound, input);
    soundSpans.push({ sound, span });
    if (isUnleveled(sound)) {
      findings.push({
        tone: 'yellow',
        code: 'unleveled_audio',
        message: `第 ${seconds(sound.timelineStartUs)} 秒的声音没有调平（响度无法测量或自动音量已到上限）`,
        bodyTimeUs: sound.timelineStartUs,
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
        soundId: sound.id,
        cueId: first.id,
      });
    } else if (last && edgeIsClapper(last.text, 'tail', speech.plannedLine)) {
      findings.push({
        tone: 'red',
        code: 'source_clapper',
        message: '这段原声的最后一条字幕以倒数或口令结尾',
        bodyTimeUs: last.endUs,
        soundId: sound.id,
        cueId: last.id,
      });
    }

    for (const short of shortEdgeSentences(speech)) {
      const bodyTimeUs = sound.timelineStartUs + Math.min(sound.timelineEndUs - sound.timelineStartUs,
        Math.max(0, short.sourceTimeUs - sound.sourceInUs));
      findings.push({
        tone: 'yellow',
        code: 'short_edge_sentence',
        message: `这段原声的${short.edge === 'head' ? '开头' : '结尾'}还剩短句「${short.text}」，请确认是不是没剪干净的口令`,
        bodyTimeUs,
        soundId: sound.id,
        ...(sound.linkedVideoClipId ? { clipId: sound.linkedVideoClipId } : {}),
      });
    }
  }

  const ordered = [...soundSpans].sort((left, right) => left.span.startUs - right.span.startUs || left.span.endUs - right.span.endUs);
  if (ordered.length) {
    const first = ordered[0];
    if (first.span.startUs > OPENING_SILENCE_US) {
      findings.push({
        tone: 'yellow',
        code: 'opening_silence',
        message: `正片开头有 ${seconds(first.span.startUs)} 秒没人说话`,
        bodyTimeUs: 0,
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
    });
  }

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
        clipId: clip.clipId,
      });
    }
    if (action.doneUs !== null && clip.sourceEndUs + tolerance < action.doneUs) {
      findings.push({
        tone: 'yellow',
        code: 'action_incomplete',
        message: `第 ${seconds(clip.timelineStartUs)} 秒的镜头没有演到动作做完`,
        bodyTimeUs: clip.timelineStartUs,
        clipId: clip.clipId,
      });
    }
  }

  for (const cue of input.subtitleCues) {
    if ([...normCueText(cue.text)].length === 1) {
      findings.push({
        tone: 'yellow',
        code: 'single_char_subtitle',
        message: `第 ${seconds(cue.startUs)} 秒的字幕只有 1 个字「${normCueText(cue.text)}」`,
        bodyTimeUs: cue.startUs,
        cueId: cue.id,
      });
    }
  }
  return findings;
}
