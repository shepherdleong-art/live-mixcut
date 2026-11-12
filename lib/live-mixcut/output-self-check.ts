import { cleanSourceSpeech } from './source-speech-clean.ts';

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
  clips: readonly OutputSelfCheckClip[];
  sounds: readonly OutputSelfCheckSound[];
  subtitleCues: readonly OutputSelfCheckCue[];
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

/** 纯计算：按成片当前内容与冻结原声事实，找出必须处理的红色自检项。 */
export function checkOutputSelfCheck(input: OutputSelfCheckInput): OutputSelfCheckFinding[] {
  const findings: OutputSelfCheckFinding[] = [];
  for (const sound of input.sounds) {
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
  }
  return findings;
}
