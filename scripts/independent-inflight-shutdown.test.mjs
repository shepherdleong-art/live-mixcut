// Public process/task boundary: a graceful signal must settle attempts before exit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { createProductionFixture, poll } from './live-mixcut-production-fixture.mjs';
const fixture = await createProductionFixture({ launcher: 'runtime-entry', evidence: 'outputs/verification/06-recovery/signal' });
const report = {};
try {
  await fixture.start();
  const context = await fixture.prepareMixed({ productCode: 'SIGNAL06' });
  fixture.controls.holdJudgment = true;
  const generation = await fixture.request(`${context.base}/formula/generation${context.q}`, {
    requestKey: 'signal-inflight', settingsId: context.settings.saved.id, expectedInputRevision: context.settings.inputRevision,
  });
  await poll(() => fixture.calls.some(call => call.kind === 'judgment'), 'held in-flight judgment');
  const before = await fixture.request(`${context.base}/tasks${context.q}`);
  const task = before.tasks.find(item => item.status === 'running');
  assert(task, 'a persisted production task is actually running');
  const activeAttempt = task.attempts.find(item => item.status === 'running');
  assert(activeAttempt);
  const server = fixture.serverProcess;
  const exited = once(server, 'exit');
  // Windows 的 SIGTERM 等价于 TerminateProcess，应用没有机会落账；改走公开的优雅退出接口，
  // 仍然验证「服务退出前先把在途尝试结束为 interrupted」。POSIX 继续验证真实信号。
  if (process.platform === 'win32') {
    const shutdown = await fetch(`${fixture.origin}/api/shutdown`, { method: 'POST' });
    assert(shutdown.ok, await shutdown.clone().text());
    assert.equal((await shutdown.json()).stopped, true);
  } else {
    server.kill('SIGTERM');
  }
  const [code, signal] = await exited;
  const exitAt = Date.now();
  await new Promise(resolve => setTimeout(resolve, 300));
  await fixture.start();
  const restored = await fixture.request(`/api/live-mixcut/tasks/${task.id}${context.q}`);
  const prior = restored.attempts.find(item => item.id === activeAttempt.id);
  Object.assign(report, { generation, taskId: task.id, code, signal, exitAt, priorAttempt: prior, restartedAttempts: restored.attempts });
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal(prior.status, 'interrupted');
  assert(Date.parse(prior.finishedAt) <= exitAt, 'in-flight work must settle before service exit, rather than only during next boot');
  fixture.controls.holdJudgment = false;
  fixture.controls.release();
  const ready = await poll(async () => {
    const workspace = await fixture.request(`${context.base}/workspace${context.q}`);
    if (workspace.formulaGeneration?.needsAttention) throw new Error(JSON.stringify(workspace.formulaGeneration));
    return workspace.formulaGeneration?.ready === 1 ? workspace : null;
  }, 'interrupted production recovers', 60_000);
  const after = await fixture.request(`/api/live-mixcut/tasks/${task.id}${context.q}`);
  assert.equal(after.status, 'succeeded');
  assert.equal(after.attemptCount, 2, 'one interrupted attempt resumes as one successful attempt');
  assert.equal(ready.cards.length, 1);
  Object.assign(report, { recovered: true, after, planId: ready.cards[0].planId });
  console.log('PASS signal shutdown settles in-flight task before exit and recovers without duplicate outputs');
} finally {
  fs.writeFileSync(path.join(fixture.evidence, 'report.json'), JSON.stringify(report, null, 2));
  await fixture.close();
}
