import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { dataRoot } from '../../data-root.ts';
import { runFfmpeg } from '../../ffmpeg.ts';
import { processLifecycle } from '../../process-lifecycle.ts';
import { waitWithSignal } from '../../wait-with-signal.ts';
import { assertNoStorageSymlink } from '../../media-core/storage-path.ts';
import { projectAssetFileIdentity } from '../project-asset-media.ts';
import { BatchDomainError } from '../errors.ts';
import { combinedSpeechGainDb } from '../audio-loudness.ts';
import { normalizeNarrationGainDb } from '../../media-core/audio-gain.ts';
import { readFormulaOutputAudioPlan, readFormulaOutputBasis } from './output-audio.ts';
import {
  buildPreviewVoiceTrackArgs, previewVoiceTrackHash,
  type PreviewVoiceTrackClip, type PreviewVoiceTrackSource,
} from '../../media-core/preview-voice-track-format.ts';
import { resolveFormulaPreviewMedia } from './preview.ts';

const jobs = new Map<string, Promise<void>>();

export interface FormulaPreviewVoiceTrack {
  absolutePath: string;
  identity: ReturnType<typeof projectAssetFileIdentity>;
  mimeType: 'audio/flac';
  contentHash: string;
  cacheHit: boolean;
  generationMs: number;
}

function arrangementForOutput(db: Database.Database, projectId: string, batchId: string, planId: string, outputVersionId: string) {
  const row = db.prepare(`SELECT o.arrangementJson FROM live_mixcut_output_versions o
    JOIN live_mixcut_output_plans p ON p.id=o.planId
    JOIN live_mixcut_production_versions v ON v.id=p.batchVersionId
    JOIN live_mixcut_productions b ON b.id=v.batchId
    WHERE o.id=? AND p.id=? AND p.currentVersionId=o.id AND b.id=? AND b.projectId=?
      AND b.deletedAt IS NULL`).get(outputVersionId, planId, batchId, projectId) as
    { arrangementJson: string } | undefined;
  if (!row) throw new BatchDomainError('conflict', '成片预览已变化，请刷新');
  try {
    return JSON.parse(row.arrangementJson) as Record<string, unknown>;
  } catch {
    throw new BatchDomainError('conflict', '成片预览数据无法读取');
  }
}

/** 导出给测试：读侧 voiceTrack 哈希与生成侧编码输入必须来自同一份身份。 */
export function previewTrackIdentity(arrangement: Record<string, unknown>) {
  const basis = readFormulaOutputBasis(arrangement.formula);
  const plan = readFormulaOutputAudioPlan(arrangement.audioPlan);
  if (!basis || !plan) throw new BatchDomainError('conflict', '成片缺少声音依据');
  // 预览人声轨必须和成片用同一套响度：每段自动调平 + 人工音量 + 整条配音增益。
  // output-preview 用同一组值算 voiceHash，两边不一致会让预览音频 409「人声预览轨已变化」。
  const narration = arrangement.narration && typeof arrangement.narration === 'object' && !Array.isArray(arrangement.narration)
    ? arrangement.narration as Record<string, unknown> : {};
  const narrationGainDb = normalizeNarrationGainDb(narration.gainDb);
  const clips: PreviewVoiceTrackClip[] = plan.clips.map(clip => ({
    id: clip.id,
    mediaId: clip.mediaId,
    kind: clip.kind,
    sourceInUs: clip.sourceInUs,
    sourceOutUs: clip.sourceOutUs,
    timelineStartUs: clip.timelineStartUs,
    timelineEndUs: clip.timelineEndUs,
    gainDb: combinedSpeechGainDb(clip.autoGainDb ?? 0, clip.gainDb, clip.kind === 'narration' ? narrationGainDb : 0),
  }));
  const sources: PreviewVoiceTrackSource[] = basis.audioSources.map(source => ({
    mediaId: source.mediaId,
    kind: source.kind,
    contentFingerprint: source.contentFingerprint,
  }));
  return { basis, plan, clips, sources, contentHash: previewVoiceTrackHash({
    bodyDurationUs: plan.bodyDurationUs, clips, sources,
  }) };
}

function existingTrack(target: string, contentHash: string): FormulaPreviewVoiceTrack | null {
  try {
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.size <= 0) return null;
    return {
      absolutePath: target,
      identity: projectAssetFileIdentity(stat),
      mimeType: 'audio/flac',
      contentHash,
      cacheHit: true,
      generationMs: 0,
    };
  } catch {
    return null;
  }
}

/**
 * 首次播放时按内容哈希生成连续人声预览轨；同一内容只编码一次。
 * 文件只写软件数据根，不写原片目录；每句配音/原声源文件保持独立持久化。
 */
export async function resolveFormulaPreviewVoiceTrack(input: {
  db: Database.Database;
  projectId: string;
  batchId: string;
  planId: string;
  outputVersionId: string;
  signal: AbortSignal;
  expectedHash?: string | null;
  now?: () => number;
}): Promise<FormulaPreviewVoiceTrack> {
  input.signal.throwIfAborted();
  const now = input.now ?? Date.now;
  const arrangement = arrangementForOutput(input.db, input.projectId, input.batchId, input.planId, input.outputVersionId);
  const identity = previewTrackIdentity(arrangement);
  if (input.expectedHash && input.expectedHash !== identity.contentHash) {
    throw new BatchDomainError('conflict', '人声预览轨已变化，请刷新成片');
  }
  const target = assertNoStorageSymlink(dataRoot(), path.join(
    'storage', 'live-mixcut', 'cache', 'preview-voice-v1', `${identity.contentHash}.flac`,
  ));
  const cached = existingTrack(target, identity.contentHash);
  if (cached) return cached;

  const startedAt = now();
  let job = jobs.get(target);
  if (!job) {
    // Range requests share one cache entry. Only process shutdown cancels its generation.
    const controller = new AbortController();
    const signal = controller.signal;
    processLifecycle.requestControllers.add(controller);
    job = (async () => {
      const clipPaths = new Map<string, string>();
      for (const clip of identity.clips) {
        signal.throwIfAborted();
        if (clipPaths.has(clip.mediaId)) continue;
        const media = await resolveFormulaPreviewMedia(
          input.db, input.projectId, input.batchId, input.planId,
          identity.basis.selectionStageId, identity.basis.timelineStageId,
          'audio', clip.mediaId, signal,
          { outputVersionId: input.outputVersionId, sourceFingerprint: '' },
        );
        clipPaths.set(clip.mediaId, media.absolutePath);
      }
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const temporary = `${target}.${randomUUID()}.part.flac`;
      try {
        await runFfmpeg(buildPreviewVoiceTrackArgs({
          bodyDurationUs: identity.plan.bodyDurationUs,
          clips: identity.clips,
          clipPaths,
          outputPath: temporary,
        }), { signal, timeoutMs: 120_000 });
        signal.throwIfAborted();
        await fs.promises.rename(temporary, target);
      } finally {
        await fs.promises.unlink(temporary).catch(() => undefined);
      }
    })().finally(() => {
      processLifecycle.requestControllers.delete(controller);
      jobs.delete(target);
    });
    jobs.set(target, job);
  }
  try {
    await waitWithSignal(job, input.signal);
  } catch (error) {
    if (input.signal.aborted) input.signal.throwIfAborted();
    throw new BatchDomainError('conflict',
      `连续预览人声轨生成失败：${error instanceof Error ? error.message : String(error)}`);
  }
  input.signal.throwIfAborted();
  const result = existingTrack(target, identity.contentHash);
  if (!result) throw new BatchDomainError('conflict', '连续预览人声轨没有生成');
  return { ...result, cacheHit: false, generationMs: Math.max(0, now() - startedAt) };
}
