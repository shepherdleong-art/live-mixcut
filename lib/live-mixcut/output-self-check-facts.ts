import type Database from 'better-sqlite3';
import { readBgmLoudnessForTrack } from '../media-core/bgm-loudness.ts';
import type {
  OutputSelfCheckAction, OutputSelfCheckClip, OutputSelfCheckCue, OutputSelfCheckInput, OutputSelfCheckSound,
  OutputSelfCheckSourceSpeech,
} from './output-self-check.ts';

interface StageFacts {
  speechByAssetId: Map<string, OutputSelfCheckSourceSpeech>;
  actionByAssetId: Map<string, OutputSelfCheckAction>;
}

export interface OutputSelfCheckFactsCache {
  db: Database.Database;
  stages: Map<string, StageFacts>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

export function createOutputSelfCheckFactsCache(db: Database.Database): OutputSelfCheckFactsCache {
  return { db, stages: new Map() };
}

/** 同一选片修订的动作和识别事实只解析一次；纯读取，不写数据库。 */
function readStageFacts(cache: OutputSelfCheckFactsCache, selectionStageId: string): StageFacts {
  const cached = cache.stages.get(selectionStageId);
  if (cached) return cached;
  const voiceRow = cache.db.prepare(`SELECT inputJson FROM live_mixcut_formula_voice_stages
    WHERE selectionStageId=? ORDER BY revision DESC LIMIT 1`).get(selectionStageId) as { inputJson: string } | undefined;
  const plannedByAsset = new Map<string, string | null>();
  try {
    const materials = voiceRow ? record(JSON.parse(voiceRow.inputJson))?.materials : null;
    for (const material of Array.isArray(materials) ? materials : []) {
      const item = record(material);
      const plannedLine = typeof item?.voLine === 'string' ? item.voLine : null;
      for (const file of Array.isArray(item?.files) ? item.files : []) {
        const assetId = text(record(file)?.assetId);
        if (assetId) plannedByAsset.set(assetId, plannedLine);
      }
    }
  } catch {
    // 旧阶段输入坏掉时仍按没有台词保护读取；不能因此让审片页打不开。
  }
  const rows = cache.db.prepare(`SELECT s.assetId,x.resultJson FROM live_mixcut_formula_speech_stages s
    JOIN live_mixcut_formula_speech_results x ON x.stageId=s.id
    WHERE s.selectionStageId=? AND NOT EXISTS (
      SELECT 1 FROM live_mixcut_formula_speech_stages newer
      WHERE newer.selectionStageId=s.selectionStageId AND newer.assetId=s.assetId AND newer.revision>s.revision
    ) ORDER BY s.assetId`).all(selectionStageId) as Array<{ assetId: string; resultJson: string }>;
  const speechByAssetId = new Map<string, OutputSelfCheckSourceSpeech>();
  for (const row of rows) {
    try {
      const result = record(JSON.parse(row.resultJson));
      if (result?.status !== 'transcribed' || typeof result.text !== 'string' || !Array.isArray(result.words)) continue;
      const words = result.words.flatMap(value => {
        const word = record(value);
        const startUs = finite(word?.startUs), endUs = finite(word?.endUs);
        return typeof word?.text === 'string' && startUs !== null && endUs !== null && endUs > startUs
          ? [{ text: word.text, startUs, endUs }] : [];
      });
      if (!words.length) continue;
      speechByAssetId.set(row.assetId, { text: result.text, words, plannedLine: plannedByAsset.get(row.assetId) ?? null });
    } catch {
      // 单条旧识别结果损坏不能挡住其他成片；这条按无自检事实处理。
    }
  }
  const actionByAssetId = new Map<string, OutputSelfCheckAction>();
  try {
    const requestRow = cache.db.prepare(`SELECT g.inputJson FROM live_mixcut_formula_stages s
      JOIN live_mixcut_formula_generation_requests g ON g.id=s.requestId
      WHERE s.id=? AND s.kind='select'`).get(selectionStageId) as { inputJson: string } | undefined;
    const request = requestRow ? record(JSON.parse(requestRow.inputJson)) : null;
    for (const raw of Array.isArray(request?.materialNotes) ? request.materialNotes : []) {
      const note = record(raw);
      const assetId = text(record(note?.source)?.assetId);
      const action = record(record(note?.analysis)?.action);
      if (!assetId || !action) continue;
      const startUs = finite(action.startUs), doneUs = finite(action.doneUs), endUs = finite(action.endUs);
      const stepUs = finite(action.stepUs);
      if (startUs === null || endUs === null || stepUs === null || stepUs <= 0) continue;
      actionByAssetId.set(assetId, {
        startUs,
        doneUs,
        endUs,
        seen: action.seen !== false,
        stepUs,
      });
    }
  } catch {
    // 冻结请求损坏时只跳过动作检查，不让整个审片页失效。
  }
  const facts = { speechByAssetId, actionByAssetId };
  cache.stages.set(selectionStageId, facts);
  return facts;
}

/** 把当前 arrangement 和冻结原声事实整理成纯计算模块的输入。 */
export function buildOutputSelfCheckInput(
  cache: OutputSelfCheckFactsCache,
  arrangement: unknown,
): OutputSelfCheckInput | null {
  const output = record(arrangement);
  const formula = record(output?.formula);
  const selectionStageId = text(formula?.selectionStageId);
  const audioPlan = record(output?.audioPlan);
  if (!selectionStageId || !Array.isArray(audioPlan?.clips)) return null;
  const stage = readStageFacts(cache, selectionStageId);
  const speechByMediaId = new Map<string, OutputSelfCheckSourceSpeech>();
  for (const value of Array.isArray(formula?.audioSources) ? formula.audioSources : []) {
    const source = record(value);
    const mediaId = text(source?.mediaId), assetId = text(source?.assetId);
    if (!mediaId || (source?.kind !== 'source' && source?.kind !== 'narration')) continue;
    const basisWords = (Array.isArray(source?.words) ? source.words : []).flatMap(value => {
      const word = record(value);
      const startUs = finite(word?.sourceInUs), endUs = finite(word?.sourceOutUs);
      return typeof word?.text === 'string' && startUs !== null && endUs !== null && endUs > startUs
        ? [{ text: word.text, startUs, endUs }] : [];
    });
    const fallback = basisWords.length
      ? { text: basisWords.map(word => word.text).join(''), words: basisWords, plannedLine: null }
      : null;
    const speech = source?.kind === 'source' && assetId
      ? stage.speechByAssetId.get(assetId) ?? fallback
      : fallback;
    if (speech) speechByMediaId.set(mediaId, speech);
  }
  const clips = (Array.isArray(output?.clips) ? output.clips : []).flatMap((value, index): OutputSelfCheckClip[] => {
    const clip = record(value);
    const clipId = text(clip?.clipId), assetId = text(clip?.assetId), contentFingerprint = text(clip?.contentFingerprint);
    const sourceStartUs = finite(clip?.sourceStartUs), sourceEndUs = finite(clip?.sourceEndUs);
    const timelineStartUs = finite(clip?.timelineStartUs), timelineEndUs = finite(clip?.timelineEndUs);
    return clipId && assetId && contentFingerprint && sourceStartUs !== null && sourceEndUs !== null
      && timelineStartUs !== null && timelineEndUs !== null
      ? [{ clipId, assetId, contentFingerprint, sourceStartUs, sourceEndUs, timelineStartUs, timelineEndUs, clipNumber: index + 1,
        ...(stage.actionByAssetId.has(assetId) ? { action: stage.actionByAssetId.get(assetId)! } : {}) }] : [];
  });
  const sounds = audioPlan.clips.flatMap((value): OutputSelfCheckSound[] => {
    const sound = record(value);
    const id = text(sound?.id), mediaId = text(sound?.mediaId);
    const sourceInUs = finite(sound?.sourceInUs), sourceOutUs = finite(sound?.sourceOutUs);
    const timelineStartUs = finite(sound?.timelineStartUs), timelineEndUs = finite(sound?.timelineEndUs);
    const autoGainDb = finite(sound?.autoGainDb);
    const measuredLufs = finite(sound?.measuredLufs);
    const status = sound?.status === 'measured' || sound?.status === 'too_short' || sound?.status === 'unmeasured'
      ? sound.status : 'unmeasured';
    if (!id || !mediaId || (sound?.kind !== 'source' && sound?.kind !== 'narration') || sourceInUs === null || sourceOutUs === null
      || timelineStartUs === null || timelineEndUs === null) return [];
    return [{ id, mediaId, kind: sound.kind, sourceInUs, sourceOutUs, timelineStartUs, timelineEndUs,
      autoGainDb: autoGainDb ?? 0, measuredLufs, autoGainLimited: sound?.autoGainLimited === true, status,
      ...(text(sound?.linkedVideoClipId) ? { linkedVideoClipId: text(sound?.linkedVideoClipId)! } : {}) }];
  });
  const subtitle = record(output?.subtitle);
  const subtitleCues = (Array.isArray(subtitle?.cues) ? subtitle.cues : []).flatMap((value, index): OutputSelfCheckCue[] => {
    const cue = record(value);
    const id = text(cue?.id), sourceSegmentId = text(cue?.sourceSegmentId);
    const startUs = finite(cue?.startUs), endUs = finite(cue?.endUs);
    return id && sourceSegmentId && typeof cue?.text === 'string' && startUs !== null && endUs !== null
      ? [{ id, sourceSegmentId, text: cue.text, startUs, endUs, cueNumber: index + 1 }] : [];
  });
  const music = record(output?.music);
  const musicTrackId = text(music?.trackId);
  const storedMusic = musicTrackId ? readBgmLoudnessForTrack(cache.db, musicTrackId) : null;
  const musicStatus = music?.loudnessStatus === 'measured' || music?.loudnessStatus === 'too_short'
    || music?.loudnessStatus === 'unmeasured' ? music.loudnessStatus : storedMusic?.status ?? 'unmeasured';
  return { bodyDurationUs: finite(audioPlan.bodyDurationUs) ?? 0, clips, sounds, subtitleCues,
    sourceSpeech: Object.fromEntries(speechByMediaId),
    ...(musicTrackId ? { music: { trackId: musicTrackId, loudnessStatus: musicStatus,
      autoGainLimited: music?.autoGainLimited === true || storedMusic?.autoGainLimited === true } } : {}) };
}
