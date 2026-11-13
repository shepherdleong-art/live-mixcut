import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { assertFormulaBatch, bumpFormulaCollectionRevision, getFormulaCollection } from './collection-store.ts';
import { isVoiceOver } from '../scheduling/text.ts';

export type FormulaMaterialVoiceType = 'yes' | 'no' | 'unknown';
export type FormulaMaterialVoiceTypeSource =
  | 'manual' | 'planned_line' | 'legacy_code' | 'vision' | 'audio' | 'vision_audio';
export type FormulaMaterialSpeechReferenceSource = 'planned_line' | 'source_speech';

export interface FormulaMaterialVoiceObservation {
  id: string;
  assetId: string;
  revision: number;
  status: FormulaMaterialVoiceType;
  source: Exclude<FormulaMaterialVoiceTypeSource, 'manual'>;
  reason: string;
  hasAudio: boolean | null;
  analysisId: string | null;
  contentFingerprint: string;
  createdAt: string;
}

export interface FormulaMaterialSpeechReference {
  id: string;
  assetId: string;
  revision: number;
  contentFingerprint: string;
  /** 有计划台词时引用计划台词；没有时引用已清洗的实际原声。 */
  source: FormulaMaterialSpeechReferenceSource;
  text: string;
  plannedLine: string | null;
  actualText: string;
  inUs: number;
  outUs: number;
  mediaDurationUs: number;
  voiceStatus: FormulaMaterialVoiceType;
  speechCacheId: string | null;
  serviceIdentityJson: string | null;
  algorithmVersion: 'formula-material-speech-reference/1';
  createdAt: string;
}

interface VoiceRow {
  id: string; assetId: string; revision: number; status: FormulaMaterialVoiceType;
  source: FormulaMaterialVoiceObservation['source']; reason: string; hasAudio: number | null;
  analysisId: string | null; contentFingerprint: string; createdAt: string;
}

interface ReferenceRow {
  id: string; assetId: string; revision: number; available: number;
  source: FormulaMaterialSpeechReferenceSource | null; referenceText: string | null;
  plannedLine: string | null; actualText: string | null; inUs: number | null; outUs: number | null;
  mediaDurationUs: number | null; voiceStatus: FormulaMaterialVoiceType | null;
  speechCacheId: string | null; serviceIdentityJson: string | null;
  contentFingerprint: string; algorithmVersion: string; createdAt: string;
}

function firstField(fields: Record<string, string> | null | undefined, names: readonly string[]): string | null {
  if (!fields) return null;
  for (const name of names) {
    const value = fields[name]?.trim();
    if (value) return value;
  }
  return null;
}

/** 计划台词优先取素材表，其次取旧文件名；它永远不是实际原声。 */
export function formulaMaterialPlannedLine(filenameLine: string | null | undefined,
  fields?: Record<string, string> | null): string | null {
  return (firstField(fields, ['口播台词', '台词', '脚本台词', '旁白']) ?? filenameLine ?? '').trim().slice(0, 300) || null;
}

const NEGATIVE_TYPE = /^(否|不是|无|没有|非|非口播|无口播|画面|镜头|空镜|非对镜口播)/i;
const POSITIVE_TYPE = /(口播|对镜|讲话|说话)/i;

function tableVoiceType(fields: Record<string, string> | null | undefined): FormulaMaterialVoiceType | null {
  const value = firstField(fields, ['镜头类型', '口播类型', '是否口播', '口播', '类型']);
  if (!value) return null;
  if (NEGATIVE_TYPE.test(value)) return 'no';
  if (POSITIVE_TYPE.test(value)) return 'yes';
  return null;
}

export interface LegacyFormulaMaterialVoice {
  status: FormulaMaterialVoiceType;
  source: 'planned_line' | 'legacy_code';
  reason: string;
}

/**
 * 只有旧 VO 编号、计划台词或素材表明确类型才算历史可信类型。
 * M 编号是软件分配编号，不表达口播类型；无编号原始素材同样保持待分析。
 */
export function legacyFormulaMaterialVoice(input: {
  /** 原文件名直接读到的编号；人工映射后的逻辑编号不能改变素材事实。 */
  detectedCode: string | null;
  plannedLine: string | null;
  fields?: Record<string, string> | null;
}): LegacyFormulaMaterialVoice {
  const tableType = tableVoiceType(input.fields);
  if (isVoiceOver(input.detectedCode ?? '') || input.plannedLine) {
    return {
      status: 'yes',
      source: 'planned_line',
      reason: input.plannedLine ? '文件或素材表有预写口播台词' : '旧 VO 编号表示口播镜头',
    };
  }
  if (tableType === 'yes') return { status: 'yes', source: 'planned_line', reason: '素材表明确标为口播' };
  if (tableType === 'no') return { status: 'no', source: 'legacy_code', reason: '素材表明确标为非口播' };
  // 没有原文件名编号、或编号是软件分配的 M 序，都不携带镜头类型。
  if (!input.detectedCode || /^M\d+$/i.test(input.detectedCode)) {
    return { status: 'unknown', source: 'legacy_code', reason: '没有可信的口播类型资料' };
  }
  return { status: 'no', source: 'legacy_code', reason: '旧编号未标 VO，按兼容资料视为画面镜头' };
}

export function resolveFormulaMaterialVoiceType(input: {
  manual: boolean | null | undefined;
  legacy: LegacyFormulaMaterialVoice;
  observed: FormulaMaterialVoiceObservation | null | undefined;
}): { status: FormulaMaterialVoiceType; source: FormulaMaterialVoiceTypeSource; reason: string } {
  if (input.manual === true) return { status: 'yes', source: 'manual', reason: '人工标记为口播镜头' };
  if (input.manual === false) return { status: 'no', source: 'manual', reason: '人工标记为画面镜头' };
  if (input.legacy.status === 'yes') {
    return { status: 'yes', source: input.legacy.source, reason: input.legacy.reason };
  }
  if (input.observed) {
    // 兼容资料已明确非口播时，画面看不清不能把它改成「待判断」并触发额外转写。
    if (input.legacy.status === 'no' && input.observed.status === 'unknown') return input.legacy;
    return { status: input.observed.status, source: input.observed.source, reason: input.observed.reason };
  }
  return input.legacy;
}

function readLatestVoices(db: Database.Database, collectionId: string,
  assetIds: readonly string[]): Map<string, FormulaMaterialVoiceObservation> {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT v.* FROM live_mixcut_formula_material_voice_versions v
    WHERE v.collectionId=? AND v.assetId IN (${ids.map(() => '?').join(',')})
      AND NOT EXISTS (
        SELECT 1 FROM live_mixcut_formula_material_voice_versions newer
        WHERE newer.collectionId=v.collectionId AND newer.assetId=v.assetId AND newer.revision>v.revision
      )`).all(collectionId, ...ids) as VoiceRow[];
  return new Map(rows.map(row => [row.assetId, {
    id: row.id, assetId: row.assetId, revision: row.revision, status: row.status, source: row.source,
    reason: row.reason, hasAudio: row.hasAudio === null ? null : row.hasAudio === 1,
    analysisId: row.analysisId, contentFingerprint: row.contentFingerprint, createdAt: row.createdAt,
  }]));
}

export function readFormulaMaterialVoiceObservations(db: Database.Database, collectionId: string,
  assetIds: readonly string[]): Map<string, FormulaMaterialVoiceObservation> {
  return readLatestVoices(db, collectionId, assetIds);
}

function toReference(row: ReferenceRow): FormulaMaterialSpeechReference {
  return {
    id: row.id, assetId: row.assetId, revision: row.revision, contentFingerprint: row.contentFingerprint,
    source: row.source!, text: row.referenceText!, plannedLine: row.plannedLine,
    actualText: row.actualText!, inUs: row.inUs!, outUs: row.outUs!, mediaDurationUs: row.mediaDurationUs!,
    voiceStatus: row.voiceStatus!, speechCacheId: row.speechCacheId,
    serviceIdentityJson: row.serviceIdentityJson,
    algorithmVersion: 'formula-material-speech-reference/1', createdAt: row.createdAt,
  };
}

/** 只返回当前仍可用的一版引用；撤回版本只留在库中供追溯。 */
export function readFormulaMaterialSpeechReferencesForCollection(db: Database.Database, collectionId: string,
  assetIds: readonly string[]): Map<string, FormulaMaterialSpeechReference> {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT r.* FROM live_mixcut_formula_material_speech_references r
    WHERE r.collectionId=? AND r.assetId IN (${ids.map(() => '?').join(',')})
      AND NOT EXISTS (
        SELECT 1 FROM live_mixcut_formula_material_speech_references newer
        WHERE newer.collectionId=r.collectionId AND newer.assetId=r.assetId AND newer.revision>r.revision
      )`).all(collectionId, ...ids) as ReferenceRow[];
  return new Map(rows.filter(row => row.available === 1).map(row => [row.assetId, toReference(row)]));
}

/** 公开读取入口：同一素材只返回当前版本。 */
export function readFormulaMaterialSpeechReferences(db: Database.Database, projectId: string, batchId: string):
Map<string, FormulaMaterialSpeechReference> {
  assertFormulaBatch(db, projectId, batchId);
  const collection = getFormulaCollection(db, projectId, batchId);
  if (!collection) return new Map();
  const rows = db.prepare('SELECT DISTINCT assetId FROM live_mixcut_formula_asset_bindings WHERE collectionId=?')
    .all(collection.id) as Array<{ assetId: string }>;
  return readFormulaMaterialSpeechReferencesForCollection(db, collection.id, rows.map(row => row.assetId));
}

export interface FormulaMaterialSpeechEvidenceInput {
  collectionId: string;
  assetId: string;
  contentFingerprint: string;
  voice: {
    status: FormulaMaterialVoiceType;
    source: Exclude<FormulaMaterialVoiceTypeSource, 'manual'>;
    reason: string;
    hasAudio: boolean | null;
    analysisId: string | null;
  };
  reference: {
    source: FormulaMaterialSpeechReferenceSource;
    text: string;
    plannedLine: string | null;
    actualText: string;
    inUs: number;
    outUs: number;
    mediaDurationUs: number;
    voiceStatus: FormulaMaterialVoiceType;
    speechCacheId: string | null;
    serviceIdentityJson: string | null;
  } | null;
  now?: Date;
  assertActive?: () => void;
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * 在同一事务里追加独立类型观察和原声引用。内容没有变化就不写新版本；
 * 曾经有引用、现在没有可用原声时追加一条撤回版本，旧页不能继续读到旧引用。
 */
export function saveFormulaMaterialSpeechEvidence(db: Database.Database, input: FormulaMaterialSpeechEvidenceInput): void {
  const now = (input.now ?? new Date()).toISOString();
  db.transaction(() => {
    input.assertActive?.();
    let changed = false;
    const voiceFingerprint = fingerprint({
      status: input.voice.status, source: input.voice.source, reason: input.voice.reason,
      hasAudio: input.voice.hasAudio, analysisId: input.voice.analysisId,
      contentFingerprint: input.contentFingerprint,
    });
    const latestVoice = db.prepare(`SELECT * FROM live_mixcut_formula_material_voice_versions
      WHERE collectionId=? AND assetId=? ORDER BY revision DESC LIMIT 1`)
      .get(input.collectionId, input.assetId) as (VoiceRow & { inputFingerprint: string }) | undefined;
    if (latestVoice?.inputFingerprint !== voiceFingerprint) {
      db.prepare(`INSERT INTO live_mixcut_formula_material_voice_versions
        (id,collectionId,assetId,revision,status,source,reason,hasAudio,analysisId,contentFingerprint,inputFingerprint,createdAt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), input.collectionId, input.assetId,
        (latestVoice?.revision ?? 0) + 1, input.voice.status, input.voice.source, input.voice.reason.slice(0, 500),
        input.voice.hasAudio === null ? null : input.voice.hasAudio ? 1 : 0, input.voice.analysisId,
        input.contentFingerprint, voiceFingerprint, now);
      changed = true;
    }

    const referenceFingerprint = fingerprint({
      available: Boolean(input.reference),
      ...(input.reference ?? {}),
      contentFingerprint: input.contentFingerprint,
      algorithmVersion: 'formula-material-speech-reference/1',
    });
    const latestReference = db.prepare(`SELECT * FROM live_mixcut_formula_material_speech_references
      WHERE collectionId=? AND assetId=? ORDER BY revision DESC LIMIT 1`)
      .get(input.collectionId, input.assetId) as (ReferenceRow & { inputFingerprint: string }) | undefined;
    if (latestReference?.inputFingerprint === referenceFingerprint) {
      if (changed) bumpFormulaCollectionRevision(db, input.collectionId, new Date(now));
      return;
    }
    const reference = input.reference;
    // 从未有过可用原声时，不把「没有引用」当成一条引用记录。
    if (!reference && !latestReference) {
      if (changed) bumpFormulaCollectionRevision(db, input.collectionId, new Date(now));
      return;
    }
    db.prepare(`INSERT INTO live_mixcut_formula_material_speech_references
      (id,collectionId,assetId,revision,available,source,referenceText,plannedLine,actualText,inUs,outUs,
       mediaDurationUs,voiceStatus,speechCacheId,serviceIdentityJson,contentFingerprint,algorithmVersion,inputFingerprint,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), input.collectionId, input.assetId,
      (latestReference?.revision ?? 0) + 1, reference ? 1 : 0, reference?.source ?? null,
      reference?.text ?? null, reference?.plannedLine ?? null, reference?.actualText ?? null,
      reference?.inUs ?? null, reference?.outUs ?? null, reference?.mediaDurationUs ?? null,
      reference?.voiceStatus ?? null, reference?.speechCacheId ?? null, reference?.serviceIdentityJson ?? null,
      input.contentFingerprint, 'formula-material-speech-reference/1', referenceFingerprint, now);
    bumpFormulaCollectionRevision(db, input.collectionId, new Date(now));
  }).immediate();
}
