/**
 * 口播镜头原声结果的缓存与区间计算。
 *
 * 「分析素材」识别一次后按项目与内容指纹存下来；生成时直接复用，不再调识别服务。
 * 文件名台词变了只重新清洗缓存的原始转写；识别服务配置变了则键不同，自然重跑。
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { SpeechTranscription, SpeechTranscriptionAdapter } from '../../media-core/adapters/alignment.ts';
import type { VideoBoundarySpeechContext } from '../../media-core/adapters/video-analysis.ts';
import type { SchedulingWord } from '../scheduling/types.ts';
import { cleanSourceSpeech, cleanedSourceSpeechRange, isSourceSpeechCountdown, type CleanedSourceSpeech } from '../source-speech-clean.ts';
import { readFormulaInputs } from './import-store.ts';
import { captureFormulaSpeechService } from './speech-provider.ts';
import { readFormulaManualSpeech } from './manual-speech.ts';
import type { FormulaSourceSpeech } from './source-speech.ts';
import { readFormulaEffectiveMaterialVoices } from './material-effective-voice.ts';
import { getFormulaCollection } from './collection-store.ts';
import { readFormulaMaterialSpeechReferencesForCollection } from './material-speech-reference.ts';
import { formulaLunaAsrReferenceMatches } from './luna-asr-evidence.ts';

export type FormulaSpeechCacheStatus = 'transcribed' | 'no_speech' | 'no_audio_stream';
export interface FormulaSourceSpeechCache {
  id: string; projectId: string; contentFingerprint: string; serviceIdentityJson: string;
  mediaDurationUs: number; status: FormulaSpeechCacheStatus;
  text: string; words: SchedulingWord[];
  noSpeech: SpeechTranscription['noSpeech'] | null;
  transcriptionIdentity: SpeechTranscriptionAdapter['identity'] | null;
  createdAt: string;
}
interface CacheRow {
  id: string; projectId: string; contentFingerprint: string; serviceIdentityJson: string;
  mediaDurationUs: number; status: FormulaSpeechCacheStatus; transcriptJson: string; createdAt: string;
}
interface StoredTranscript {
  text?: string; words?: SchedulingWord[];
  noSpeech?: SpeechTranscription['noSpeech'] | null;
  transcriptionIdentity?: SpeechTranscriptionAdapter['identity'] | null;
}

function toCache(row: CacheRow): FormulaSourceSpeechCache {
  const stored = JSON.parse(row.transcriptJson) as StoredTranscript;
  return { id: row.id, projectId: row.projectId, contentFingerprint: row.contentFingerprint,
    serviceIdentityJson: row.serviceIdentityJson, mediaDurationUs: row.mediaDurationUs, status: row.status,
    text: stored.text ?? '', words: Array.isArray(stored.words) ? stored.words : [],
    noSpeech: stored.noSpeech ?? null, transcriptionIdentity: stored.transcriptionIdentity ?? null, createdAt: row.createdAt };
}

export function listFormulaSourceSpeechCaches(db: Database.Database, projectId: string,
  serviceIdentityJson: string): Map<string, FormulaSourceSpeechCache> {
  const rows = db.prepare(`SELECT * FROM live_mixcut_formula_source_speech_cache
    WHERE projectId=? AND serviceIdentityJson=? ORDER BY createdAt, rowid`).all(projectId, serviceIdentityJson) as CacheRow[];
  const result = new Map<string, FormulaSourceSpeechCache>();
  for (const row of rows) if (!result.has(row.contentFingerprint)) result.set(row.contentFingerprint, toCache(row));
  return result;
}

export function readFormulaSourceSpeechCache(db: Database.Database, projectId: string, contentFingerprint: string,
  serviceIdentityJson: string): FormulaSourceSpeechCache | null {
  const row = db.prepare(`SELECT * FROM live_mixcut_formula_source_speech_cache
    WHERE projectId=? AND contentFingerprint=? AND serviceIdentityJson=?`)
    .get(projectId, contentFingerprint, serviceIdentityJson) as CacheRow | undefined;
  return row ? toCache(row) : null;
}

/** Follow a frozen speech reference to its exact ASR row, even if today's service differs. */
export function readFormulaSourceSpeechCacheById(db: Database.Database, projectId: string,
  id: string): FormulaSourceSpeechCache | null {
  const row = db.prepare('SELECT * FROM live_mixcut_formula_source_speech_cache WHERE projectId=? AND id=?')
    .get(projectId, id) as CacheRow | undefined;
  return row ? toCache(row) : null;
}

/** Resolve the exact ASR row named by a frozen boundary reference, never by content alone. */
export function readFormulaSourceSpeechCacheByReference(db: Database.Database, projectId: string,
  contentFingerprint: string, reference: import('../../media-core/effective-boundary-policy.ts')
    .VideoAutomaticBoundaryReference | null | undefined): FormulaSourceSpeechCache | null {
  if (!reference || reference.kind !== 'asr') return null;
  const rows = db.prepare(`SELECT * FROM live_mixcut_formula_source_speech_cache
    WHERE projectId=? AND contentFingerprint=? ORDER BY createdAt, rowid`)
    .all(projectId, contentFingerprint) as CacheRow[];
  const entry = rows.map(toCache).find(candidate => formulaLunaAsrReferenceMatches(candidate, reference));
  return entry ?? null;
}

/** 拍摄口令是原片事实：配置关闭/更换后仍可复用最近成功识别，当前服务结果优先。 */
export function listFormulaBoundarySpeechCaches(db: Database.Database, projectId: string,
  preferredIdentityJson?: string): Map<string, FormulaSourceSpeechCache> {
  const rows = db.prepare(`SELECT * FROM live_mixcut_formula_source_speech_cache
    WHERE projectId=? ORDER BY createdAt, rowid`).all(projectId) as CacheRow[];
  const result = new Map(rows.map(row => [row.contentFingerprint, toCache(row)]));
  if (preferredIdentityJson) {
    for (const row of rows) if (row.serviceIdentityJson === preferredIdentityJson) result.set(row.contentFingerprint, toCache(row));
  }
  return result;
}

/** 只缓存成功、无人声、无音轨三种结果；调用失败下次还会重试。 */
export function saveFormulaSourceSpeechCache(db: Database.Database, projectId: string, input: {
  contentFingerprint: string; serviceIdentityJson: string; result: FormulaSourceSpeech;
}): FormulaSourceSpeechCache | null {
  const result = input.result;
  if (result.status === 'needs_attention') return null;
  const transcript: StoredTranscript = result.status === 'transcribed'
    ? { text: result.text, words: result.words, transcriptionIdentity: result.transcriptionIdentity }
    : result.status === 'no_speech'
      ? { text: '', words: [], noSpeech: result.detection?.transcriptionIdentity ? result.detection : null,
        transcriptionIdentity: result.detection?.transcriptionIdentity ?? null }
      : { text: '', words: [] };
  db.prepare(`INSERT INTO live_mixcut_formula_source_speech_cache
    (id,projectId,contentFingerprint,serviceIdentityJson,mediaDurationUs,status,transcriptJson,createdAt)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(projectId, contentFingerprint, serviceIdentityJson) DO NOTHING`)
    .run(randomUUID(), projectId, input.contentFingerprint, input.serviceIdentityJson, result.mediaDurationUs,
      result.status, JSON.stringify({ ...transcript, analysisEvidence: result.analysisEvidence }), new Date().toISOString());
  return readFormulaSourceSpeechCache(db, projectId, input.contentFingerprint, input.serviceIdentityJson);
}

export interface FormulaSpeechRange {
  text: string; inUs: number; outUs: number; cleaned: CleanedSourceSpeech;
}

/**
 * 有效区间 = 实际说话起止各加 0.2 秒，夹在倒数和结尾口令之外，不超出素材时长。
 * 台词只用于清洗时避免误剪，不改文本。
 */
export function formulaSpeechCacheRange(entry: FormulaSourceSpeechCache, plannedLine: string | null): FormulaSpeechRange | null {
  if (entry.status !== 'transcribed' || !entry.words.length) return null;
  const cleaned = cleanSourceSpeech({ text: entry.text, words: entry.words, plannedLine });
  const range = cleanedSourceSpeechRange(cleaned, { startUs: 0, endUs: entry.mediaDurationUs });
  return range ? { text: cleaned.text, inUs: range.inUs, outUs: range.outUs, cleaned } : null;
}

/** 生成时把缓存还原成声音阶段的识别结果；不存在的结论返回 null。 */
export function formulaSourceSpeechFromCache(entry: FormulaSourceSpeechCache, assetId: string,
  sourceId: string, plannedLine: string | null): FormulaSourceSpeech {
  const identity = { algorithmVersion: 'formula-source-speech/1' as const, executionReady: false as const,
    assetId, contentFingerprint: entry.contentFingerprint };
  if (entry.status === 'no_audio_stream') {
    return { ...identity, status: 'no_audio_stream', sourceId, mediaDurationUs: entry.mediaDurationUs };
  }
  if (entry.status === 'no_speech') {
    return { ...identity, status: 'no_speech', sourceId, mediaDurationUs: entry.mediaDurationUs,
      ...(entry.noSpeech && entry.transcriptionIdentity
        ? { detection: { ...entry.noSpeech, transcriptionIdentity: entry.transcriptionIdentity } } : {}) };
  }
  const cleaned = cleanSourceSpeech({ text: entry.text, words: entry.words, plannedLine });
  return { ...identity, status: 'transcribed', sourceId, mediaDurationUs: entry.mediaDurationUs,
    reviewStatus: 'pending', text: entry.text, words: entry.words, audioStreamIndex: 0,
    transcriptionIdentity: entry.transcriptionIdentity, cleaned };
}

/**
 * 复核上下文只取首尾候选窗口里的词级时间和清洗事实；中间台词不发送。
 * 没有成功转写、没有词或窗口内没有词时返回 null，界面据此明确未使用声音证据。
 */
export function formulaBoundarySpeechContext(entry: FormulaSourceSpeechCache | null | undefined,
  plannedLine: string | null, windows: { head: { startUs: number; endUs: number }; tail: { startUs: number; endUs: number } },
): VideoBoundarySpeechContext | null {
  if (!entry || entry.status !== 'transcribed' || !entry.words.length) return null;
  const cleaned = cleanSourceSpeech({ text: entry.text, words: entry.words, plannedLine });
  const inWindow = (word: SchedulingWord, window: { startUs: number; endUs: number }): boolean =>
    word.endUs > window.startUs && word.startUs < window.endUs;
  const cues: VideoBoundarySpeechContext['cues'] = [];
  for (const word of entry.words) {
    const text = word.text.trim();
    if (!text) continue;
    if (inWindow(word, windows.head)) cues.push({ text, startUs: word.startUs, endUs: word.endUs, window: 'head' });
    else if (inWindow(word, windows.tail)) cues.push({ text, startUs: word.startUs, endUs: word.endUs, window: 'tail' });
  }
  if (!cues.length) return null;
  cues.sort((left, right) => left.startUs - right.startUs);
  return {
    cues: cues.slice(0, 24),
    cleaned: {
      headCutEndUs: cleaned.headCutEndUs ?? null, tailCutStartUs: cleaned.tailCutStartUs ?? null,
      removedHead: [...cleaned.removedHead], removedTail: [...cleaned.removedTail],
    },
  };
}

export interface FormulaVoiceSpeechGap {
  /** 还缺口播原声区间的编号；按编号顺序。 */
  missingCodes: string[];
  missingByCode: Record<string, number>;
  missingBindingIds: string[];
  missingSources: number;
  reasonsByBindingId: Record<string, string>;
  reasonsByCode: Record<string, string[]>;
}

/**
 * 生成前检查：选中脚本用到的口播素材，是否都有可用的实际原声区间。
 * 无人声、无音轨、未配置识别服务都算没有区间。
 */
export function formulaVoiceoverSpeechGap(db: Database.Database, projectId: string, batchId: string,
  onlyCodes?: readonly string[]): FormulaVoiceSpeechGap {
  const referenced = new Set<string>(onlyCodes ?? []);
  if (!onlyCodes) {
    for (const row of readFormulaInputs(db, projectId, batchId).scripts?.rows ?? []) {
      if ('codes' in row) for (const code of row.codes) referenced.add(code);
    }
  }
  const service = captureFormulaSpeechService();
  const caches = service.configured
    ? listFormulaSourceSpeechCaches(db, projectId, JSON.stringify(service.identity)) : new Map<string, FormulaSourceSpeechCache>();
  // 人工核对过的台词和时间也算有效区间；人工确认无人声不算。
  const manualRanges = new Set(readFormulaManualSpeech(db, projectId, batchId).items
    .filter(item => item.saved?.mode === 'speech' && item.saved.segments.length > 0)
    .map(item => item.contentFingerprint));
  const missingByCode: Record<string, number> = {};
  const missingBindingIds: string[] = [];
  const reasonsByBindingId: Record<string, string> = {};
  const reasonsByCode: Record<string, string[]> = {};
  let previousCaches: Map<string, FormulaSourceSpeechCache> | undefined;
  const voices = readFormulaEffectiveMaterialVoices(db, projectId, batchId);
  const collection = getFormulaCollection(db, projectId, batchId);
  const references = collection
    ? readFormulaMaterialSpeechReferencesForCollection(db, collection.id,
      [...new Set([...voices.values()].map(voice => voice.assetId))])
    : new Map();
  for (const voice of voices.values()) {
    const code = voice.logicalCode;
    if (!code || !referenced.has(code) || voice.status !== 'yes') continue;
    if (voice.excludedReason || !voice.available) continue;
    if (manualRanges.has(voice.contentFingerprint)) continue;
    const reference = references.get(voice.assetId);
    const referencedCache = reference?.contentFingerprint === voice.contentFingerprint && reference.speechCacheId
      ? readFormulaSourceSpeechCacheById(db, projectId, reference.speechCacheId) : null;
    const entry = referencedCache ?? caches.get(voice.contentFingerprint);
    const hasRange = entry && entry.status === 'transcribed' && entry.words.length > 0
      && formulaSpeechCacheRange(entry, voice.plannedLine) !== null;
    if (hasRange) continue;
    // 旧识别可解释缺口，是否有可用区间仍以当前识别或已保存的原声引用为准。
    const evidence = entry ?? (previousCaches ??= listFormulaBoundarySpeechCaches(db, projectId)).get(voice.contentFingerprint);
    let reason = '没有可用的口播原声区间';
    if (evidence?.status === 'transcribed' && evidence.words.length
      && cleanSourceSpeech({ text: evidence.text, words: evidence.words, plannedLine: voice.plannedLine }).removedAll) {
      reason = isSourceSpeechCountdown(evidence.text)
        ? '只识别到倒数，没有可用台词'
        : '只识别到倒数或拍摄口令，没有可用台词';
    }
    missingByCode[code] = (missingByCode[code] ?? 0) + 1;
    missingBindingIds.push(voice.bindingId);
    reasonsByBindingId[voice.bindingId] = reason;
    (reasonsByCode[code] ??= []).push(reason);
  }
  return {
    missingCodes: Object.keys(missingByCode).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    missingByCode,
    missingBindingIds,
    missingSources: missingBindingIds.length,
    reasonsByBindingId,
    reasonsByCode,
  };
}
