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
  EDITORIAL_RULES_VERSION, judgeEvidence, buildTakePolicy, verifyActualClip, readLineNeed, inferLineNeed,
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
  assert.equal(judgeEvidence(putNeed, { ...put, location: null }).decision, 'uncertain');
  assert.equal(judgeEvidence(putNeed, { ...put, action: '未放下' }).decision, 'rejected');
  assert.equal(judgeEvidence(putNeed, { ...put, endUs: 4_200_000 }).decision, 'rejected');
  assert.equal(judgeEvidence(putNeed, { ...put, observedFromUs: 3_000_000, startUs: 3_010_000,
    doneUs: 3_020_000, evidenceTimesUs: [3_010_000, 3_020_000], endUs: 3_520_000 }).decision, 'rejected');
  assert.equal(judgeEvidence(inferLineNeed('放下书'), take).decision, 'rejected');
  assert.equal(judgeEvidence(inferLineNeed('先把书放下，有娃的赶紧冲'), put).decision, 'eligible');
  for (const text of ['不用放下书', '放下书吗？', '如果把书放下', '床头还能放绘本']) {
    assert.equal(inferLineNeed(text).explicit, false);
  }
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
  assert.equal(judgeEvidence(cornerNeed, { ...corner, evidenceTimesUs: [100_000] }).decision, 'uncertain');
  assert.notEqual(judgeEvidence(cornerNeed, { ...corner, afterStates: ['没有堆在角落'] }).decision, 'eligible');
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
  assert.equal(judgeEvidence(readNeed, { ...reading, kind: 'state', action: null }).decision, 'uncertain');
  assert.equal(judgeEvidence(readNeed, { ...reading, action: null }).decision, 'uncertain');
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
  // explicit:true 的 transition/state/continuous 缺 action 且缺 afterStates：不完整需求必须拒绝解析，
  // 不能回一个 explicit:true 的 need 让 judgeEvidence 对任意转换都判 eligible。
  for (const kind of ['transition', 'state', 'continuous'] as const) {
    assert.equal(readLineNeed({ kind, explicit: true, subject: '书', beforeStates: ['在床头'] }), null,
      `${kind} 明说需要证明却无动作/目标状态，属不完整需求`);
    assert.equal(readLineNeed({ kind, explicit: true, subject: '书', afterStates: ['   '] }), null,
      `${kind} 空白 afterStates 不算目标状态`);
    assert.equal(readLineNeed({ kind, explicit: false, subject: '书' })?.kind, kind,
      `${kind} explicit:false 不要求画面证明，可省略动作核心`);
    assert.equal(readLineNeed({ kind, explicit: true, subject: '书', afterStates: ['已立稳'] })?.kind, kind,
      `${kind} 只给 afterStates 也构成可核验诉求`);
  }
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
  assert.deepEqual(built.requiredEvidenceUs, [{ inUs: 3_000_000, outUs: 5_000_000 }]);
  assert.equal(verifyActualClip(built, { inUs: 3_000_000, outUs: 4_500_000 }, 'primary').ok, false,
    '出点排他，不能在做完那一帧切走');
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

// 6. 视觉返回解析与代理时间映回原片：旧 action 不受影响；多事实时间转成原片微秒。
{
  const { readVideoActionFactsFromResponse } = await import('../lib/media-core/adapters/video-analysis.ts');
  const { originalObservation } = await import('../lib/live-mixcut/formula/analysis-clock.ts');
  const frames = [{ index: 1, timeUs: 0 }, { index: 2, timeUs: 500_000 }, { index: 3, timeUs: 1_000_000 },
    { index: 4, timeUs: 1_500_000 }];
  const rawActions = [
    { kind: 'discrete', subject: '书', location: '床头', action: '放下', beforeStates: ['书在手里'],
      afterStates: ['书已放稳'], startFrame: 2, doneFrame: 3, observedFromFrame: 1, endFrame: 4,
      evidenceFrames: [2, 3], uncertainReasons: [] },
    { kind: 'state', subject: '被子', location: '角落', action: null, beforeStates: [], afterStates: ['堆在角落'],
      startFrame: 1, doneFrame: null, observedFromFrame: 1, endFrame: 4,
      evidenceFrames: [1, 4], uncertainReasons: ['边缘被遮挡'] },
  ];
  const evidence = readVideoActionFactsFromResponse(rawActions, frames, 2_000_000,
    { providerId: 'fixture', model: 'fixture-vision' })!;
  assert.equal(evidence.version, 'video-action-evidence/1');
  assert.equal(evidence.facts.length, 2);
  assert.deepEqual([evidence.facts[0].startUs, evidence.facts[0].doneUs, evidence.facts[0].endUs], [500_000, 1_000_000, 2_000_000]);
  assert.deepEqual(evidence.facts[0].evidenceTimesUs, [500_000, 1_000_000]);
  assert.equal(evidence.facts[1].doneUs, null, '稳定状态无完成点');
  assert.deepEqual(evidence.facts[1].uncertainReasons, ['边缘被遮挡']);
  assert.equal(readVideoActionFactsFromResponse(undefined, frames, 2_000_000), null, '旧分析没有 actions 不生成已验证事实');

  // 代理观察（1 秒对应原片 2 秒）映回原片微秒，不把代理时间写进事实。
  const proxyObserved = {
    summary: '', sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [], usableRanges: [], scenes: [],
    actionEvidence: evidence,
  } as never;
  const mapped = originalObservation(proxyObserved, {
    toOriginal: (timeUs: number) => timeUs * 2,
    timing: { sourceStartUs: 0, durationUs: 4_000_000 },
  } as never) as { actionEvidence?: VideoActionEvidence };
  assert.deepEqual([mapped.actionEvidence!.facts[0].startUs, mapped.actionEvidence!.facts[0].doneUs,
    mapped.actionEvidence!.facts[0].endUs], [1_000_000, 2_000_000, 4_000_000]);
  assert.deepEqual(mapped.actionEvidence!.facts[0].evidenceTimesUs, [1_000_000, 2_000_000]);
  assert.deepEqual(mapped.actionEvidence!.facts[1].evidenceTimesUs, [0, 3_000_000]);
}

// 7. 新规则指纹/候选短 ID：绑定+事实+时段+版本全部进入身份；同输入稳定，换模型/换事实/换绑定不命中。
{
  const { buildFormulaLineIssuedCandidates, formulaLineCandidateManifestFingerprint,
    formulaLineMatchingFingerprintV2 } = await import('../lib/live-mixcut/formula/line-matching.ts');
  const fact = (doneUs: number): VideoActionFact => ({
    id: 'put-1', kind: 'transition', subject: '书', location: '床头', action: '放下',
    beforeStates: ['书在手里'], afterStates: ['书已放稳'], startUs: 100_000, doneUs,
    observedFromUs: 0, endUs: 1_900_000, evidenceTimesUs: [100_000, doneUs], uncertainReasons: [],
  });
  const material = (bindingId: string, doneUs: number) => ({
    code: 'M85', assetId: 'asset-a', contentFingerprint: 'fp-a', sourceName: 'M85_近景.mp4',
    bindingId, disabled: false, excluded: false, available: true, description: '', sellingPoints: [],
    actionLabels: [], action: null, usableInUs: 0, usableOutUs: 4_000_000, durationUs: 4_000_000,
    platforms: ['抖音'], voiceOver: false, plannedLine: null, speech: null, wide: false,
    wideExperience: false, folders: [], group: null, actionKind: null,
    actionEvidence: evidence([fact(doneUs)]),
  }) as never;
  const script = { scriptNumber: '1', platform: '抖音' as const, voiceMode: 'mixed' as const,
    lines: [{ lineIndex: 0, text: '床头放书', paragraph: 'selling_point' }] };
  const fingerprint = (input: ReturnType<typeof material>, model: { id: string; model: string } | null) => {
    const manifest = formulaLineCandidateManifestFingerprint(buildFormulaLineIssuedCandidates([input]));
    return { manifest, fp: formulaLineMatchingFingerprintV2({ script, materials: [input], fixedAssets: [],
      primaryAssets: [], model, manifestFingerprint: manifest }) };
  };
  const base = fingerprint(material('bind-1', 1_000_000), { id: 'fixture', model: 'fixture-line-match' });
  assert.equal(fingerprint(material('bind-1', 1_000_000), { id: 'fixture', model: 'fixture-line-match' }).fp, base.fp);
  const otherModel = fingerprint(material('bind-1', 1_000_000), { id: 'fixture', model: 'another-model' });
  assert.notEqual(otherModel.fp, base.fp);
  const otherBinding = fingerprint(material('bind-2', 1_000_000), { id: 'fixture', model: 'fixture-line-match' });
  assert.notEqual(otherBinding.fp, base.fp, '不同绑定即使同 asset/编号也各有候选身份');
  const otherFact = fingerprint(material('bind-1', 1_500_000), { id: 'fixture', model: 'fixture-line-match' });
  assert.notEqual(otherFact.manifest, base.manifest, '事实时段变化后候选短 ID/清单指纹变化');
  assert.notEqual(otherFact.fp, base.fp);
  const issued = buildFormulaLineIssuedCandidates([material('bind-1', 1_000_000) as never]);
  assert.match(issued[0].candidateId, /^cand_[0-9a-f]{16}$/);
}

console.log('动作/状态证据与纯计算候选资格通过');
