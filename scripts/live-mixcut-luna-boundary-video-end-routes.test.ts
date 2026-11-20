import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFfmpeg } from '../lib/ffmpeg.ts';
import { runFormulaLunaBoundary, type FormulaLunaBoundaryInput } from '../lib/live-mixcut/formula/luna-boundary-orchestration.ts';
import type { FormulaSourceSpeechCache } from '../lib/live-mixcut/formula/speech-cache.ts';
import type { FormulaLunaBindingDecisionRecord } from '../lib/live-mixcut/formula/material-luna-boundary-store.ts';

const US = 1_000_000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-video-end-routes-'));

try {
  const filePath = path.join(root, 'video-4s-audio-7s.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=25:d=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=7',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', filePath,
  ]);
  const speechEntry = (
    text: string,
    words: Array<{ text: string; startUs: number; endUs: number }>,
  ): FormulaSourceSpeechCache => ({
    id: `speech-${text}`,
    projectId: 'p',
    contentFingerprint: 'content-4s',
    serviceIdentityJson: '{"adapter":"fixture"}',
    mediaDurationUs: 7 * US,
    status: 'transcribed',
    text,
    words,
    noSpeech: null,
    transcriptionIdentity: {
      adapterVersion: 'openai-word-transcription/1',
      model: 'fixture-asr',
      endpointHash: 'fixture',
    },
    createdAt: '2026-11-17T00:00:00.000Z',
  });
  const run = async (overrides: Partial<FormulaLunaBoundaryInput>) => runFormulaLunaBoundary({
    projectId: 'p',
    contentFingerprint: 'content-4s',
    inputFingerprint: 'input-4s',
    sourceName: 'video-4s-audio-7s.mp4',
    logicalCode: 'P1',
    plannedLine: null,
    durationUs: 7 * US,
    filePath,
    candidate: { media: { fps: 25 } } as FormulaLunaBoundaryInput['candidate'],
    manualRange: null,
    manualRangeRevision: null,
    manualRangeIssue: null,
    voice: { status: 'no', source: 'legacy_code' },
    speechEntry: null,
    speechConfigured: true,
    speechFailed: false,
    stages: null,
    existingDecision: null,
    cacheDir: path.join(root, 'cache'),
    signal: new AbortController().signal,
    callStage: async operation => operation(new AbortController().signal),
    assertActive: () => {},
    assertCurrent: () => {},
    cachedStageExists: () => false,
    ...overrides,
  });

  const manual = await run({
    manualRange: { startUs: 500_000, endUs: 6 * US },
    manualRangeRevision: 1,
  });
  assert.equal(manual.decision.status, 'needs_manual',
    'manual end beyond the decoded video stream is rejected even when audio lasts longer');

  const speech = await run({
    voice: { status: 'yes', source: 'vision_audio' },
    speechEntry: speechEntry('正式台词', [{ text: '正式台词', startUs: 2 * US, endUs: 3_500_000 }]),
    plannedLine: '正式台词',
  });
  assert.equal(speech.decision.status, 'complete');
  assert(speech.decision.facts!.durationUs >= 3_900_000 && speech.decision.facts!.durationUs <= 4_100_000,
    `speech route used container/audio duration: ${speech.decision.facts!.durationUs}`);
  assert(speech.decision.renderRangeUs!.endUs <= speech.decision.facts!.durationUs);
  const visualContext = structuredClone(speech.decision.facts!);
  visualContext.route = 'non_speech_visual_inset';
  visualContext.bindingInputs.speechType = 'non_speech';
  visualContext.bindingInputs.speechTypeSource = 'vision_observation';
  visualContext.coarseLocation = {
    status: 'complete',
    method: 'luna-coarse/1',
    rangeUs: { startUs: 3_000_000, endUs: 3_600_000 },
    reference: { kind: 'coarse_location', method: 'luna-coarse/1', cacheKey: 'prior-visual' },
    message: null,
  };
  const priorVisual = {
    facts: visualContext,
    contentFingerprint: 'content-4s',
    inputFingerprint: 'input-4s',
    decisionKey: 'prior-visual',
  } as FormulaLunaBindingDecisionRecord;
  const conflictSpeech = await run({
    voice: { status: 'yes', source: 'vision_audio' },
    speechEntry: speechEntry('正式台词', [{ text: '正式台词', startUs: 2 * US, endUs: 3_500_000 }]),
    plannedLine: '正式台词',
    existingDecision: priorVisual,
  });
  assert.match(conflictSpeech.decision.warnings.join('\n'), /视觉范围冲突/,
    'the speech route must surface an existing Luna visual/speech conflict');
  assert.deepEqual(conflictSpeech.decision.finalRangeUs, speech.decision.finalRangeUs,
    'the warning must not alter the ASR-derived hard endpoints');

  const commandOnly = await run({
    voice: { status: 'no', source: 'manual' },
    speechEntry: speechEntry('开始拍摄。产品展示。停机。', [
      { text: '开始拍摄', startUs: 500_000, endUs: 800_000 },
      { text: '产品展示', startUs: 1_200_000, endUs: 3_000_000 },
      { text: '停机', startUs: 3_400_000, endUs: 3_800_000 },
    ]),
  });
  assert.equal(commandOnly.decision.route, 'non_speech_commands');
  assert(commandOnly.decision.facts!.durationUs >= 3_900_000 && commandOnly.decision.facts!.durationUs <= 4_100_000,
    `command-only route used container/audio duration: ${commandOnly.decision.facts!.durationUs}`);
  assert.deepEqual(commandOnly.decision.finalRangeUs, { startUs: 800_000, endUs: 3_400_000 });

  console.log('luna video-end routes: manual, speech, command-only and stream probe respect decoded video end');
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  fs.rmSync(root, { recursive: true, force: true });
}
