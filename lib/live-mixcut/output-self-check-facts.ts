import type Database from 'better-sqlite3';
import type {
  OutputSelfCheckClip, OutputSelfCheckCue, OutputSelfCheckInput, OutputSelfCheckSound, OutputSelfCheckSourceSpeech,
} from './output-self-check.ts';

interface StageSpeechFacts {
  speechByAssetId: Map<string, OutputSelfCheckSourceSpeech>;
}

export interface OutputSelfCheckFactsCache {
  db: Database.Database;
  stages: Map<string, StageSpeechFacts>;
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

/** 同一选片修订的识别事实只解析一次；纯读取，不写数据库。 */
function readStageSpeechFacts(cache: OutputSelfCheckFactsCache, selectionStageId: string): StageSpeechFacts {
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
  const facts = { speechByAssetId };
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
  const stage = readStageSpeechFacts(cache, selectionStageId);
  const sourceByMediaId = new Map<string, OutputSelfCheckSourceSpeech>();
  for (const value of Array.isArray(formula?.audioSources) ? formula.audioSources : []) {
    const source = record(value);
    const mediaId = text(source?.mediaId), assetId = text(source?.assetId);
    if (source?.kind !== 'source' || !mediaId || !assetId) continue;
    const speech = stage.speechByAssetId.get(assetId);
    if (speech) sourceByMediaId.set(mediaId, speech);
  }
  const clips = (Array.isArray(output?.clips) ? output.clips : []).flatMap((value): OutputSelfCheckClip[] => {
    const clip = record(value);
    const clipId = text(clip?.clipId), assetId = text(clip?.assetId), contentFingerprint = text(clip?.contentFingerprint);
    const sourceStartUs = finite(clip?.sourceStartUs), sourceEndUs = finite(clip?.sourceEndUs);
    const timelineStartUs = finite(clip?.timelineStartUs), timelineEndUs = finite(clip?.timelineEndUs);
    return clipId && assetId && contentFingerprint && sourceStartUs !== null && sourceEndUs !== null
      && timelineStartUs !== null && timelineEndUs !== null
      ? [{ clipId, assetId, contentFingerprint, sourceStartUs, sourceEndUs, timelineStartUs, timelineEndUs }] : [];
  });
  const sounds = audioPlan.clips.flatMap((value): OutputSelfCheckSound[] => {
    const sound = record(value);
    const id = text(sound?.id), mediaId = text(sound?.mediaId);
    const sourceInUs = finite(sound?.sourceInUs), sourceOutUs = finite(sound?.sourceOutUs);
    const timelineStartUs = finite(sound?.timelineStartUs), timelineEndUs = finite(sound?.timelineEndUs);
    if (!id || !mediaId || (sound?.kind !== 'source' && sound?.kind !== 'narration') || sourceInUs === null || sourceOutUs === null
      || timelineStartUs === null || timelineEndUs === null) return [];
    return [{ id, mediaId, kind: sound.kind, sourceInUs, sourceOutUs, timelineStartUs, timelineEndUs,
      ...(text(sound?.linkedVideoClipId) ? { linkedVideoClipId: text(sound?.linkedVideoClipId)! } : {}) }];
  });
  const subtitle = record(output?.subtitle);
  const subtitleCues = (Array.isArray(subtitle?.cues) ? subtitle.cues : []).flatMap((value): OutputSelfCheckCue[] => {
    const cue = record(value);
    const id = text(cue?.id), sourceSegmentId = text(cue?.sourceSegmentId);
    const startUs = finite(cue?.startUs), endUs = finite(cue?.endUs);
    return id && sourceSegmentId && typeof cue?.text === 'string' && startUs !== null && endUs !== null
      ? [{ id, sourceSegmentId, text: cue.text, startUs, endUs }] : [];
  });
  return { bodyDurationUs: finite(audioPlan.bodyDurationUs) ?? 0, clips, sounds, subtitleCues,
    sourceSpeech: Object.fromEntries(sourceByMediaId) };
}
