/**
 * 工单 01 · 合成确定性重放/评估与观测覆盖测试。
 *
 * 只读取合成夹具与纯计算生产模块；不碰数据库、真实媒体、真实路径或任何网络。
 */
import assert from 'node:assert/strict';
import {
  MIXCUT_SYNTHETIC_CASES,
  recoverabilityInventory,
} from '../experiments/mixcut-01-replay/fixtures.ts';
import {
  MIXCUT_BASELINE_STAGES,
  MixcutInstrumentation,
} from '../experiments/mixcut-01-replay/instrumentation.ts';
import {
  replaySyntheticCase,
  replaySyntheticSuite,
} from '../experiments/mixcut-01-replay/replay.ts';

// ── 夹具：仓库只含合成事实与相对时间，PS838 必须标为不可还原 ─────────────
assert.ok(MIXCUT_SYNTHETIC_CASES.length >= 6, '至少覆盖绘本取放、收纳前后、方向回归、人工绑定、无候选、部分失败');
const serialized = JSON.stringify(MIXCUT_SYNTHETIC_CASES);
for (const forbidden of ['I:\\\\LiveMixcutData', 'C:\\\\Users', 'workspace.db', 'IMG_', '/Users/']) {
  assert.equal(serialized.includes(forbidden), false, `夹具不能包含真实路径或真实媒体标识：${forbidden}`);
}
const families = new Set(MIXCUT_SYNTHETIC_CASES.map(item => item.provenance.family));
for (const family of ['XQ15A', 'RC005', 'PS838', 'synthetic']) assert.ok(families.has(family as never), `缺少 ${family} 夹具`);
const inventory = recoverabilityInventory();
const ps838 = inventory.filter(item => item.family === 'PS838');
assert.ok(ps838.length > 0 && ps838.every(item => item.recoverability === 'unrecoverable'),
  'PS838 无关联逐句配镜记录，必须标为不可还原');
assert.ok(inventory.filter(item => item.family !== 'PS838').every(item => item.recoverability === 'replayable'));
assert.ok(MIXCUT_SYNTHETIC_CASES.some(item => item.id === 'manual-binding-invalid' && item.manualRules?.fixed?.length),
  '覆盖人工绑定');
assert.ok(MIXCUT_SYNTHETIC_CASES.some(item => item.expected.statuses.includes('no_candidate')), '覆盖无候选');
assert.ok(MIXCUT_SYNTHETIC_CASES.some(item => item.modelFailure), '覆盖部分模型失败/重试');

// ── 重放套件：所有断言通过，且含缺口、重试与不可还原清单 ─────────────────
const first = replaySyntheticSuite(MIXCUT_SYNTHETIC_CASES);
assert.deepEqual(first.failures, [], `重放断言失败：${JSON.stringify(first.failures)}`);
assert.equal(first.totals.cases, MIXCUT_SYNTHETIC_CASES.length);
assert.equal(first.totals.unrecoverable, ps838.length);
assert.equal(first.totals.replayable, first.totals.cases - first.totals.unrecoverable);
assert.ok(first.totals.assertions > 0, '重放必须实际评估夹具断言');
assert.equal(first.totals.assertionsPassed, first.totals.assertions, '通过数应与总断言数一致');
assert.equal(first.unrecoverable.map(item => item.family).every(family => family === 'PS838'), true);
assert.ok(first.totals.gaps >= 2, '应包含无候选与部分失败两类缺口');
assert.ok(first.totals.retries >= 1, '部分模型失败应产生一次重试');
assert.ok(first.totals.modelCalls >= MIXCUT_SYNTHETIC_CASES.length);
assert.deepEqual(
  first.cases.find(item => item.caseId === 'xq15a-book-put')?.lineCodes,
  ['M84', 'M85', 'M85'],
  '改前基线：放书句错选 M85，取书句用 M85（反向动作纠正由工单 02 处理）',
);
assert.deepEqual(
  first.cases.find(item => item.caseId === 'rc005-storage-before-after')?.lineCodes,
  ['M16', 'M36'],
  '收纳前后按本句证据选镜，不因避重颠倒',
);
assert.deepEqual(
  first.cases.find(item => item.caseId === 'ps838-magazine-direction')?.lineCodes,
  ['M28', 'M29'],
  '改前基线：未校验 moment 方向而错选（方向纠正由工单 02 处理）',
);
assert.deepEqual(
  first.cases.find(item => item.caseId === 'manual-binding-invalid')?.lineCodes,
  [null, 'M12'],
  '人工指定原片失效时保留缺口',
);
const gapCase = first.cases.find(item => item.caseId === 'no-candidate-gap')!;
assert.deepEqual(gapCase.gaps.map(gap => [gap.lineIndex, gap.status]), [[1, 'no_candidate']]);
assert.equal(gapCase.clips.some(clip => clip.logicalCode === 'M12'), false, '缺口句不拿无关全景填空');
const retryCase = first.cases.find(item => item.caseId === 'partial-model-failure')!;
assert.equal(retryCase.modelRetries, 1);
assert.equal(retryCase.modelFailures, 1);
assert.deepEqual(retryCase.lineCodes, ['M24', null]);

// ── 同输入固定模型返回重复运行：主镜、补镜、缺镜及原因一致 ─────────────────
const second = replaySyntheticSuite(MIXCUT_SYNTHETIC_CASES);
assert.equal(first.deterministicHash, second.deterministicHash, '套件重复运行哈希必须一致');
assert.deepEqual(
  first.cases.map(item => ({
    caseId: item.caseId, lineCodes: item.lineCodes, statuses: item.statuses,
    clips: item.clips, gaps: item.gaps, validationProblems: item.validationProblems,
  })),
  second.cases.map(item => ({
    caseId: item.caseId, lineCodes: item.lineCodes, statuses: item.statuses,
    clips: item.clips, gaps: item.gaps, validationProblems: item.validationProblems,
  })),
  '主镜、补镜、缺镜及原因在重复运行下一致',
);
for (const replayCase of first.cases) {
  assert.equal(replayCase.deterministicHash, second.cases.find(item => item.caseId === replayCase.caseId)?.deterministicHash,
    `${replayCase.caseId} 单例哈希必须一致`);
  assert.deepEqual(replayCase.validationProblems, [], `${replayCase.caseId} 排片校验必须零问题`);
}

// ── 观测：十个阶段可记录，机器耗时与人工等待分开 ─────────────────────────
assert.equal(MIXCUT_BASELINE_STAGES.length, 12);
for (const required of [
  'material_observation', 'evidence_recheck', 'selling_point_extract', 'selling_point_review',
  'copywriting', 'line_matching', 'narration', 'scheduling', 'first_reviewable',
  'all_reviewable', 'export',
]) assert.ok(MIXCUT_BASELINE_STAGES.includes(required as never), `缺少观测阶段 ${required}`);

let clock = 0;
const instrumentation = new MixcutInstrumentation({ now: () => clock, wallClock: () => new Date('2026-12-17T00:00:00.000Z') });
const measured = instrumentation.measure('material_observation', () => { clock += 12.5; return 'ok'; }, {
  calls: 2, cacheHits: 1, retries: 1, failures: 0, costYuan: 0.0025,
});
assert.equal(measured, 'ok');
await instrumentation.measureAsync('narration', async () => { clock += 30; return 'audio'; }, {
  calls: 1, cacheHits: 0, retries: 0, costYuan: 0.01,
});
instrumentation.addHumanWait('first_reviewable', 4_500);
instrumentation.markFirstReviewable(new Date('2026-12-17T00:00:00.000Z'));
instrumentation.markAllReviewable(new Date('2026-12-17T00:00:05.000Z'));
instrumentation.markExported(new Date('2026-12-17T00:00:08.000Z'));
const snapshot = instrumentation.snapshot();
assert.equal(snapshot.stages.length, 2);
assert.equal(snapshot.totals.machineMs, 42.5);
assert.equal(snapshot.totals.humanWaitMs, 4_500, '人工等待不能并入机器耗时');
assert.equal(snapshot.totals.calls, 3);
assert.equal(snapshot.totals.cacheHits, 1);
assert.equal(snapshot.totals.retries, 1);
assert.equal(snapshot.totals.costYuan, 0.0125);
assert.deepEqual(snapshot.timestamps, {
  startedAt: '2026-12-17T00:00:00.000Z',
  firstReviewableAt: '2026-12-17T00:00:00.000Z',
  allReviewableAt: '2026-12-17T00:00:05.000Z',
  exportedAt: '2026-12-17T00:00:08.000Z',
});

// 重放结果自带观测快照与耗时（只记录真实离线计算耗时，不编造金额/调用）。
for (const replayCase of first.cases) {
  assert.equal(replayCase.instrumentation.version, 'mixcut-01-instrumentation/1');
  assert.ok(replayCase.instrumentation.stages.some(stage => stage.stage === 'line_matching'));
  assert.ok(replayCase.instrumentation.stages.some(stage => stage.stage === 'scheduling'));
  assert.ok(replayCase.elapsedMs >= 0);
}

// 单例重放（供外部工具/后续 06 回归直接调用）。
const single = replaySyntheticCase(MIXCUT_SYNTHETIC_CASES[0]!);
assert.deepEqual(single.lineCodes, ['M84', 'M85', 'M85']);

console.log(
  `mixcut-01 replay: ${first.totals.cases} cases (${first.totals.replayable} replayable, `
  + `${first.totals.unrecoverable} unrecoverable), ${first.totals.assertions} assertions, `
  + `${first.totals.gaps} gaps, ${first.totals.retries} retries; hash=${first.deterministicHash.slice(0, 12)}`,
);
