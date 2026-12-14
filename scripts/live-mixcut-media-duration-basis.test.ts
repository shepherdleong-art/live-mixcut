// 原片时长核验：画面按视频流、原声按音轨，容器时长只作兼容。
// 用真实 FFmpeg 造「画面比音轨短」的相机原片，走公开探测与成片声音核验。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeVideoMedia, runFfmpeg } from '../lib/ffmpeg.ts';
import {
  MEDIA_DURATION_BASIS_VERSION, mediaDurationBases, matchesFrozenDuration, pictureRangeViolation,
  sourceAudioRangeViolation,
} from '../lib/live-mixcut/media-duration-basis.ts';
import { readFormulaOutputBasis, reconcileFormulaOutputAudio } from '../lib/live-mixcut/formula/output-audio.ts';

const US = 1_000_000;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-duration-basis-'));
const near = (actual: number, expected: number, toleranceUs = 60_000): boolean => Math.abs(actual - expected) <= toleranceUs;

try {
  // IMG_1074 型：25fps 画面 5.48 秒（137 帧，原始 5.485 秒按帧向内对齐），AAC 音轨 6.044 秒；不加 -shortest。
  const camera = path.join(root, 'IMG_1074.MP4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=green:s=160x90:r=25:d=5.48',
    '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=6.044',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', camera,
  ]);
  const cameraProbe = await probeVideoMedia(camera);
  assert.equal(cameraProbe.errorMessage, undefined, cameraProbe.errorMessage);
  const cameraBases = mediaDurationBases(cameraProbe);

  // 画面长度来自视频流，容器和音轨比它长；旧字段 durationUs 仍是容器时长。
  assert(near(cameraBases.pictureUs, 5.48 * US, 1), `画面流时长 ${cameraBases.pictureUs}`);
  assert(near(cameraBases.audioUs, 6.044 * US), `音轨时长 ${cameraBases.audioUs}`);
  assert(near(cameraBases.containerUs, 6.044 * US), `容器时长 ${cameraBases.containerUs}`);
  assert(cameraBases.pictureUs < cameraBases.audioUs, '画面必须比音轨短：IMG_1074 的真实形态');
  assert.equal(cameraBases.pictureFromStream, true);
  const fallback = mediaDurationBases({ ...cameraProbe, videoDurationSource: 'container', audioDurationSource: 'container' });
  assert.equal(fallback.pictureFromStream, false);
  assert.equal(fallback.audioFromStream, false);
  assert.equal(cameraBases.audioFromStream, true);
  assert(cameraProbe.videoDurationSource, '画面时长必须标记来源');
  assert(near(cameraProbe.videoDurationUs!, cameraBases.pictureUs, 1), 'VideoMediaProbe 直接给出画面流时长');
  assert.equal(cameraProbe.videoStartUs, 0);

  // 合法取段：出点落在画面最后一帧上。
  const pictureOk = pictureRangeViolation(cameraBases, { assetId: 'asset-1074', logicalCode: 'M39',
    fileName: 'IMG_1074.MP4', range: { inUs: 0, outUs: cameraBases.pictureUs } });
  assert.equal(pictureOk, null, '画面出点等于画面长度是合法取段');
  const audioOk = sourceAudioRangeViolation(cameraBases, { assetId: 'asset-1074', logicalCode: 'M39',
    fileName: 'IMG_1074.MP4', range: { inUs: 0, outUs: 6 * US } });
  assert.equal(audioOk, null, '原声出点落在音轨内是合法取段（画面之外不影响音轨）');

  // 真实越界一：画面出点越过视频流，但仍落在容器/音轨内。
  const pictureOver = pictureRangeViolation(cameraBases, { assetId: 'asset-1074', logicalCode: 'M39',
    fileName: 'IMG_1074.MP4', range: { inUs: 1 * US, outUs: 5.52 * US } });
  assert(pictureOver, '画面越界必须报错');
  for (const token of ['M39', 'IMG_1074.MP4', '1.000', '5.520', '画面只有', '音轨', '重试核验', '换镜', '恢复原声']) {
    assert(pictureOver!.includes(token), `画面越界提示缺少「${token}」：${pictureOver}`);
  }
  // 真实越界二：原声出点越过音轨。
  const audioOver = sourceAudioRangeViolation(cameraBases, { assetId: 'asset-1074', logicalCode: 'M39',
    fileName: 'IMG_1074.MP4', range: { inUs: 0, outUs: 6.2 * US } });
  assert(audioOver, '原声越界必须报错');
  for (const token of ['原声越界', '0.000', '6.200', '音轨只有', '画面', '恢复原声']) {
    assert(audioOver!.includes(token), `原声越界提示缺少「${token}」：${audioOver}`);
  }

  // 脚本预估时长：只在提示里说明，不参与原片越界判断。
  // 真实越界提示要同时写清「所取区间、画面长度、音轨长度、脚本预估时长」四档。
  const pictureOverEstimated = pictureRangeViolation(cameraBases, { assetId: 'asset-1074', logicalCode: 'M39',
    fileName: 'IMG_1074.MP4', range: { inUs: 1 * US, outUs: 5.52 * US }, estimatedDurationUs: 6 * US });
  assert(pictureOverEstimated, '有脚本预估时长时仍按画面流判越界');
  for (const token of ['1.000', '5.520', '画面只有', '音轨', '脚本预估 6.000 秒']) {
    assert(pictureOverEstimated!.includes(token), `画面越界提示缺少「${token}」：${pictureOverEstimated}`);
  }
  const audioOverEstimated = sourceAudioRangeViolation(cameraBases, { assetId: 'asset-1074', logicalCode: 'M39',
    fileName: 'IMG_1074.MP4', range: { inUs: 0, outUs: 6.2 * US }, estimatedDurationUs: 7.5 * US });
  assert(audioOverEstimated, '有脚本预估时长时仍按音轨判越界');
  for (const token of ['0.000', '6.200', '音轨只有', '画面', '脚本预估 7.500 秒']) {
    assert(audioOverEstimated!.includes(token), `原声越界提示缺少「${token}」：${audioOverEstimated}`);
  }
  // 合法取段不会因为脚本预估更长/更短就被判成越界。
  for (const estimatedDurationUs of [0.5 * US, 60 * US, 0]) {
    assert.equal(pictureRangeViolation(cameraBases, { assetId: 'asset-1074', range: { inUs: 0, outUs: cameraBases.pictureUs },
      estimatedDurationUs }), null, `脚本预估 ${estimatedDurationUs / US} 秒不能把合法画面判成越界`);
    assert.equal(sourceAudioRangeViolation(cameraBases, { assetId: 'asset-1074', range: { inUs: 0, outUs: 6 * US },
      estimatedDurationUs }), null, `脚本预估 ${estimatedDurationUs / US} 秒不能把合法原声判成越界`);
  }
  // 越界提示也不会因为脚本预估很短就放行。
  assert(pictureRangeViolation(cameraBases, { assetId: 'asset-1074', range: { inUs: 0, outUs: 5.52 * US },
    estimatedDurationUs: 1 * US }), '脚本预估再短也不能放过画面越界');

  // 音轨比画面短：容器时长仍然很长，但原声出点已经越过音轨。
  const shortAudio = path.join(root, 'short-audio.mp4');
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=25:d=6.044',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5.9',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', shortAudio,
  ]);
  const shortBases = mediaDurationBases(await probeVideoMedia(shortAudio));
  assert(shortBases.audioUs < shortBases.pictureUs, '夹具：音轨比画面短');
  assert.equal(sourceAudioRangeViolation(shortBases, { assetId: 'a', range: { inUs: 0, outUs: 5.95 * US } }) !== null, true,
    '容器时长不能替音轨背书');

  // 没有音轨时不能声称原声可用。
  const silent = path.join(root, 'silent.mp4');
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=red:s=160x90:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', silent]);
  const silentBases = mediaDurationBases(await probeVideoMedia(silent));
  assert.equal(silentBases.audioUs, 0);
  assert.match(sourceAudioRangeViolation(silentBases, { assetId: 'silent', range: { inUs: 0, outUs: US } })!, /没有音轨/);

  // 冻结依据混用三种口径都算同一份原片；三条都对不上才判原片已变。
  assert.equal(matchesFrozenDuration(cameraBases, cameraBases.containerUs), true, '容器口径');
  assert.equal(matchesFrozenDuration(cameraBases, cameraBases.audioUs), true, '音轨口径');
  assert.equal(matchesFrozenDuration(cameraBases, 5.485 * US), true, '未对齐的画面流口径允许一帧取整差');
  assert.equal(matchesFrozenDuration(cameraBases, 4 * US), false, '对不上任何口径说明原片已变');

  const fingerprint = `sha256:${'a'.repeat(64)}`;
  const source = (overrides: Record<string, unknown> = {}) => ({
    mediaId: 'source:slot-1', kind: 'source' as const, slotId: 'slot-1', assetId: 'asset-1074',
    logicalCode: 'M39', fileName: 'IMG_1074.MP4', contentFingerprint: fingerprint,
    sourceDurationUs: Math.round(5.485 * US), verifiedInUs: 0, verifiedOutUs: Math.round(5.4 * US),
    words: [{ id: 'w1', text: '颈和腰都能靠住', sourceInUs: 4 * US, sourceOutUs: Math.round(5.4 * US) }],
    ...overrides,
  });
  const clip = (outUs: number) => ({ clipId: 'clip-1', segmentId: 'slot-1', assetId: 'asset-1074',
    contentFingerprint: fingerprint, sourceStartUs: 0, sourceEndUs: outUs, timelineStartUs: 0, timelineEndUs: outUs,
    playbackRate: 1 });
  const audioPlan = (outUs: number) => ({ version: 1, revision: 0, bodyDurationUs: outUs, issues: [],
    clips: [{ id: 'source:slot-1', mediaId: 'source:slot-1', kind: 'source', linkedVideoClipId: 'clip-1',
      sourceInUs: 0, sourceOutUs: outUs, timelineStartUs: 0, timelineEndUs: outUs, gainDb: 0 }] });

  // 旧记录按画面口径冻结时长；原片身份没变时按新口径可读。
  const basis = readFormulaOutputBasis({ version: 1, selectionStageId: 'sel', timelineStageId: 'sch',
    audioSources: [source()], videoSources: [{ mediaId: 'clip-1', assetId: 'asset-1074',
      contentFingerprint: fingerprint, logicalCode: 'M39', fileName: 'IMG_1074.MP4' }] })!;
  assert.equal(basis.audioSources[0].sourceDurationUs, Math.round(5.485 * US));
  assert.equal(basis.audioSources[0].logicalCode, 'M39');
  assert.equal(basis.videoSources?.[0].fileName, 'IMG_1074.MP4');

  // 完整保留受保护台词：不报截断。
  const complete = { formula: basis, audioPlan: audioPlan(Math.round(5.4 * US)) };
  reconcileFormulaOutputAudio(complete, [clip(Math.round(5.4 * US))]);
  assert.deepEqual((complete.audioPlan as { issues: unknown[] }).issues, [], '完整保留的台词不能报截断');

  // 脚本 6 型：受保护台词被编辑截断，必须保留提示。
  const truncated = { formula: basis, audioPlan: audioPlan(Math.round(4.5 * US)) };
  reconcileFormulaOutputAudio(truncated, [clip(Math.round(4.5 * US))]);
  const issues = (truncated.audioPlan as { issues: Array<{ code: string; message: string }> }).issues;
  assert(issues.some(issue => issue.code === 'speech_incomplete'), `受保护台词被截断必须报 speech_incomplete：${JSON.stringify(issues)}`);

  // 修复音轨尾差（可用长度改按音轨算）不能把截断放行。
  const tailFixed = { formula: { ...basis, audioSources: [{ ...basis.audioSources[0], sourceDurationUs: cameraBases.audioUs }] },
    audioPlan: audioPlan(Math.round(4.5 * US)) };
  reconcileFormulaOutputAudio(tailFixed, [clip(Math.round(4.5 * US))]);
  const tailIssues = (tailFixed.audioPlan as { issues: Array<{ code: string; message: string }> }).issues;
  assert(tailIssues.some(issue => issue.code === 'speech_incomplete'),
    `音轨尾差不改变台词是否被截断：${JSON.stringify(tailIssues)}`);

  // 内容变化仍然拦截：冻结的依据读不出来。
  assert.throws(() => readFormulaOutputBasis({ version: 1, selectionStageId: 'sel', timelineStageId: 'sch',
    audioSources: [source({ verifiedOutUs: 6 * US })], videoSources: [] }), /原声区间与保存的来源不一致/);

  // 历史结果与新核验的版本必须能区分。
  assert.equal(MEDIA_DURATION_BASIS_VERSION, 'formula-media-duration-basis/1');
  const { isCurrentFormulaExecutionResult } = await import('../lib/live-mixcut/formula/execution-store.ts');
  const executionResult = { version: 2, status: 'ready', executionReady: true,
    durationBasisVersion: MEDIA_DURATION_BASIS_VERSION, outputVersionId: 'out', checkedEditRevision: 0,
    contentContractHash: fingerprint, audioMode: 'source', contract: {}, checkedAt: '2026-12-10T00:00:00.000Z' };
  assert.equal(isCurrentFormulaExecutionResult(executionResult), true, '当前口径的结果才有效');
  assert.equal(isCurrentFormulaExecutionResult({ ...executionResult, version: 1, durationBasisVersion: undefined }), false,
    '旧结果不能冒充按新口径做过的检查');
  assert.equal(isCurrentFormulaExecutionResult({ ...executionResult, durationBasisVersion: 'formula-media-duration-basis/0' }), false,
    '口径版本不同不能当成已通过');

  console.log('原片时长核验：画面流/音轨/容器三口径、合法取段、两类越界定位、受保护台词截断、口径版本通过');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
