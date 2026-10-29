import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {
  beginUsageCall,
  drainBillableUsageCalls,
  markUsageCallBillable,
  recordUsage,
  recoverInterruptedUsageCalls,
} from '../lib/usage-ledger.ts';
import { initUsageSchema } from '../lib/usage-schema.ts';
import { createCoreUsageSnapshot, resolveCoreUsagePlan } from '../lib/usage-pricing.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-mixcut-usage-ledger-'));
const db = new Database(path.join(root, 'usage.db'));

try {
  assert.equal(initUsageSchema(db).available, true);
  const provider = {
    providerTable: 'final_edit_tts_providers',
    providerId: 'doubao-seed-tts-2',
    providerName: 'Synthetic TTS accounting',
    providerType: 'doubao-http-chunked',
    configuredModel: 'seed-tts-2.0',
    requestModel: 'seed-tts-2.0',
  } as const;
  const plan = resolveCoreUsagePlan(provider);
  assert.ok(plan, 'the retained TTS identity has a pricing plan');
  const snapshot = createCoreUsageSnapshot(provider, plan, {
    startedAt: '2026-10-30T00:00:00.000Z',
    projectId: 'synthetic-project',
    refType: 'tts',
    refId: 'synthetic-call',
  });

  // A successful response is charged once, even when every lifecycle step retries.
  const input = { eventKey: 'completed-call', snapshot };
  assert.deepEqual(beginUsageCall(db, input), { ok: true, inserted: true, status: 'started' });
  assert.deepEqual(beginUsageCall(db, input), { ok: true, inserted: false, status: 'started' });
  assert.deepEqual(markUsageCallBillable(db, input.eventKey, { character: 10 }), {
    ok: true, changed: true, status: 'billable',
  });
  assert.deepEqual(markUsageCallBillable(db, input.eventKey, { character: 999 }), {
    ok: true, changed: false, status: 'billable',
  });
  assert.deepEqual(drainBillableUsageCalls(db), { ok: true, recorded: 1, uncertain: 0, failed: 0 });
  assert.deepEqual(drainBillableUsageCalls(db), { ok: true, recorded: 0, uncertain: 0, failed: 0 });
  assert.deepEqual(beginUsageCall(db, input), { ok: true, inserted: false, status: 'recorded' });
  assert.deepEqual(markUsageCallBillable(db, input.eventKey, 999), {
    ok: true, changed: false, status: 'recorded',
  });
  assert.deepEqual(recordUsage(db, { ...input, quantity: 999 }), { ok: true, inserted: false });
  console.log('usage ledger lifecycle idempotence passed');

  // Restart only makes another owner's unfinished call uncertain. It cannot be billed later.
  const interrupted = { eventKey: 'interrupted-call', snapshot, ownerInstanceId: 'old-instance' };
  const active = { eventKey: 'active-call', snapshot, ownerInstanceId: 'current-instance' };
  assert.equal(beginUsageCall(db, interrupted).status, 'started');
  assert.equal(beginUsageCall(db, active).status, 'started');
  assert.deepEqual(recoverInterruptedUsageCalls(db, 'current-instance'), { ok: true, uncertain: 1 });
  assert.deepEqual(recoverInterruptedUsageCalls(db, 'current-instance'), { ok: true, uncertain: 0 });
  assert.equal(beginUsageCall(db, active).status, 'started');
  assert.deepEqual(markUsageCallBillable(db, interrupted.eventKey, { character: 10 }), {
    ok: true, changed: false, status: 'uncertain',
  });
  assert.deepEqual(drainBillableUsageCalls(db), { ok: true, recorded: 0, uncertain: 0, failed: 0 });
  console.log('usage ledger interrupted owner is never charged');

  // Successful upstream evidence with an invalid frozen snapshot stays uncertain.
  const invalid = {
    eventKey: 'invalid-snapshot-call',
    snapshot: { ...snapshot, priceComponents: [{ key: 'character', unit: 'character', unitPriceMicros: -1, priceScale: 1000 }] },
  };
  assert.equal(beginUsageCall(db, invalid).status, 'started');
  assert.equal(markUsageCallBillable(db, invalid.eventKey, { character: 10 }).status, 'billable');
  assert.deepEqual(drainBillableUsageCalls(db), { ok: true, recorded: 0, uncertain: 1, failed: 0 });
  assert.equal(beginUsageCall(db, invalid).status, 'uncertain');
  assert.deepEqual(markUsageCallBillable(db, invalid.eventKey, { character: 10 }), {
    ok: true, changed: false, status: 'uncertain',
  });
  assert.deepEqual(recordUsage(db, { ...invalid, quantity: 10 }), {
    ok: false, reason: 'invalid_snapshot', error: 'usage snapshot price component is invalid',
  });
  assert.deepEqual(drainBillableUsageCalls(db), { ok: true, recorded: 0, uncertain: 0, failed: 0 });
  console.log('usage ledger invalid snapshot is never charged');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
