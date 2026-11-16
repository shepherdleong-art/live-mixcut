/**
 * Ticket 09 research harness helpers. These are deliberately pure so the
 * experiment input/scoring rules can be checked without a model or database.
 */
import {
  readFormulaMaterialFolderPrediction,
  type FormulaMaterialFolderPrediction,
} from '../lib/live-mixcut/formula/material-folder-store.ts';

export type EvidenceArm = 'visual' | 'visual_asr';
export type ReferenceDecision = 'yes' | 'no' | null | undefined;
export type LabelScoreKind =
  | 'hit'
  | 'miss'
  | 'false_positive'
  | 'true_negative'
  | 'excluded'
  | 'invalid_reference';

export interface EvidenceSampleLike {
  sampleId: string;
  speech?: { status?: string; actualCleanedText?: string | null } | null;
}

export function buildArmInput(sample: EvidenceSampleLike, arm: EvidenceArm): {
  sampleId: string; arm: EvidenceArm; speechText: string | null;
} {
  const cleaned = sample.speech?.actualCleanedText?.trim() || null;
  return { sampleId: sample.sampleId, arm, speechText: arm === 'visual_asr' ? cleaned : null };
}

export interface NormalizedFolderPrediction {
  status: FormulaMaterialFolderPrediction['status'];
  folders: FormulaMaterialFolderPrediction['folders'];
  rejected: string[];
  ok: boolean;
}

export function normalizeFolderPrediction(raw: unknown): NormalizedFolderPrediction {
  const prediction = readFormulaMaterialFolderPrediction(raw);
  return {
    status: prediction.status,
    folders: prediction.folders,
    rejected: prediction.rejected,
    ok: prediction.status !== 'invalid',
  };
}

export interface LabelScore {
  kind: LabelScoreKind;
  predicted: boolean;
}

export function scoreFolderLabel(
  reference: ReferenceDecision,
  predictedFolders: readonly string[],
  folder: string,
): LabelScore {
  const predicted = predictedFolders.includes(folder);
  if (reference === 'yes') return { kind: predicted ? 'hit' : 'miss', predicted };
  if (reference === 'no') return { kind: predicted ? 'false_positive' : 'true_negative', predicted };
  if (reference === null || reference === undefined) return { kind: 'excluded', predicted };
  return { kind: 'invalid_reference', predicted };
}

export interface LabelAggregate {
  positives: number;
  hits: number;
  misses: number;
  negatives: number;
  falsePositives: number;
  trueNegatives: number;
  excluded: number;
  invalidReferences: number;
  recall: number | null;
  falsePositiveRate: number | null;
}

export function aggregateLabelScores(scores: readonly Pick<LabelScore, 'kind'>[]): LabelAggregate {
  const count = (kind: LabelScoreKind): number => scores.filter(score => score.kind === kind).length;
  const hits = count('hit');
  const misses = count('miss');
  const falsePositives = count('false_positive');
  const trueNegatives = count('true_negative');
  const positives = hits + misses;
  const negatives = falsePositives + trueNegatives;
  return {
    positives,
    hits,
    misses,
    negatives,
    falsePositives,
    trueNegatives,
    excluded: count('excluded'),
    invalidReferences: count('invalid_reference'),
    recall: positives ? hits / positives : null,
    falsePositiveRate: negatives ? falsePositives / negatives : null,
  };
}

export type LabelChange =
  | 'gained_correct'
  | 'lost_correct'
  | 'unchanged_hit'
  | 'unchanged_miss'
  | 'false_positive_added'
  | 'false_positive_removed'
  | 'unchanged_correct'
  | 'unchanged_false_positive'
  | 'excluded_changed'
  | 'excluded_unchanged'
  | 'invalid_reference';

export function classifyLabelChange(
  reference: ReferenceDecision,
  before: boolean,
  after: boolean,
): LabelChange {
  if (reference === 'yes') {
    if (!before && after) return 'gained_correct';
    if (before && !after) return 'lost_correct';
    return before ? 'unchanged_hit' : 'unchanged_miss';
  }
  if (reference === 'no') {
    if (!before && after) return 'false_positive_added';
    if (before && !after) return 'false_positive_removed';
    return before ? 'unchanged_false_positive' : 'unchanged_correct';
  }
  if (reference === null || reference === undefined) {
    return before === after ? 'excluded_unchanged' : 'excluded_changed';
  }
  return 'invalid_reference';
}

const SAFE_REQUEST_KEYS = [
  'model', 'messages', 'temperature', 'max_tokens', 'max_completion_tokens', 'stream', 'response_format',
] as const;

/** Keep only the provider request fields needed to audit the experiment; never credentials. */
export function sanitizeProviderRequest(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const source = body as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of SAFE_REQUEST_KEYS) {
    if (!(key in source)) continue;
    const value = source[key];
    result[key] = key === 'messages' || key === 'response_format'
      ? structuredClone(value)
      : value;
  }
  return result;
}
