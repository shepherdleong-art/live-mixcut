/**
 * 02 工单：版本化动作/状态证据与纯计算候选资格。
 *
 * 只测公共纯接口：证据解析与时间校验、整句独立需求的三态判定、
 * TakePolicy 构建与实际取段复验。不调模型、不读库。
 */
import assert from 'node:assert/strict';
import {
  VIDEO_ACTION_EVIDENCE_VERSION, readVideoActionEvidence, validateVideoActionEvidence,
  type VideoActionEvidence, type VideoActionFact,
} from '../lib/media-core/action-evidence.ts';
import {
  EDITORIAL_RULES_VERSION, judgeEvidence, buildTakePolicy, verifyActualClip, readLineNeed,
  type LineNeed, type TakePolicy,
} from '../lib/live-mixcut/editorial/action-state-policy.ts';

const US = 1_000_000;
const VERSION = 'video-action-evidence/1';

function fact(overrides: Partial<VideoActionFact> & Pick<VideoActionFact, 'id' | 'kind' | 'subject'>): VideoActionFact {
  return {
    location: null, action: null, beforeStates: [], afterStates: [],
    startUs: null, doneUs: null, observedFromUs: 0, endUs: 6 * US,
    evidenceTimesUs: [], uncertainReasons: [], ...overrides,
  };
}
function evidence(facts: VideoActionFact[]): VideoActionEvidence {
  return { version: VIDEO_ACTION_EVIDENCE_VERSION, method: 'fixture-vision/1', facts };
}
function need(overrides: Partial<LineNeed>): LineNeed {
  return readLineNeed({ kind: 'display', explicit: false, ...overrides })!;
}

// 1. 版本化事实：同片多动作、稳定状态无完成点、连续动作无完成点、不确定原因原样保留。
{
  const take = fact({ id: 'f-take', kind: 'transition', subject: '书', location: '床头', action: '取书',
    beforeStates: ['书在床头'], afterStates: ['书在手里'], startUs: 100_000, doneUs: 1_200_000, endUs: 3_000_000,
    observedFromUs: 0, evidenceTimesUs: [100_000, 1_200_000], uncertainReasons: [] });
  const put = fact({ id: 'f-put', kind: 'transition', subject: '书', location: '床头', action: '放下',
    beforeStates: ['书在手里'], afterStates: ['书已放稳在床头'], startUs: 3_100_000, doneUs: 4_300_000, endUs: 6_000_000,
    observedFromUs: 3_000_000, evidenceTimesUs: [3_100_000, 4_300_000], uncertainReasons: [] });
  const stable = fact({ id: 'f-stable', kind: 'state', subject: '被子', location: '角落',
    afterStates: ['堆在角落'], observedFromUs: 500_000, endUs: 5_000_000, evidenceTimesUs: [500_000, 5_000_000] });
  const continuous = fact({ id: 'f-read', kind: 'continuous', subject: '模特', action: '靠着看书',
    afterStates: ['靠着看书'], observedFromUs: 200_000, endUs: 2_500_000, evidenceTimesUs: [200_000, 2_500_000] });
  const unsure = fact({ id: 'f-unsure', kind: 'transition', subject: '书', action: '放下', doneUs: 1_500_000,
    observedFromUs: 0, endUs: 2_000_000, evidenceTimesUs: [], uncertainReasons: ['完成后被遮挡'] });
  const parsed = readVideoActionEvidence(evidence([take, put, stable, continuous, unsure]), 6 * US)!;
  assert.equal(parsed.version, VIDEO_ACTION_EVIDENCE_VERSION);
  assert.equal(parsed.version, VERSION);
  assert.deepEqual(parsed.facts.map(item => item.id), ['f-take', 'f-put', 'f-stable', 'f-read', 'f-unsure']);
  assert.deepEqual(parsed.facts[4].uncertainReasons, ['完成后被遮挡']);
  assert.equal(parsed.facts[2].doneUs, null, '稳定状态允许没有完成点');
  assert.equal(parsed.facts[3].doneUs, null, '连续展示允许没有完成点');
  assert.deepEqual(validateVideoActionEvidence(parsed, 6 * US), []);
  // 旧单 action 不是版本化事实：缺失/未知版本不能被猜成已验证。
  assert.equal(readVideoActionEvidence({ version: 'video-action-evidence/0', facts: [take] }, 6 * US), null);
  assert.equal(readVideoActionEvidence({ action: { startUs: 0, doneUs: 1_000_000 } }, 6 * US), null);
  // 越界/乱序/缺失证据点：不能凭猜通过，规范成不确定事实或拒绝。
  const bad = readVideoActionEvidence(evidence([
    fact({ id: 'bad-num', kind: 'transition', subject: '书', startUs: -1, doneUs: 1_000_000, evidenceTimesUs: [-1, 1_000_000] }),
    fact({ id: 'bad-order', kind: 'transition', subject: '书', startUs: 2_000_000, doneUs: 1_000_000, evidenceTimesUs: [2_000_000, 1_000_000] }),
    fact({ id: 'bad-long', kind: 'transition', subject: '书', doneUs: 9_000_000, endUs: 9_000_000, evidenceTimesUs: [1, 2] }),
    fact({ id: 'bad-no-evidence', kind: 'transition', subject: '书', startUs: 1, doneUs: 1_000_000, evidenceTimesUs: [] }),
  ]), 6 * US)!;
  assert.equal(bad.facts.length, 4);
  for (const item of bad.facts) {
    assert.ok(item.uncertainReasons.length > 0, `${item.id} 的时间问题必须变成不确定原因`);
    assert.equal(judgeEvidence(need({ kind: 'transition', explicit: true, subject: '书', action: '放下' }), item).decision, 'uncertain');
  }
}

// 2. 整句独立需求：明说放书只认放；同片取书高分被拒绝，低分放书仍选它。
{
  const take = fact({ id: 'f-take', kind: 'transition', subject: '书', action: '取书', location: '床头',
    beforeStates: ['书在床头'], afterStates: ['书在手里'], startUs: 100_000, doneUs: 1_000_000, endUs: 2_500_000,
    observedFromUs: 0, evidenceTimesUs: [100_000, 1_000_000] });
  const put = fact({ id: 'f-put', kind: 'transition', subject: '书', action: '放下', location: '床头',
    beforeStates: ['书在手里'], afterStates: ['书在床头'], startUs: 3_100_000, doneUs: 4_000_000, endUs: 5_500_000,
    observedFromUs: 3_000_000, evidenceTimesUs: [3_100_000, 4_000_000] });
  const putNeed = need({ kind: 'transition', explicit: true, subject: '书', action: '放下', location: '床头' });
  const takeVerdict = judgeEvidence(putNeed, take, { inUs: 0, outUs: 6 * US });
  assert.equal(takeVerdict.decision, 'rejected');
  assert.equal(takeVerdict.reasonCode, 'direction_conflict');
  const putVerdict = judgeEvidence(putNeed, put, { inUs: 0, outUs: 6 * US });
  assert.equal(putVerdict.decision, 'eligible');
  assert.deepEqual(putVerdict.matchedFactIds, ['f-put']);
  // 需求不因候选改变：取书句不能用放书候选顶替。
  const takeNeed = need({ kind: 'transition', explicit: true, subject: '书', action: '取书', location: '床头' });
  assert.equal(judgeEvidence(takeNeed, take).decision, 'eligible');
  assert.equal(judgeEvidence(takeNeed, put).decision, 'rejected');
  // 明确动作缺证据 -> uncertain，不是 eligible。
  assert.equal(judgeEvidence(putNeed, null).decision, 'uncertain');
  assert.equal(judgeEvidence(putNeed, []).decision, 'uncertain');
  const continuous = fact({ id: 'f-cont', kind: 'continuous', subject: '模特', action: '倚靠',
    afterStates: ['靠着'], observedFromUs: 0, endUs: 2 * US, evidenceTimesUs: [0, 2 * US] });
  assert.equal(judgeEvidence(need({ kind: 'transition', explicit: true, subject: '模特', action: '坐下' }), continuous).decision, 'uncertain');
  // 明确不确定原因必须保持 uncertain 并保留原因。
  const unsurePut = { ...put, uncertainReasons: ['完成点被遮挡'] };
  const unsure = judgeEvidence(putNeed, unsurePut);
  assert.equal(unsure.decision, 'uncertain');
  assert.match(String(unsure.reason), /遮挡/);
}

// 3. 稳定状态/位置：角落堆放不能被已收进床箱的候选承担；已放稳可由稳定窗或完成后的安全窗承担。
{
  const corner = fact({ id: 'f-corner', kind: 'state', subject: '被子', location: '角落',
    afterStates: ['堆在角落'], observedFromUs: 500_000, endUs: 5_000_000, evidenceTimesUs: [500_000, 5_000_000] });
  const inChest = fact({ id: 'f-chest', kind: 'state', subject: '被子', location: '床箱内',
    afterStates: ['收进床箱'], observedFromUs: 500_000, endUs: 5_000_000, evidenceTimesUs: [500_000, 5_000_000] });
  const cornerNeed = need({ kind: 'state', explicit: true, subject: '被子', location: '角落', afterStates: ['堆在角落'] });
  assert.equal(judgeEvidence(cornerNeed, corner).decision, 'eligible');
  assert.equal(judgeEvidence(cornerNeed, inChest).decision, 'rejected');
  const packedNeed = need({ kind: 'state', explicit: true, subject: '被子', location: '床箱内', afterStates: ['收进床箱'] });
  assert.equal(judgeEvidence(packedNeed, corner).decision, 'rejected');
  assert.equal(judgeEvidence(packedNeed, inChest).decision, 'eligible');
  // 完成后的状态延续窗可用于“已放稳”，且 required/allowed 都在完成之后。
  const put = fact({ id: 'f-put', kind: 'transition', subject: '书', action: '放下', location: '床头',
    beforeStates: ['书在手里'], afterStates: ['已立稳'], startUs: 500_000, doneUs: 1_500_000, endUs: 4_000_000,
    observedFromUs: 400_000, evidenceTimesUs: [500_000, 1_500_000, 2_500_000] });
  const stableNeed = need({ kind: 'state', explicit: true, subject: '书', location: '床头', afterStates: ['已立稳'] });
  const stableJudge = judgeEvidence(stableNeed, put);
  assert.equal(stableJudge.decision, 'eligible');
  const policy = buildTakePolicy({ candidateId: 'c-put', bindingId: 'b1', fact: put, facts: [], need: stableNeed,
    usableInUs: 0, usableOutUs: 5 * US })!;
  assert.deepEqual(policy.allowedWindowsUs, [{ inUs: 1_500_000, outUs: 4_000_000 }]);
  assert.equal(verifyActualClip(policy, { inUs: 1_500_000, outUs: 3_000_000 }, 'primary').ok, true);
  assert.equal(verifyActualClip(policy, { inUs: 400_000, outUs: 1_500_000 }, 'primary').ok, false, '放之前的取书画面不能当已放稳');
}

// 4. 连续展示 / 普通展示 / 否定疑问引导语不强求动作。
{
  const reading = fact({ id: 'f-read', kind: 'continuous', subject: '模特', action: '靠着看书',
    afterStates: ['靠着看书'], observedFromUs: 200_000, endUs: 2_500_000, evidenceTimesUs: [200_000, 2_500_000] });
  const readNeed = need({ kind: 'continuous', explicit: true, subject: '模特', action: '靠着看书' });
  assert.equal(judgeEvidence(readNeed, reading).decision, 'eligible');
  assert.equal(judgeEvidence(need({ kind: 'transition', explicit: true, subject: '模特', action: '躺下' }), reading).decision, 'uncertain');
  for (const text of ['床边还能放东西吗？', '不用真的放上去', '有娃的赶紧冲', '收到货自己试试']) {
    const inferred = readLineNeed({ kind: 'discourse', explicit: false, quote: text })!;
    assert.equal(inferred.explicit, false);
    assert.equal(judgeEvidence(inferred, null, { inUs: 0, outUs: 2 * US }).decision, 'eligible', text);
    const noFacts = buildTakePolicy({ candidateId: `c-${text}`, bindingId: 'b', fact: null, facts: [], need: inferred,
      usableInUs: 100_000, usableOutUs: 1_900_000 })!;
    assert.deepEqual(noFacts.allowedWindowsUs, [{ inUs: 100_000, outUs: 1_900_000 }]);
    assert.deepEqual(noFacts.requiredEvidenceUs, []);
    assert.equal(verifyActualClip(noFacts, { inUs: 100_000, outUs: 1_500_000 }, 'primary').ok, true);
  }
  // 旧候选字段不会污染独立需求：解析需要完整结构化 need。
  assert.equal(readLineNeed({ subject: '书', action: '拿书' }), null, '旧自由文本候选不能当独立需求');
  assert.equal(readLineNeed({ kind: 'transition', explicit: true, subject: '书', action: '放下' })?.kind, 'transition');
}

// 5. TakePolicy 与实际区间复验：主镜覆盖证据与完成锚点，补镜只允许安全窗，禁入反向事实。
{
  const take = fact({ id: 'f-take', kind: 'transition', subject: '书', action: '取书', location: '床头',
    beforeStates: ['书在床头'], afterStates: ['书在手里'], startUs: 100_000, doneUs: 1_000_000, endUs: 2_900_000,
    observedFromUs: 0, evidenceTimesUs: [100_000, 1_000_000] });
  const put = fact({ id: 'f-put', kind: 'transition', subject: '书', action: '放下', location: '床头',
    beforeStates: ['书在手里'], afterStates: ['已立稳'], startUs: 3_000_000, doneUs: 4_500_000, endUs: 5_900_000,
    observedFromUs: 2_900_000, evidenceTimesUs: [3_000_000, 4_500_000] });
  const putNeed = need({ kind: 'transition', explicit: true, subject: '书', action: '放下', location: '床头' });
  const verdict = judgeEvidence(putNeed, put, { inUs: 1_000_000, outUs: 6_000_000 });
  assert.equal(verdict.decision, 'eligible');
  const built = buildTakePolicy({ candidateId: 'cand-put', bindingId: 'bind-1', fact: put, facts: [take, put],
    need: putNeed, usableInUs: 1_000_000, usableOutUs: 6_000_000 })!;
  assert.equal(built.version, 'take-policy/1');
  assert.deepEqual(built.requiredEvidenceUs, [{ inUs: 3_000_000, outUs: 4_500_000 }]);
  assert.deepEqual(built.allowedWindowsUs, [{ inUs: 2_900_000, outUs: 5_900_000 }]);
  assert.deepEqual(built.forbiddenUs, [{ inUs: 1_000_000, outUs: 2_900_000 }]);
  assert.equal(verifyActualClip(built, { inUs: 3_000_000, outUs: 5_000_000 }, 'primary').ok, true);
  assert.equal(verifyActualClip(built, { inUs: 2_500_000, outUs: 4_600_000 }, 'primary').ok, false, '主镜带入前段取书');
  const codes = verifyActualClip(built, { inUs: 3_000_000, outUs: 4_200_000 }, 'primary');
  assert.equal(codes.ok, false);
  assert.ok(codes.violations.some(item => item.code === 'missing_required_evidence'), '未覆盖完成锚点必须报出');
  assert.equal(verifyActualClip(built, { inUs: 4_500_000, outUs: 5_900_000 }, 'continuation').ok, true);
  assert.equal(verifyActualClip(built, { inUs: 4_500_000, outUs: 6_000_000 }, 'continuation').ok, false);
  assert.equal(verifyActualClip(built, { inUs: 1_500_000, outUs: 2_500_000 }, 'continuation').ok, false);
  // 证据在可用/冻结有效片段之外：不诚实判合格。
  const outside = judgeEvidence(putNeed, put, { inUs: 1_000_000, outUs: 4_000_000 });
  assert.equal(outside.decision, 'rejected');
  assert.equal(buildTakePolicy({ candidateId: 'c', bindingId: 'b', fact: put, facts: [take], need: putNeed,
    usableInUs: 1_000_000, usableOutUs: 3_000_000 }), null);
  // 规则版本值可被显式检查；旧请求不传时不是这个版本。
  assert.equal(EDITORIAL_RULES_VERSION, 'action-state-evidence/1');
  const reused: TakePolicy = built;
  assert.equal(reused.candidateId, 'cand-put');
}

console.log('动作/状态证据与纯计算候选资格通过');
