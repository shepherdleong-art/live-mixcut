import { createHash } from 'node:crypto';
import { audioEdgeFades, audioEdgeFilter } from './audio-edges.ts';

export const PREVIEW_VOICE_TRACK_VERSION = 'preview-voice-track/1';

export interface PreviewVoiceTrackClip {
  id: string;
  mediaId: string;
  kind: 'source' | 'narration';
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
  gainDb: number;
}

export interface PreviewVoiceTrackSource {
  mediaId: string;
  kind: 'source' | 'narration';
  contentFingerprint: string;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

export function previewVoiceTrackHash(input: {
  bodyDurationUs: number;
  clips: readonly PreviewVoiceTrackClip[];
  sources: readonly PreviewVoiceTrackSource[];
}): string {
  return createHash('sha256').update(stableJson({
    version: PREVIEW_VOICE_TRACK_VERSION,
    bodyDurationUs: input.bodyDurationUs,
    clips: input.clips,
    sources: input.sources.map(source => ({
      mediaId: source.mediaId,
      kind: source.kind,
      contentFingerprint: source.contentFingerprint,
    })).sort((left, right) => left.mediaId.localeCompare(right.mediaId)),
  })).digest('hex');
}

function seconds(us: number): string {
  return (us / 1_000_000).toFixed(6);
}

/**
 * 一次性把全部原声与配音按提词时间排进一条连续人声轨。
 * 每段仍是独立来源文件；这里只做预览派生，不改正式导出/frozen plan。
 */
export function buildPreviewVoiceTrackFilter(input: {
  bodyDurationUs: number;
  clips: readonly PreviewVoiceTrackClip[];
}): { filter: string; inputs: number; sourceOrder: string[] } {
  if (!Number.isSafeInteger(input.bodyDurationUs) || input.bodyDurationUs <= 0) throw new Error('预览人声轨时长无效');
  const clips = [...input.clips].sort((left, right) => left.timelineStartUs - right.timelineStartUs);
  if (!clips.length) throw new Error('预览人声轨没有声音片段');
  const edges = audioEdgeFades(clips.map(clip => ({
    ...clip,
    sourceKey: clip.mediaId,
    sourceStartUs: clip.sourceInUs,
    sourceEndUs: clip.sourceOutUs,
  })));
  const sourceOrder = [...new Set(clips.map(clip => clip.mediaId))];
  const inputIndex = new Map(sourceOrder.map((mediaId, index) => [mediaId, index]));
  const chains = clips.map((clip, index) => {
    const durationUs = clip.timelineEndUs - clip.timelineStartUs;
    const fade = audioEdgeFilter(edges.get(clip.id)!, durationUs);
    const volume = Math.abs(clip.gainDb) > 0.001 ? `,volume=${clip.gainDb.toFixed(3)}dB` : '';
    const delayMs = Math.round(clip.timelineStartUs / 1000);
    return `[${inputIndex.get(clip.mediaId)}:a]atrim=start=${seconds(clip.sourceInUs)}:end=${seconds(clip.sourceOutUs)},`
      + `asetpts=PTS-STARTPTS${volume}${fade ? `,${fade}` : ''},`
      + `aformat=sample_rates=48000:channel_layouts=stereo,adelay=delays=${delayMs}:all=1[s${index}]`;
  });
  const labels = clips.map((_, index) => `[s${index}]`).join('');
  chains.push(`${labels}amix=inputs=${clips.length}:duration=longest:dropout_transition=0:normalize=0,`
    + `apad=whole_dur=${seconds(input.bodyDurationUs)},`
    + `atrim=start=0:end=${seconds(input.bodyDurationUs)},aformat=sample_rates=48000:channel_layouts=stereo[voice]`);
  return { filter: chains.join(';'), inputs: sourceOrder.length, sourceOrder };
}

export function buildPreviewVoiceTrackArgs(input: {
  bodyDurationUs: number;
  clips: readonly PreviewVoiceTrackClip[];
  clipPaths: ReadonlyMap<string, string>;
  outputPath: string;
}): string[] {
  for (const clip of input.clips) {
    if (!input.clipPaths.get(clip.mediaId)) throw new Error(`预览人声缺少来源文件：${clip.mediaId}`);
  }
  const { filter, sourceOrder } = buildPreviewVoiceTrackFilter(input);
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    ...sourceOrder.flatMap(mediaId => ['-i', input.clipPaths.get(mediaId)!]),
    '-filter_complex', filter,
    '-map', '[voice]',
    '-ar', '48000', '-ac', '2', '-c:a', 'flac', '-compression_level', '1',
    input.outputPath,
  ];
}
