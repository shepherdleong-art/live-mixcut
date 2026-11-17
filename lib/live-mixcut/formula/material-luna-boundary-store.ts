import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  LunaCoarseStageFact,
  LunaEndpointStageFact,
  LunaStageCacheIdentity,
} from '../../media-core/luna-boundary/contracts.ts';
import type {
  VideoAutomaticBoundaryFacts,
} from '../../media-core/effective-boundary-policy.ts';
import { assertFormulaBatch, bumpFormulaCollectionRevision, getFormulaCollection } from './collection-store.ts';

export type FormulaLunaStageFact = LunaCoarseStageFact | LunaEndpointStageFact;

interface StageRow {
  factJson: string;
  identityJson: string;
}

function parsedStage(value: string): FormulaLunaStageFact | null {
  try {
    const parsed = JSON.parse(value) as FormulaLunaStageFact;
    return parsed && (parsed.stage === 'coarse' || parsed.stage === 'head_review' || parsed.stage === 'end_review')
      ? parsed : null;
  } catch {
    return null;
  }
}

export function cacheableFormulaLunaStageFact(fact: FormulaLunaStageFact): boolean {
  if (!fact.cacheIdentity) return false;
  if (fact.status === 'complete') return true;
  const range = fact.stage === 'coarse' ? fact.evidence?.rangeUs : null;
  return fact.stage === 'coarse' && fact.status === 'uncertain'
    && fact.evidence?.rangeStatus === 'uncertain'
    && Boolean(range && Number.isSafeInteger(range.startUs) && Number.isSafeInteger(range.endUs)
      && range.startUs >= 0 && range.endUs > range.startUs && range.endUs <= fact.timing.durationUs);
}

/** Compare content-bearing identity fields only; legacy source stat and JPEG hashes are not cache inputs. */
function sameContentIdentity(left: LunaStageCacheIdentity, right: LunaStageCacheIdentity): boolean {
  if (left.method !== right.method || left.stage !== right.stage
    || left.projectTaskScope !== right.projectTaskScope
    || left.contentFingerprint !== right.contentFingerprint
    || JSON.stringify(left.videoStream) !== JSON.stringify(right.videoStream)
    || JSON.stringify(left.provider) !== JSON.stringify(right.provider)
    || JSON.stringify(left.methods) !== JSON.stringify(right.methods)) return false;
  const leftInputs = left.inputs;
  const rightInputs = right.inputs;
  if (leftInputs.speechSha256 !== rightInputs.speechSha256
    || leftInputs.promptInputsSha256 !== rightInputs.promptInputsSha256
    || leftInputs.asrEvidenceSha256 !== rightInputs.asrEvidenceSha256
    || JSON.stringify(leftInputs.intervalsUs) !== JSON.stringify(rightInputs.intervalsUs)
    || JSON.stringify(leftInputs.frameTimesUs) !== JSON.stringify(rightInputs.frameTimesUs)
    || leftInputs.candidateUs !== rightInputs.candidateUs) return false;
  return leftInputs.frameSourcePtsUs === undefined || rightInputs.frameSourcePtsUs === undefined
    || JSON.stringify(leftInputs.frameSourcePtsUs) === JSON.stringify(rightInputs.frameSourcePtsUs);
}

/**
 * Content-keyed stage lookup used by the Luna service before its provider call.
 * Corrupt or identity-mismatched rows are misses; they are never promoted into facts.
 */
export function loadFormulaLunaStageCache(db: Database.Database, projectId: string,
  identity: LunaStageCacheIdentity): FormulaLunaStageFact | null {
  const rows = db.prepare(`SELECT factJson,identityJson FROM live_mixcut_formula_luna_stage_cache
    WHERE projectId=? AND projectTaskScope=? AND contentFingerprint=? AND stage=?
    ORDER BY createdAt DESC, rowid DESC`)
    .all(projectId, identity.projectTaskScope, identity.contentFingerprint,
      identity.stage === 'coarse' ? 'coarse' : identity.stage) as StageRow[];
  for (const row of rows) {
    let storedIdentity: LunaStageCacheIdentity;
    try {
      storedIdentity = JSON.parse(row.identityJson) as LunaStageCacheIdentity;
    } catch {
      continue;
    }
    if (!sameContentIdentity(storedIdentity, identity)) continue;
    const fact = parsedStage(row.factJson);
    if (!fact || !cacheableFormulaLunaStageFact(fact)) continue;
    return { ...fact, cacheIdentity: identity };
  }
  return null;
}

export function hasFormulaLunaStageCache(db: Database.Database, projectId: string,
  identity: LunaStageCacheIdentity): boolean {
  return Boolean(loadFormulaLunaStageCache(db, projectId, identity));
}

/** Complete facts and structurally valid uncertain coarse candidates are retained; failures remain retryable. */
export function saveFormulaLunaStageCache(db: Database.Database, projectId: string,
  fact: FormulaLunaStageFact,
  guards: { assertActive?: () => void; assertCurrent?: () => void } = {}): void {
  if (!cacheableFormulaLunaStageFact(fact) || !fact.cacheIdentity) return;
  const identity = fact.cacheIdentity;
  const stage = identity.stage;
  db.transaction(() => {
    guards.assertActive?.();
    guards.assertCurrent?.();
    db.prepare(`INSERT INTO live_mixcut_formula_luna_stage_cache
      (id,projectId,projectTaskScope,contentFingerprint,stage,cacheKey,identityJson,factJson,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(projectId, projectTaskScope, contentFingerprint, stage, cacheKey)
      DO NOTHING`).run(randomUUID(), projectId, identity.projectTaskScope, identity.contentFingerprint,
      stage, identity.key, JSON.stringify(identity), JSON.stringify(fact), new Date().toISOString());
    // Prompt text changes can legitimately create new keys for the same content.
    // Keep a bounded recent history without deleting the active/current row.
    db.prepare(`DELETE FROM live_mixcut_formula_luna_stage_cache
      WHERE projectId=? AND contentFingerprint=? AND stage=? AND cacheKey<>?
        AND rowid NOT IN (
          SELECT rowid FROM live_mixcut_formula_luna_stage_cache
          WHERE projectId=? AND contentFingerprint=? AND stage=?
          ORDER BY createdAt DESC, rowid DESC LIMIT 24
        )`).run(projectId, identity.contentFingerprint, stage, identity.key,
      projectId, identity.contentFingerprint, stage);
  }).immediate();
}

export interface FormulaLunaBindingDecisionRecord {
  id: string;
  collectionId: string;
  bindingId: string;
  contentFingerprint: string;
  inputFingerprint: string;
  revision: number;
  decisionKey: string;
  facts: VideoAutomaticBoundaryFacts;
  analysisId: string | null;
  createdAt: string;
}

interface DecisionRow {
  id: string;
  collectionId: string;
  bindingId: string;
  contentFingerprint: string;
  inputFingerprint: string;
  revision: number;
  decisionKey: string;
  factsJson: string;
  analysisId: string | null;
  createdAt: string;
}

function toDecision(row: DecisionRow): FormulaLunaBindingDecisionRecord | null {
  try {
    const facts = JSON.parse(row.factsJson) as VideoAutomaticBoundaryFacts;
    if (!facts || facts.method !== 'luna-boundary-facts/1' || typeof row.decisionKey !== 'string') return null;
    return {
      id: row.id,
      collectionId: row.collectionId,
      bindingId: row.bindingId,
      contentFingerprint: row.contentFingerprint,
      inputFingerprint: row.inputFingerprint,
      revision: row.revision,
      decisionKey: row.decisionKey,
      facts,
      analysisId: row.analysisId,
      createdAt: row.createdAt,
    };
  } catch {
    return null;
  }
}

/** A binding's most recent final decision; content-level stage facts stay shareable. */
export function readFormulaLunaBindingDecision(db: Database.Database, collectionId: string,
  bindingId: string): FormulaLunaBindingDecisionRecord | null {
  const row = db.prepare(`SELECT * FROM live_mixcut_formula_luna_binding_decisions
    WHERE collectionId=? AND bindingId=? ORDER BY revision DESC LIMIT 1`)
    .get(collectionId, bindingId) as DecisionRow | undefined;
  return row ? toDecision(row) : null;
}

export function readFormulaLunaBindingDecisions(db: Database.Database, collectionId: string,
  bindingIds: readonly string[]): Map<string, FormulaLunaBindingDecisionRecord> {
  const ids = [...new Set(bindingIds)];
  if (!ids.length) return new Map();
  const rows = db.prepare(`SELECT d.* FROM live_mixcut_formula_luna_binding_decisions d
    WHERE d.collectionId=? AND d.bindingId IN (${ids.map(() => '?').join(',')})
      AND NOT EXISTS (
        SELECT 1 FROM live_mixcut_formula_luna_binding_decisions newer
        WHERE newer.collectionId=d.collectionId AND newer.bindingId=d.bindingId AND newer.revision>d.revision
      )`).all(collectionId, ...ids) as DecisionRow[];
  const result = new Map<string, FormulaLunaBindingDecisionRecord>();
  for (const row of rows) {
    const record = toDecision(row);
    if (record) result.set(record.bindingId, record);
  }
  return result;
}

export interface SaveFormulaLunaBindingDecisionInput {
  projectId: string;
  batchId: string;
  collectionId: string;
  bindingId: string;
  contentFingerprint: string;
  inputFingerprint: string;
  decisionKey: string;
  facts: VideoAutomaticBoundaryFacts;
  analysisId: string | null;
  assertActive: () => void;
  assertCurrent: () => void;
}

/**
 * Final facts are binding-scoped because planned line, voice source and manual
 * revision are binding inputs. The immediate transaction rechecks all of them.
 */
export function saveFormulaLunaBindingDecision(db: Database.Database,
  input: SaveFormulaLunaBindingDecisionInput): FormulaLunaBindingDecisionRecord | null {
  return db.transaction(() => {
    input.assertActive();
    assertFormulaBatch(db, input.projectId, input.batchId, true);
    const collection = getFormulaCollection(db, input.projectId, input.batchId);
    if (!collection || collection.id !== input.collectionId) {
      throw new Error('素材集合已变化，本次边界结果已丢弃');
    }
    input.assertCurrent();
    const latest = db.prepare(`SELECT * FROM live_mixcut_formula_luna_binding_decisions
      WHERE collectionId=? AND bindingId=? ORDER BY revision DESC LIMIT 1`)
      .get(input.collectionId, input.bindingId) as DecisionRow | undefined;
    if (latest?.decisionKey === input.decisionKey
      && latest.contentFingerprint === input.contentFingerprint
      && latest.inputFingerprint === input.inputFingerprint) {
      return toDecision(latest);
    }
    const revision = (latest?.revision ?? 0) + 1;
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    db.prepare(`INSERT INTO live_mixcut_formula_luna_binding_decisions
      (id,collectionId,bindingId,contentFingerprint,inputFingerprint,revision,decisionKey,factsJson,analysisId,createdAt)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, input.collectionId, input.bindingId, input.contentFingerprint,
      input.inputFingerprint, revision, input.decisionKey, JSON.stringify(input.facts), input.analysisId, createdAt);
    bumpFormulaCollectionRevision(db, input.collectionId, new Date(createdAt));
    return toDecision({ id, collectionId: input.collectionId, bindingId: input.bindingId,
      contentFingerprint: input.contentFingerprint, inputFingerprint: input.inputFingerprint,
      revision, decisionKey: input.decisionKey, factsJson: JSON.stringify(input.facts),
      analysisId: input.analysisId, createdAt });
  }).immediate();
}
