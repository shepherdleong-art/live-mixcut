// Explicit table/material analysis is live work too, through real production HTTP requests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/06-recovery/analyses' });
const report = {};
try {
  await fixture.start();
  const context = await fixture.prepareMixed({ productCode: 'ANALYSIS06', analyzeMaterials: false });
  const inputs = await fixture.request(`${context.base}/formula/imports${context.q}`);
  const bytes = fs.readFileSync(path.join(fixture.inputsDir, '混合声音脚本.xlsx'));
  const uploaded = await fetch(`${fixture.origin}${context.base}/formula/imports${context.q}&kind=scripts&revision=${inputs.revision}&filename=recheck.xlsx`, {
    method: 'POST', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: bytes,
  });
  assert.equal(uploaded.status, 201);
  const draft = await uploaded.json();
  fixture.controls.holdColumns = true; fixture.controls.holdVision = true;
  const beforeColumns = fixture.calls.filter(call => call.kind === 'columns').length;
  const tableRequest = fetch(`${fixture.origin}${context.base}/formula/imports${context.q}`, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ai', sessionId: draft.id,
      expectedRevision: inputs.revision, expectedDraftRevision: draft.draftRevision, providerId: context.provider.id }) }).catch(error => ({ error: String(error) }));
  await poll(() => fixture.calls.filter(call => call.kind === 'columns').length > beforeColumns, 'held table recognition');
  const notes = await fixture.request(`${context.base}/formula/material-notes${context.q}`);
  const materialRequest = fetch(`${fixture.origin}${context.base}/formula/material-notes${context.q}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: notes.revision,
      visionProviderId: context.provider.id }) }).catch(error => ({ error: String(error) }));
  await poll(() => fixture.calls.some(call => call.kind === 'vision'), 'held video analysis');
  assert.equal((await fixture.request(`${context.base}/formula/material-notes${context.q}`)).run.state, 'running');
  assert.equal((await fixture.request(`${context.base}/formula/imports${context.q}`)).drafts.find(item => item.id === draft.id).extraction.state, 'running');
  await fixture.stop();
  await Promise.allSettled([tableRequest, materialRequest]);
  const callsAtStop = fixture.calls.length;
  await fixture.start();
  const restartedInputs = await fixture.request(`${context.base}/formula/imports${context.q}`);
  const restartedDraft = restartedInputs.drafts.find(item => item.id === draft.id);
  const restartedNotes = await fixture.request(`${context.base}/formula/material-notes${context.q}`);
  Object.assign(report, { afterRestart: { extraction: restartedDraft.extraction, materialRun: restartedNotes.run } });
  assert.notEqual(restartedDraft.extraction.state, 'running', 'normal exit must immediately release table recognition, not wait for its timeout');
  assert.notEqual(restartedNotes.run.state, 'running', 'normal exit must immediately release video analysis, not wait for its lease');
  assert.equal(fixture.calls.length, callsAtStop, 'restart does not automatically start explicitly controlled analysis');
  assert.deepEqual(restartedInputs.scripts.rows, inputs.scripts.rows, 'confirmed manual/source input is preserved');
  fixture.controls.holdColumns = false; fixture.controls.holdVision = false; fixture.controls.release();
  // 素材分析把资料写回集合时会推进集合 revision，旧草稿预览按契约已经过期。
  const stale = await fetch(`${fixture.origin}${context.base}/formula/imports${context.q}`, { method: 'PATCH',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ai', sessionId: draft.id,
      expectedRevision: restartedDraft.baseRevision, expectedDraftRevision: restartedDraft.draftRevision, providerId: context.provider.id }) });
  assert.equal(stale.status, 409, '资料版本推进后，旧预览必须被拒绝而不是串写');
  const reuploaded = await fetch(`${fixture.origin}${context.base}/formula/imports${context.q}&kind=scripts&revision=${restartedInputs.revision}&filename=recheck.xlsx`, {
    method: 'POST', headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, body: bytes,
  });
  assert.equal(reuploaded.status, 201);
  const retryDraft = await reuploaded.json();
  const retried = await fixture.request(`${context.base}/formula/imports${context.q}`, { action: 'ai', sessionId: retryDraft.id,
    expectedRevision: retryDraft.baseRevision, expectedDraftRevision: retryDraft.draftRevision, providerId: context.provider.id }, 'PATCH');
  assert.equal(retried.extraction.state, 'completed');
  const analyzed = await fixture.request(`${context.base}/formula/material-notes${context.q}`, {
    expectedRevision: restartedNotes.revision, visionProviderId: context.provider.id });
  assert.equal(analyzed.run.state, 'completed');
  Object.assign(report, { tableRetryCompleted: true, materialRetryCompleted: true });
  console.log('PASS explicit analysis drains on normal exit and can retry immediately after restart');
} finally {
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  await fixture.close();
}
