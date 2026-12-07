import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import ffmpeg from 'ffmpeg-static';
import {
  buildPreviewVoiceTrackArgs,
  previewVoiceTrackHash,
  type PreviewVoiceTrackClip,
} from '../lib/media-core/preview-voice-track-format.ts';
import { continuousPreviewAudioTimeline } from '../lib/media-core/preview-audio-timeline.ts';
import { combinedSpeechGainDb } from '../lib/live-mixcut/audio-loudness.ts';
import { previewTrackIdentity } from '../lib/live-mixcut/formula/preview-voice-track.ts';
import { formulaOutputPreviewMedia } from '../lib/live-mixcut/formula/output-preview.ts';
import type { FormulaOutputAudioPlan, FormulaOutputBasis } from '../lib/live-mixcut/formula/output-audio.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-two-track-'));
function run(args: string[]): Buffer {
  const result = spawnSync(ffmpeg!, args, { maxBuffer: 16 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
function toneAmplitude(pcm: Float32Array, atSec: number, frequency: number): number {
  const start = Math.round(atSec * 48_000);
  const length = Math.min(4_800, pcm.length - start);
  let real = 0;
  let imaginary = 0;
  for (let index = 0; index < length; index += 1) {
    const phase = 2 * Math.PI * frequency * index / 48_000;
    real += pcm[start + index]! * Math.cos(phase);
    imaginary += pcm[start + index]! * Math.sin(phase);
  }
  return 2 * Math.hypot(real, imaginary) / Math.max(1, length);
}

try {
  const first = path.join(root, 'first.wav');
  const second = path.join(root, 'second.wav');
  run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=48000', '-ac', '1', '-y', first]);
  run(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=1:sample_rate=48000', '-ac', '1', '-y', second]);
  const clips: PreviewVoiceTrackClip[] = [
    { id: 'voice-1', mediaId: 'm1', kind: 'narration', sourceInUs: 0, sourceOutUs: 1_000_000,
      timelineStartUs: 0, timelineEndUs: 1_000_000, gainDb: 0 },
    { id: 'source-2', mediaId: 'm2', kind: 'source', sourceInUs: 0, sourceOutUs: 1_000_000,
      timelineStartUs: 2_000_000, timelineEndUs: 3_000_000, gainDb: -6 },
  ];
  const output = path.join(root, 'voice-track.flac');
  const started = performance.now();
  run(buildPreviewVoiceTrackArgs({
    bodyDurationUs: 4_000_000,
    clips,
    clipPaths: new Map([['m1', first], ['m2', second]]),
    outputPath: output,
  }));
  const generationMs = performance.now() - started;
  assert.equal(fs.existsSync(output), true);
  const bytes = run(['-v', 'error', '-i', output, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
  const samples = new Float32Array(bytes.length / 4);
  for (let index = 0; index < samples.length; index += 1) samples[index] = bytes.readFloatLE(index * 4);
  assert(Math.abs(samples.length / 48_000 - 4) < 0.02, '连续人声轨长度覆盖整条正文');
  assert(toneAmplitude(samples, 0.5, 440) > 0.1, '第一句在片头后从 0 秒开始');
  assert(toneAmplitude(samples, 1.5, 440) < 0.02, '两段之间的空隙保持静音');
  assert(toneAmplitude(samples, 2.5, 880) > 0.06, '第二段落在自己的时间坐标且带手动增益');
  assert(generationMs < 10_000);

  const base = { bodyDurationUs: 4_000_000, sources: [
    { mediaId: 'm1', kind: 'narration' as const, contentFingerprint: 'sha256:a' },
    { mediaId: 'm2', kind: 'source' as const, contentFingerprint: 'sha256:b' },
  ] };
  const hash = previewVoiceTrackHash({ ...base, clips });
  assert.equal(hash, previewVoiceTrackHash({ ...base, clips: structuredClone(clips) }));
  assert.notEqual(hash, previewVoiceTrackHash({ ...base, clips: clips.map((clip, index) =>
    index ? { ...clip, gainDb: -3 } : clip) }), '增益变化必须重混');
  assert.notEqual(hash, previewVoiceTrackHash({ ...base, clips: clips.map((clip, index) =>
    index ? { ...clip, timelineStartUs: 1_500_000, timelineEndUs: 2_500_000 } : clip) }), '人声挪位必须重混');
  assert.notEqual(hash, previewVoiceTrackHash({ ...base, sources: [{ ...base.sources[0]!, contentFingerprint: 'sha256:changed' },
    base.sources[1]!], clips }), '单句重配后内容身份变化必须重混');

  // 读侧（生成 voiceTrack URL 的内容哈希）与生成侧（实际编码 FLAC 的输入）必须共用同一份
  // 组合增益：自动音量 + 手动音量 + 配音总音量（只有配音段加配音总音量）。
  const basis: FormulaOutputBasis = {
    version: 1, selectionStageId: 'selection-1', timelineStageId: 'timeline-1',
    audioSources: [
      { mediaId: 'm1', kind: 'narration', contentFingerprint: 'sha256:a', sourceDurationUs: 1_000_000,
        verifiedInUs: 0, verifiedOutUs: 1_000_000, words: [] },
      { mediaId: 'm2', kind: 'source', contentFingerprint: 'sha256:b', sourceDurationUs: 1_000_000,
        verifiedInUs: 0, verifiedOutUs: 1_000_000, words: [], slotId: 'slot-2', assetId: 'asset-2' },
    ],
  };
  const loudPlan: FormulaOutputAudioPlan = {
    version: 1, revision: 3, bodyDurationUs: 4_000_000,
    clips: [
      { id: 'voice-1', mediaId: 'm1', kind: 'narration', sourceInUs: 0, sourceOutUs: 1_000_000,
        timelineStartUs: 0, timelineEndUs: 1_000_000, gainDb: -6, autoGainDb: 2, status: 'measured' },
      { id: 'source-2', mediaId: 'm2', kind: 'source', sourceInUs: 0, sourceOutUs: 1_000_000,
        timelineStartUs: 2_000_000, timelineEndUs: 3_000_000, gainDb: -6, autoGainDb: 1, status: 'measured',
        linkedVideoClipId: 'video-2' },
    ],
    issues: [],
  };
  const narrationGainDb = -6;
  // 生成侧：真正编码进 FLAC 的身份。读侧（voiceTrack URL 的内容哈希）必须与它完全一致。
  const identity = previewTrackIdentity({ formula: basis, audioPlan: loudPlan, narration: { gainDb: narrationGainDb } });
  assert.equal(identity.clips[0]!.gainDb, combinedSpeechGainDb(2, -6, -6), '配音段 = 自动 + 手动 + 配音总音量');
  assert.equal(identity.clips[1]!.gainDb, combinedSpeechGainDb(1, -6, 0), '原声段不加配音总音量');
  const readSide = formulaOutputPreviewMedia('project-1', 'batch-1', 'plan-1', 'version-1',
    { audioPlan: loudPlan }, narrationGainDb, basis);
  assert(readSide, '读侧应能生成预览声音时间线');
  assert.equal(readSide!.audioTimeline.voiceTrack!.contentHash, identity.contentHash,
    '读侧 voiceTrack 内容哈希必须等于生成侧 identity 哈希');
  assert.deepEqual(readSide!.audioTimeline.clips.map(clip => clip.gainDb), identity.clips.map(clip => clip.gainDb),
    '播放器切片增益与混音输入一致');

  // 编码进 FLAC 的必须就是这份组合增益（否则只是哈希对上了、内容还是错的）。
  const loudOutput = path.join(root, 'voice-track-combined-gain.flac');
  run(buildPreviewVoiceTrackArgs({
    bodyDurationUs: 4_000_000,
    clips: identity.clips,
    clipPaths: new Map([['m1', first], ['m2', second]]),
    outputPath: loudOutput,
  }));
  const loudBytes = run(['-v', 'error', '-i', loudOutput, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
  const loudSamples = new Float32Array(loudBytes.length / 4);
  for (let index = 0; index < loudSamples.length; index += 1) loudSamples[index] = loudBytes.readFloatLE(index * 4);
  // ffmpeg sine 源幅度固定为 0.125；组合增益必须真实体现在解码幅度上。
  const expectedAmplitude = (db: number) => 0.125 * 10 ** (db / 20);
  for (const [label, atSec, frequency, gainDb] of [
    ['配音段', 0.5, 440, identity.clips[0]!.gainDb],
    ['原声段', 2.5, 880, identity.clips[1]!.gainDb],
  ] as const) {
    const amplitude = toneAmplitude(loudSamples, atSec, frequency);
    const expected = expectedAmplitude(gainDb);
    assert(Math.abs(amplitude - expected) < expected * 0.15,
      `${label}实际编码组合增益 ${gainDb}dB：${amplitude} vs ${expected}`);
  }

  const compact = continuousPreviewAudioTimeline({
    revisionId: 'r1', bodyDurationUs: 4_000_000, clips: [],
    voiceTrack: { url: '/voice.flac', contentHash: hash, bodyDurationUs: 4_000_000 },
  });
  assert.equal(compact?.clips.length, 1, '播放器只同步一条连续人声流');
  assert.equal(compact?.clips[0]?.url, '/voice.flac');
  assert.deepEqual(compact?.clips[0] && [compact.clips[0].timelineStartUs, compact.clips[0].timelineEndUs],
    [0, 4_000_000]);
  console.log('live-mixcut-preview-two-track: 连续人声轨、内容哈希与单流播放时间线通过');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
