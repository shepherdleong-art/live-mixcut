import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  calculateUsageCostMicros,
  type CoreUsageCategory,
  type CoreUsagePriceComponentV1,
  type CoreUsageQuantities,
} from './usage-pricing.ts';
import { getUsageSchemaReadiness } from './usage-schema.ts';
import { parseUsageSnapshot, type ParsedSnapshot } from './usage-snapshot.ts';

/** One process-wide owner id used to distinguish interrupted call evidence. */
export const USAGE_INSTANCE_ID = `usage-${randomUUID()}`;

export type UsageCallStatus = 'started' | 'billable' | 'recorded' | 'uncertain';

export interface UsageMeasurement {
  /** The native quantity, or one quantity per price component. */
  quantity?: CoreUsageQuantities;
  /** Alias accepted for callers that prefer the plural spelling. */
  quantities?: CoreUsageQuantities;
  callCount?: number;
  category?: CoreUsageCategory;
  detail?: Record<string, unknown>;
  detailJson?: string | Record<string, unknown>;
}

export type UsageInput = UsageMeasurement | CoreUsageQuantities;

export interface UsageRecordInput {
  eventKey: string;
  snapshot: unknown;
  usage?: UsageInput;
  quantity?: CoreUsageQuantities;
  callCount?: number;
  category?: CoreUsageCategory;
  detail?: Record<string, unknown>;
  projectId?: string | null;
  refType?: string;
  refId?: string;
  createdAt?: string;
}

export interface UsageOperationResult {
  ok: boolean;
  inserted?: boolean;
  changed?: boolean;
  status?: UsageCallStatus | null;
  reason?: 'schema_unavailable' | 'invalid_snapshot' | 'invalid_usage' | 'not_found' | 'write_failed';
  error?: string;
}

export interface UsageDrainResult {
  ok: boolean;
  recorded: number;
  uncertain: number;
  failed: number;
  reason?: 'schema_unavailable' | 'write_failed';
}

export interface UsageRecoveryResult {
  ok: boolean;
  uncertain: number;
  reason?: 'schema_unavailable' | 'write_failed';
}

interface NormalizedMeasurement {
  quantity: CoreUsageQuantities;
  callCount: number;
  category?: CoreUsageCategory;
  detail: Record<string, unknown>;
}

interface UsageCallRow {
  eventKey: string;
  status: UsageCallStatus;
  snapshotJson: string;
  usageJson: string;
  projectId: string | null;
  refType: string;
  refId: string;
}

const COMPONENT_QUANTITY_NAMES: Readonly<Record<string, readonly string[]>> = {
  image: ['image', 'images'],
  request: ['request', 'requests'],
  second: ['second', 'seconds', 'durationSec', 'durationSeconds'],
  input_token: ['input_token', 'inputTokens', 'uncachedInputTokens'],
  output_token: ['output_token', 'outputTokens', 'completionTokens'],
  cached_input_token: ['cached_input_token', 'cachedInputTokens', 'cachedReadTokens', 'cachedTokens'],
  character: ['character', 'characters', 'unicodeCharacters'],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asSafeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function asCallCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 1;
}

function safeJson(value: unknown): string | null {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? null : serialized;
  } catch {
    return null;
  }
}

function safeJsonObject(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function schemaAvailable(db: Database.Database): boolean {
  try {
    const readiness = getUsageSchemaReadiness(db);
    if (!readiness.available) {
      console.error('[usage-ledger] unavailable; usage accounting skipped');
      return false;
    }
    const tables = db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('usage_ledger', 'usage_call_events')
    `).all() as Array<{ name: string }>;
    const names = new Set(tables.map((row) => row.name));
    if (!names.has('usage_ledger') || !names.has('usage_call_events')) {
      console.error('[usage-ledger] tables missing; usage accounting skipped');
      return false;
    }
    return true;
  } catch {
    console.error('[usage-ledger] unavailable; usage accounting skipped');
    return false;
  }
}

function isMeasurement(value: unknown): value is UsageMeasurement {
  return isRecord(value)
    && ('quantity' in value || 'quantities' in value || 'callCount' in value || 'category' in value || 'detail' in value || 'detailJson' in value);
}

function normalizeMeasurement(input: UsageInput | undefined, fallback: Pick<UsageRecordInput, 'quantity' | 'callCount' | 'category' | 'detail'> = {}): NormalizedMeasurement {
  const measurement = isMeasurement(input) ? input : undefined;
  const quantity = measurement?.quantity ?? measurement?.quantities ?? (!measurement && input !== undefined ? input : undefined) ?? fallback.quantity ?? 0;
  let detail: Record<string, unknown> = fallback.detail ?? {};
  if (measurement?.detail) detail = measurement.detail;
  else if (measurement?.detailJson) detail = safeJsonObject(measurement.detailJson);
  return {
    quantity: quantity as CoreUsageQuantities,
    callCount: asCallCount(measurement?.callCount ?? fallback.callCount),
    category: measurement?.category ?? fallback.category,
    detail,
  };
}

function quantityForComponent(quantity: CoreUsageQuantities, component: CoreUsagePriceComponentV1, index: number): number {
  if (typeof quantity === 'number') return index === 0 ? asSafeNumber(quantity) : 0;
  if (Array.isArray(quantity)) return asSafeNumber(quantity[index]);
  if (!isRecord(quantity)) return 0;
  for (const name of COMPONENT_QUANTITY_NAMES[component.key] ?? []) {
    if (name in quantity) return asSafeNumber(quantity[name]);
  }
  return 0;
}

function usageLedgerFields(
  eventKey: string,
  parsed: ParsedSnapshot,
  measurement: NormalizedMeasurement,
  input: Pick<UsageRecordInput, 'projectId' | 'refType' | 'refId' | 'createdAt'>,
): {
  id: string;
  eventKey: string;
  coreModelKey: string;
  category: CoreUsageCategory;
  providerId: string;
  providerName: string;
  model: string;
  pricingVersion: string;
  callCount: number;
  quantity: number;
  unit: string;
  priceScale: number;
  unitPriceMicros: number;
  costMicros: number;
  detailJson: string;
  projectId: string | null;
  refType: string;
  refId: string;
  createdAt: string;
} {
  const { snapshot: usageSnapshot, category: snapshotCategory } = parsed;
  const components = usageSnapshot.priceComponents;
  const componentDetails = components.map((component, index) => {
    const quantity = component.key === 'request' ? measurement.callCount : quantityForComponent(measurement.quantity, component, index);
    const componentCost = calculateUsageCostMicros([component], quantity);
    return {
      key: component.key,
      unit: component.unit,
      quantity,
      unitPriceMicros: component.unitPriceMicros,
      priceScale: component.priceScale,
      componentCostMicros: componentCost,
    };
  });
  const quantity = componentDetails.reduce((sum, component) => sum + component.quantity, 0);
  const costMicros = componentDetails.reduce((sum, component) => sum + component.componentCostMicros, 0);
  const isGpt = components.length > 1;
  const detailJson = JSON.stringify({
    ...measurement.detail,
    priceComponents: componentDetails,
  });
  return {
    id: randomUUID(),
    eventKey,
    coreModelKey: usageSnapshot.coreModelKey,
    category: measurement.category ?? snapshotCategory,
    providerId: usageSnapshot.provider.providerId,
    providerName: usageSnapshot.provider.providerName,
    model: usageSnapshot.provider.requestModel,
    pricingVersion: usageSnapshot.pricingVersion,
    callCount: measurement.callCount,
    quantity,
    unit: components[0].unit,
    priceScale: isGpt ? 1 : components[0].priceScale,
    unitPriceMicros: isGpt ? 0 : components[0].unitPriceMicros,
    costMicros,
    detailJson,
    projectId: input.projectId ?? usageSnapshot.projectId ?? null,
    refType: input.refType ?? usageSnapshot.refType,
    refId: input.refId ?? usageSnapshot.refId,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

function insertLedgerRow(db: Database.Database, fields: ReturnType<typeof usageLedgerFields>): boolean {
  const result = db.prepare(`
    INSERT OR IGNORE INTO usage_ledger
      (id, eventKey, coreModelKey, category, providerId, providerName, model, pricingVersion,
       callCount, quantity, unit, priceScale, unitPriceMicros, costMicros, detailJson,
       projectId, refType, refId, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fields.id,
    fields.eventKey,
    fields.coreModelKey,
    fields.category,
    fields.providerId,
    fields.providerName,
    fields.model,
    fields.pricingVersion,
    fields.callCount,
    fields.quantity,
    fields.unit,
    fields.priceScale,
    fields.unitPriceMicros,
    fields.costMicros,
    fields.detailJson,
    fields.projectId,
    fields.refType,
    fields.refId,
    fields.createdAt,
  );
  return result.changes === 1;
}

function snapshotFailureResult(error: string): UsageOperationResult {
  return { ok: false, reason: 'invalid_snapshot', error };
}

/** Write one immutable billable row. Repeating an eventKey is a no-op. */
export function recordUsage(db: Database.Database, input: UsageRecordInput): UsageOperationResult {
  if (!schemaAvailable(db)) return { ok: false, reason: 'schema_unavailable' };
  const parsed = parseUsageSnapshot(input.snapshot);
  if (!parsed.ok) return snapshotFailureResult(parsed.error);
  const measurement = normalizeMeasurement(input.usage, input);
  const fields = usageLedgerFields(input.eventKey, parsed.parsed, measurement, input);
  try {
    const inserted = insertLedgerRow(db, fields);
    return { ok: true, inserted };
  } catch {
    console.error('[usage-ledger] write failed; usage accounting skipped');
    return { ok: false, reason: 'write_failed' };
  }
}

function snapshotField(value: unknown, field: string): string {
  return isRecord(value) && typeof value[field] === 'string' ? value[field] as string : '';
}

export interface BeginUsageCallInput {
  eventKey: string;
  snapshot: unknown;
  projectId?: string | null;
  refType?: string;
  refId?: string;
  ownerInstanceId?: string;
}

/** Persist the price snapshot before a real upstream call starts. */
export function beginUsageCall(db: Database.Database, input: BeginUsageCallInput): UsageOperationResult {
  if (!schemaAvailable(db)) return { ok: false, reason: 'schema_unavailable' };
  const snapshotJson = safeJson(input.snapshot) ?? '';
  const projectId = input.projectId ?? (snapshotField(input.snapshot, 'projectId') || null);
  const refType = input.refType ?? snapshotField(input.snapshot, 'refType');
  const refId = input.refId ?? snapshotField(input.snapshot, 'refId');
  const now = new Date().toISOString();
  try {
    const result = db.prepare(`
      INSERT OR IGNORE INTO usage_call_events
        (eventKey, status, ownerInstanceId, snapshotJson, usageJson, projectId, refType, refId, createdAt, updatedAt)
      VALUES (?, 'started', ?, ?, '{}', ?, ?, ?, ?, ?)
    `).run(
      input.eventKey,
      input.ownerInstanceId || USAGE_INSTANCE_ID,
      snapshotJson,
      projectId,
      refType,
      refId,
      now,
      now,
    );
    const existing = db.prepare(`SELECT status FROM usage_call_events WHERE eventKey = ?`).get(input.eventKey) as { status?: UsageCallStatus } | undefined;
    return {
      ok: true,
      inserted: result.changes === 1,
      status: existing?.status ?? null,
    };
  } catch {
    console.error('[usage-ledger] write failed; usage accounting skipped');
    return { ok: false, reason: 'write_failed' };
  }
}

/** Mark a started event billable after a successful upstream response. */
export function markUsageCallBillable(db: Database.Database, eventKey: string, usage: UsageInput): UsageOperationResult {
  if (!schemaAvailable(db)) return { ok: false, reason: 'schema_unavailable' };
  try {
    const row = db.prepare(`SELECT status FROM usage_call_events WHERE eventKey = ?`).get(eventKey) as { status?: UsageCallStatus } | undefined;
    if (!row) return { ok: false, reason: 'not_found', status: null };
    if (row.status !== 'started') return { ok: true, changed: false, status: row.status };
    const measurement = normalizeMeasurement(usage);
    const usageJson = safeJson({
      quantity: measurement.quantity,
      callCount: measurement.callCount,
      ...(measurement.category === undefined ? {} : { category: measurement.category }),
      detail: measurement.detail,
    });
    if (usageJson === null) {
      db.prepare(`UPDATE usage_call_events SET status='uncertain', errorMessage=?, updatedAt=? WHERE eventKey=? AND status='started'`)
        .run('usage quantity is not serializable', new Date().toISOString(), eventKey);
      return { ok: false, reason: 'invalid_usage', status: 'uncertain' };
    }
    const result = db.prepare(`
      UPDATE usage_call_events
      SET status = 'billable', usageJson = ?, errorMessage = NULL, updatedAt = ?
      WHERE eventKey = ? AND status = 'started'
    `).run(usageJson, new Date().toISOString(), eventKey);
    return { ok: true, changed: result.changes === 1, status: result.changes === 1 ? 'billable' : row.status };
  } catch {
    console.error('[usage-ledger] write failed; usage accounting skipped');
    return { ok: false, reason: 'write_failed' };
  }
}

function markUncertain(db: Database.Database, eventKey: string, error: string): void {
  db.prepare(`
    UPDATE usage_call_events
    SET status = 'uncertain', errorMessage = ?, updatedAt = ?
    WHERE eventKey = ? AND status = 'billable'
  `).run(error.slice(0, 240), new Date().toISOString(), eventKey);
}

function parseUsageJson(value: string): UsageMeasurement | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isRecord(parsed)) return null;
    return parsed as UsageMeasurement;
  } catch {
    return null;
  }
}

/** Move billable evidence into the immutable ledger, one event at a time. */
export function drainBillableUsageCalls(db: Database.Database): UsageDrainResult {
  if (!schemaAvailable(db)) return { ok: false, recorded: 0, uncertain: 0, failed: 0, reason: 'schema_unavailable' };
  let rows: UsageCallRow[];
  try {
    rows = db.prepare(`
      SELECT eventKey, status, snapshotJson, usageJson, projectId, refType, refId
      FROM usage_call_events
      WHERE status = 'billable'
      ORDER BY updatedAt, eventKey
    `).all() as UsageCallRow[];
  } catch {
    console.error('[usage-ledger] read failed; usage accounting skipped');
    return { ok: false, recorded: 0, uncertain: 0, failed: 1, reason: 'write_failed' };
  }
  let recorded = 0;
  let uncertain = 0;
  let failed = 0;
  for (const row of rows) {
    const parsed = parseUsageSnapshot(row.snapshotJson);
    const usage = parseUsageJson(row.usageJson);
    if (!parsed.ok || !usage) {
      try {
        markUncertain(db, row.eventKey, parsed.ok ? 'usage evidence is invalid' : parsed.error);
        uncertain += 1;
      } catch {
        failed += 1;
      }
      continue;
    }
    try {
      const measurement = normalizeMeasurement(usage);
      const fields = usageLedgerFields(row.eventKey, parsed.parsed, measurement, {
        projectId: row.projectId,
        refType: row.refType,
        refId: row.refId,
      });
      db.transaction(() => {
        insertLedgerRow(db, fields);
        db.prepare(`
          UPDATE usage_call_events
          SET status = 'recorded', errorMessage = NULL, updatedAt = ?
          WHERE eventKey = ? AND status = 'billable'
        `).run(new Date().toISOString(), row.eventKey);
      })();
      recorded += 1;
    } catch {
      // Keep the evidence billable so a later reconciliation can retry a transient DB failure.
      failed += 1;
      console.error('[usage-ledger] write failed; usage accounting skipped');
    }
  }
  return { ok: failed === 0, recorded, uncertain, failed, ...(failed > 0 ? { reason: 'write_failed' as const } : {}) };
}

/** Mark calls left by another process uncertain; uncertain evidence is never charged. */
export function recoverInterruptedUsageCalls(db: Database.Database, currentOwner = USAGE_INSTANCE_ID): UsageRecoveryResult {
  if (!schemaAvailable(db)) return { ok: false, uncertain: 0, reason: 'schema_unavailable' };
  try {
    const result = db.prepare(`
      UPDATE usage_call_events
      SET status = 'uncertain', errorMessage = ?, updatedAt = ?
      WHERE status = 'started' AND ownerInstanceId <> ?
    `).run('usage call interrupted by another instance', new Date().toISOString(), currentOwner);
    return { ok: true, uncertain: result.changes };
  } catch {
    console.error('[usage-ledger] write failed; usage accounting skipped');
    return { ok: false, uncertain: 0, reason: 'write_failed' };
  }
}
