/**
 * 04 切点规划纯计算测试：真实词级时间 + 动作/状态事实 -> 合格源窗，不读写库/不碰真实媒体。
 */
import assert from 'node:assert/strict';
import {
  CUT_FIT_VERSION, cutAnchorOf, planCutFit,
  type CutFitShotInput, type NarrationTake, type PlanCutFitInput, type SchedulingFile, type SchedulingLineTake,
  type SchedulingWord,
} from '../lib/live-mixcut/scheduling/index.ts';
import { verifyActualClip, type TakePolicy } from '../lib/live-mixcut/editorial/action-state-policy.ts';

const US = 1_000_000;
const FPS = 25;

function wordsOf(text: string, startUs: number, endUs: number): SchedulingWord[] {
  const pieces = [...text];
  const step = (endUs - startUs) / Math.max(1, pieces.length);
  return pieces.map((piece, index) => ({
    text: piece, startUs: Math.round(startUs + index * step), endUs: Math.round(startUs + (index + 1) * step),
  }));
}

function narration(lineIndex: number, text: string, seconds: number): NarrationTake {
  const durationUs = Math.round(seconds * US);
  return { lineIndex, text, durationUs, words: wordsOf(text, 0, durationUs) };
}

function file(assetId: string, options: {
  duration?: number; in?: number; out?: number; matchRange?: [number, number] | null;
  action?: { start: number; done: number | null; end: number; seen?: boolean } | null;
  policy?: TakePolicy | null; candidateId?: string;
  actionEvidence?: SchedulingFile['actionEvidence'];
} = {}): SchedulingFile {
  return {
    assetId, contentFingerprint: `fp-${assetId}`, fileName: `${assetId}.mp4`, logicalCode: assetId,
    durationUs: Math.round((options.duration ?? 10) * US),
    usableInUs: Math.round((options.in ?? 0) * US), usableOutUs: Math.round((options.out ?? options.duration ?? 10) * US),
    hardRange: { inUs: Math.round((options.in ?? 0) * US), outUs: Math.round((options.out ?? options.duration ?? 10) * US) },
    speech: null,
    ...(options.actionEvidence ? { actionEvidence: options.actionEvidence } : {}),
    ...(options.action === undefined ? {} : { action: options.action === null ? null : {
      startUs: Math.round(options.action.start * US),
      doneUs: options.action.done === null ? null : Math.round(options.action.done * US),
      endUs: Math.round(options.action.end * US), seen: options.action.seen ?? true,
    } }),
    ...(options.matchRange === undefined ? {} : { matchRange: options.matchRange
      ? { inUs: Math.round(options.matchRange[0] * US), outUs: Math.round(options.matchRange[1] * US) } : null }),
    ...(options.policy ? { policy: options.policy, candidateId: options.candidateId ?? `cand-${assetId}`,
      bindingId: options.policy.bindingId } : {}),
  };
}

function policy(candidateId: string, required: Array<[number, number]>, allowed: Array<[number, number]>,
  forbidden: Array<[number, number]> = []): TakePolicy {
  const pair = ([start, end]: [number, number]) => ({ inUs: Math.round(start * US), outUs: Math.round(end * US) });
  return {
    version: 'take-policy/1', candidateId, bindingId: `bind-${candidateId}`, factIds: ['fact-1'], needKind: 'transition',
    requiredEvidenceUs: required.map(pair), allowedWindowsUs: allowed.map(pair), forbiddenUs: forbidden.map(pair),
  };
}

function take(lineIndex: number, text: string, files: SchedulingFile[], options: {
  manual?: boolean; takeRange?: [number, number]; needAction?: string | null; candidateId?: string | null;
  policy?: TakePolicy | null;
} = {}): SchedulingLineTake {
  return {
    lineIndex, text, manual: options.manual, missing: null, candidates: files,
    takeInUs: options.takeRange ? Math.round(options.takeRange[0] * US) : null,
    takeOutUs: options.takeRange ? Math.round(options.takeRange[1] * US) : null,
    ...(options.needAction !== undefined ? { need: { subject: null, detail: null, action: options.needAction } } : {}),
    ...(options.candidateId ? { candidateId: options.candidateId, policy: options.policy ?? null } : {}),
  };
}

function shot(activeIndex: number, primary: SchedulingFile, lineIndexes: number[]): CutFitShotInput {
  return { activeIndex, logicalCode: primary.logicalCode ?? primary.assetId, lineIndexes, primary };
}

function plan(lines: Record<number, NarrationTake>, takes: SchedulingLineTake[], shots: CutFitShotInput[],
  extra: Partial<PlanCutFitInput> = {}) {
  return planCutFit({
    shots, narrations: new Map(Object.entries(lines).map(([key, value]) => [Number(key), value])),
    lineTakes: new Map(takes.map(item => [item.lineIndex, item])), ...extra,
  });
}

// ⓪ 真实词级关键词锚点：动作词后紧跟结果补语一起算完成点；词对不上就返回 null 不猜。
{
  const text = '把书放进去，再放稳。';
  const words = wordsOf(text, 0, 3_300_000);
  const anchor = cutAnchorOf(text, words, 3_300_000, '放进');
  assert.deepEqual(anchor, { text: '放进去', startUs: 660_000, endUs: 1_650_000 });
  const lastPut = cutAnchorOf(text, words, 3_300_000, '放');
  assert.deepEqual(lastPut, { text: '放稳', startUs: 2_310_000, endUs: 2_970_000 }, '同一动作词出现多次取最后说到的完成点');
  const state = cutAnchorOf('床头还能放绘本', wordsOf('床头还能放绘本', 0, 2_100_000), 2_100_000);
  assert.deepEqual(state, { text: '放', startUs: 1_200_000, endUs: 1_500_000 });
  assert.equal(cutAnchorOf('今天天气不错', wordsOf('今天天气不错', 0, 1_800_000), 1_800_000), null);
  assert.equal(cutAnchorOf('把书放好', wordsOf('完全不同', 0, 1_200_000), 1_200_000), null);
  assert.equal(cutAnchorOf('把书放好', [], 1_200_000), null);
  assert.equal(CUT_FIT_VERSION, 'cut-fit/1');
}

// ① 关键词/动作完成点对齐：完成点落在词尾，完成后保留现有 0.5 秒余量；不再固定贴着句尾倒推。
{
  const text = '把书放好，看看效果怎么样。';
  const p1 = file('P1', { in: 0, out: 10, action: { start: 2, done: 4, end: 6 } });
  const line = take(0, text, [p1], { takeRange: [0.5, 7], needAction: '放' });
  const result = plan({ 0: narration(0, text, 3.2) }, [line], [shot(0, p1, [0])]);
  assert.equal(result.cuts.length, 1);
  const cut = result.cuts[0];
  assert.equal(cut.file.assetId, 'P1');
  assert.deepEqual(cut.range, { inFrame: 75, outFrame: 155 });
  assert.equal(cut.doneFrame, 100);
  assert.equal(cut.anchor?.text, '放好');
  assert.equal(cut.anchor?.endFrame, 25, '词尾 1 帧锚点：0.985s 就近取 25 帧');
  assert.equal(cut.doneFrame! - cut.range.inFrame, 25, '动作完成点正好落在关键词念完时入画');
  assert.equal(cut.holdFrames, 13, '沿用现有 0.5 秒余量（13 帧）');
  assert.ok(cut.range.outFrame - cut.doneFrame! >= cut.holdFrames, '完成后要留足看清结果的余量');
  assert.equal(cut.range.outFrame - cut.range.inFrame, 80, '完整覆盖整句配音，不为更短牺牲');
  assert.equal(cut.sharedFromLine, null);
  assert.match(cut.reason, /放好/);
  assert.equal(result.fills.length, 0);
}

// ② 合法借用：取段窗只差 5 帧（≤0.5 秒），在有效片段内延出点补足；锚点仍对齐。
{
  const text = '把书放好，看看效果怎么样。';
  const p1 = file('P1', { in: 0, out: 10, action: { start: 2, done: 2, end: 6 } });
  const line = take(0, text, [p1], { takeRange: [1, 3.2], needAction: '放' });
  const result = plan({ 0: narration(0, text, 2.4) }, [line], [shot(0, p1, [0])]);
  // 60 帧整句：取段窗 25..80（55 帧），锚点词尾 round(0.9846*25)=25，完成点 50 → 目标起点 25。
  assert.equal(result.cuts.length, 1);
  const cut = result.cuts[0];
  assert.equal(cut.range.inFrame, 25);
  assert.equal(cut.range.outFrame, 85);
  assert.equal(cut.borrowedFrames, 5);
  assert.equal(cut.range.outFrame - cut.range.inFrame, 60);
  assert.ok(cut.range.outFrame - cut.doneFrame! >= cut.holdFrames);
  assert.match(cut.reason, /借用/);
}

// ③ 02 policy 协同校验：允许窗/禁入区/必要证据都约束切点；动作完成余量伸进禁入区就不选该候选。
{
  const text = '把书放好，看看效果怎么样。';
  const allowedPolicy = policy('cand-S1', [[4.0, 4.2]], [[0.5, 6.0]], [[4.8, 6.0]]);
  const s1 = file('S1', { in: 0, out: 10, action: { start: 2, done: 4, end: 6 }, policy: allowedPolicy, candidateId: 'cand-S1' });
  const line = take(0, text, [s1], { takeRange: [0.5, 7], needAction: '放', candidateId: 'cand-S1', policy: allowedPolicy });
  const result = plan({ 0: narration(0, text, 3.2) }, [line], [shot(0, s1, [0])], { requirePolicy: true });
  assert.equal(result.cuts.length, 1);
  const cut = result.cuts[0];
  assert.deepEqual(cut.range, { inFrame: 40, outFrame: 120 }, '出点被允许窗与禁入区上限挡住，向里收');
  assert.ok((cut.range.outFrame - cut.range.inFrame) === 80);
  assert.ok(cut.range.outFrame - cut.doneFrame! >= cut.holdFrames, '在安全范围内仍保留完成余量');
  assert.ok(cut.range.inFrame <= 100 && cut.range.outFrame >= 105, '覆盖必要证据 4.0–4.2s');

  // 允许窗在动作完成余量前就结束：该候选不允许，整句不产计划 → 回旧规则。
  const tightPolicy = policy('cand-T1', [[3.2, 3.3]], [[0.5, 4.0]]);
  const t1 = file('T1', { in: 0, out: 10, action: { start: 2, done: 3.8, end: 5 }, policy: tightPolicy, candidateId: 'cand-T1' });
  const tightLine = take(0, text, [t1], { takeRange: [0.5, 4.0], needAction: '放', candidateId: 'cand-T1', policy: tightPolicy });
  const blocked = plan({ 0: narration(0, text, 3.2) }, [tightLine], [shot(0, t1, [0])], { requirePolicy: true });
  assert.equal(blocked.cuts.length, 0, '做完动作已无余量/越过允许窗时不能硬用');
  // 新规则要求 policy：旧无 policy 候选不进入切点规划。
  const bare = file('B1', { action: { start: 2, done: 4, end: 6 } });
  const bareLine = take(0, text, [bare], { takeRange: [0.5, 7], needAction: '放' });
  assert.equal(plan({ 0: narration(0, text, 3.2) }, [bareLine], [shot(0, bare, [0])], { requirePolicy: true }).cuts.length, 0);
}

// 旧定声音文件即使挂上同号的策略，也不能抢走本句真实候选的身份。
{
  const text = '看皮面';
  const proof = policy('cand-show', [], [[0, 5]]);
  const good = file('A', { in: 0, out: 5, candidateId: proof.candidateId, policy: proof });
  const wrong = { ...good, assetId: 'B', contentFingerprint: 'fp-B' };
  const line = take(0, text, [good], { policy: proof, candidateId: proof.candidateId });
  const result = plan({ 0: narration(0, text, 2) }, [line], [shot(0, wrong, [0])], { requirePolicy: true });
  assert.deepEqual(result.cuts.map(cut => cut.file.assetId), ['A'], '只能使用本句实际核验过的候选文件');
  const stale = { ...good, bindingId: 'wrong-binding' };
  const invalid = plan({ 0: narration(0, text, 2) }, [{ ...line, candidates: [stale] }], [shot(0, stale, [0])],
    { requirePolicy: true });
  assert.equal(invalid.cuts.length, 0);
}

// ④ 连续三句共用同一原片：后句从前句出点接入，首尾相接不重叠，标明共用来源。
{
  // 同一原片里有不同动作/状态事实：每句各用自己的合格候选，但画面是同一段连续源片。
  const putText = '把书放好，看看效果怎么样。';
  const touchText = '轻轻摸一摸表面。';
  const p0 = file('S1', { duration: 12, in: 0, out: 12, action: { start: 1, done: 2, end: 6 } });
  const p1 = file('S1', { duration: 12, in: 0, out: 12, action: { start: 2, done: 4.2, end: 7.5 } });
  const p2 = file('S1', { duration: 12, in: 0, out: 12, action: { start: 2, done: 6.8, end: 8.8 } });
  const lines = [
    take(0, putText, [p0], { takeRange: [0.5, 10], needAction: '放' }),
    take(1, touchText, [p1], { takeRange: [0.5, 10], needAction: '摸' }),
    take(2, touchText, [p2], { takeRange: [0.5, 10], needAction: '摸' }),
  ];
  const result = plan({ 0: narration(0, putText, 2.4), 1: narration(1, touchText, 2.4), 2: narration(2, touchText, 2.4) },
    lines, [shot(0, p0, [0]), shot(1, p1, [1]), shot(2, p2, [2])]);
  assert.equal(result.cuts.length, 3);
  assert.deepEqual(result.cuts.map(cut => cut.sharedFromLine), [null, 0, 1], '相邻两句/三句共用连续画面');
  for (let index = 0; index < 3; index += 1) {
    const cut = result.cuts[index];
    assert.equal(cut.range.outFrame - cut.range.inFrame, 60, '每句都完整覆盖整句配音');
    assert.ok(cut.range.outFrame - cut.doneFrame! >= cut.holdFrames, '每句都留足动作完成余量');
  }
  assert.equal(result.cuts[1].range.inFrame, result.cuts[0].range.outFrame, '第二句从第一句出点连续接入');
  assert.equal(result.cuts[2].range.inFrame, result.cuts[1].range.outFrame, '第三句从第二句出点连续接入');
  assert.match(result.cuts[1].reason, /共用同一原片连续画面/);
  assert.equal(result.fills.length, 0);

  // 前句完整、后句独立只找到同一动作内时段（起点晚于自己的完成点）时不能硬共用：回旧规则。
  const same = file('S2', { duration: 10, in: 0, out: 10, action: { start: 1, done: 3, end: 6 } });
  const repeat = [0, 1].map(index => take(index, putText, [same], { takeRange: [0.5, 8], needAction: '放' }));
  const blocked = plan({ 0: narration(0, putText, 2.4), 1: narration(1, putText, 2.4) }, repeat,
    [shot(0, same, [0]), shot(1, same, [1])]);
  assert.deepEqual(blocked.cuts.map(cut => cut.activeIndex), [0], '后句不能再演一遍同一完成点/重复同一截，回旧规则');
}

// ⑤ 非相邻句不能复用同一截已用画面：同一原片仍有别的自由窗就换窗，没有就整句回旧规则。
{
  const text = '慢慢把书放稳。';
  const s1 = file('S1', { duration: 11, in: 0, out: 11, action: { start: 1, done: 3, end: 6 } });
  const s1Later = file('S1', { duration: 11, in: 0, out: 11, action: { start: 4, done: 5, end: 7 } });
  const s2 = file('S2', { duration: 6, in: 0, out: 6 });
  const line = (index: number, fileValue: SchedulingFile) => take(index, text, [fileValue], { takeRange: [0.5, 10.5], needAction: '放' });
  const result = plan({ 0: narration(0, text, 2.4), 1: narration(1, text, 2.4), 2: narration(2, text, 2.4) },
    [line(0, s1), line(1, s2), line(2, s1Later)],
    [shot(0, s1, [0]), shot(1, s2, [1]), shot(2, s1Later, [2])]);
  assert.equal(result.cuts.length, 3);
  const first = result.cuts[0], third = result.cuts[2];
  assert.equal(third.sharedFromLine, null, '隔着别的句子不算相邻共用');
  assert.ok(third.range.inFrame >= first.range.outFrame, `第三句不得重复第一句画面：${JSON.stringify({ first: first.range, third: third.range })}`);

  // 同一原片只剩一截可用：第三句规划不出不重复的窗 → 不出现在 cuts（旧规则兜底）。
  const narrow = file('N1', { duration: 6, in: 1.2, out: 4.0, action: { start: 1.5, done: 2.6, end: 4 } });
  const repeatedText = '慢慢把书放稳，慢慢把书放稳。';
  const narrowTake = (index: number) => take(index, repeatedText, [narrow], { takeRange: [1.2, 4.0], needAction: '放' });
  const limited = plan({ 0: narration(0, repeatedText, 2.4), 1: narration(1, text, 2.4), 2: narration(2, repeatedText, 2.4) },
    [narrowTake(0), take(1, text, [s2], { takeRange: [0.5, 5.5] }), narrowTake(2)],
    [shot(0, narrow, [0]), shot(1, s2, [1]), shot(2, narrow, [2])]);
  assert.deepEqual(limited.cuts.map(cut => cut.activeIndex), [0, 1], '无自由窗的句子回旧规则，不重复已用画面');
}

// ⑥ 同句先全景后细节：主镜资格完整优先；主镜只够前半句时，余下由同句另一合格候选补齐且不重复。
{
  const text = '把书放好，再看皮纹。';
  const wide = file('W1', { duration: 2.0, in: 0.52, out: 2.0 });
  const detail = file('D1', { duration: 2.0, in: 0, out: 2.0, matchRange: [0, 2.0] });
  const line = take(0, text, [wide, detail], { needAction: '放' });
  const result = plan({ 0: narration(0, text, 3.0) }, [line], [shot(0, wide, [0])]);
  assert.equal(result.cuts.length, 1);
  assert.equal(result.cuts[0].file.assetId, 'W1', '先全景');
  assert.deepEqual(result.cuts[0].range, { inFrame: 13, outFrame: 50 });
  assert.equal(result.fills.length, 1);
  const fillers = result.fills[0].fillers;
  assert.equal(fillers.length, 1);
  assert.equal(fillers[0].file.assetId, 'D1', '后细节');
  assert.equal(fillers[0].lengthFrames, 38);
  assert.ok(fillers[0].range.outFrame - fillers[0].range.inFrame >= 25, '补镜不短于一秒');
  assert.equal(37 + fillers[0].lengthFrames, 75, '主镜 + 补镜完整覆盖整句配音');

  // 存在能完整覆盖整句的合格候选时，部分覆盖的候选不能因为更贴词就挤掉完整候选。
  const short = file('P1', { duration: 2.0, in: 0.52, out: 2.0 });
  const full = file('P2', { duration: 4.0, in: 0, out: 4.0, action: { start: 0.5, done: 0.7, end: 3 } });
  const mixed = take(0, text, [short, full], { needAction: '放' });
  const picked = plan({ 0: narration(0, text, 3.0) }, [mixed], [shot(0, short, [0])]);
  assert.equal(picked.cuts.length, 1);
  assert.equal(picked.cuts[0].file.assetId, 'P2', '完整合格片段优先于更短镜头');
  assert.equal(picked.cuts[0].range.outFrame - picked.cuts[0].range.inFrame, 75);
  assert.equal(picked.fills.length, 0);
}

// ⑦ 稳定状态与反向动作禁区：没有离散完成点时用 policy 证据窗约束，避开禁入区并覆盖必要证据。
{
  const text = '床头还能放绘本，有娃的赶紧冲';
  const statePolicy = policy('cand-state', [[2.5, 4.0]], [[0.5, 6.0]], [[4.5, 6.0]]);
  const s1 = file('S1', { in: 0, out: 10, action: { start: 1, done: null, end: 3 },
    policy: statePolicy, candidateId: 'cand-state' });
  const line = take(0, text, [s1], { takeRange: [0.5, 8], candidateId: 'cand-state', policy: statePolicy });
  const result = plan({ 0: narration(0, text, 2.4) }, [line], [shot(0, s1, [0])], { requirePolicy: true });
  assert.equal(result.cuts.length, 1);
  const cut = result.cuts[0];
  assert.equal(cut.doneFrame, null, '稳定状态没有完成点，只按证据窗');
  assert.equal(cut.range.outFrame - cut.range.inFrame, 60);
  assert.ok(cut.range.outFrame <= 112, '出点收紧在禁入区 4.5s 之前完整帧（4.48s）');
  assert.ok(cut.range.inFrame <= 62 && cut.range.outFrame >= 100, '覆盖必要状态证据 2.5–4.0s');
  const checked = verifyActualClip(statePolicy, {
    inUs: Math.round(cut.range.inFrame * 1_000_000 / FPS), outUs: Math.round(cut.range.outFrame * 1_000_000 / FPS),
  }, 'primary');
  assert.equal(checked.ok, true, checked.violations.map(item => item.message).join('；'));
}

// ⑧ 回退门槛：无词/外部均分空词/人工锁定/词对不上正文/原声保护都不产出切点计划。
{
  const text = '把书放好，看看效果。';
  const p1 = file('P1', { action: { start: 2, done: 4, end: 6 } });
  const line = take(0, text, [p1], { takeRange: [0.5, 7], needAction: '放' });
  const shots = [shot(0, p1, [0])];
  const silent: NarrationTake = { lineIndex: 0, text, durationUs: 2_800_000, words: [] };
  assert.equal(plan({ 0: silent }, [line], shots).cuts.length, 0, '无可靠逐字时间回旧规则');
  const manualLine = { ...line, manual: true };
  assert.equal(plan({ 0: narration(0, text, 2.8) }, [manualLine], shots).cuts.length, 0, '人工锁定不自动移切点');
  const guessed: NarrationTake = { lineIndex: 0, text, durationUs: 2_800_000,
    words: wordsOf('完全不同的台词。', 0, 2_800_000) };
  assert.equal(plan({ 0: guessed }, [line], shots).cuts.length, 0, '词和正文对不上不能拿假时间对齐');
  const noKeywordText = '这一句只有普通展示。';
  const noKeywordLine = take(0, noKeywordText, [p1], { takeRange: [0.5, 7] });
  assert.equal(plan({ 0: narration(0, noKeywordText, 2.0) }, [noKeywordLine], [shot(0, p1, [0])]).cuts.length, 0,
    '没有关键词锚点的句子保持旧切点');
  const voiceText = '把书放好，看效果。';
  const voiceWords = wordsOf(voiceText, 0, 2_400_000);
  const voiceFile: SchedulingFile = { ...file('V1', { in: 0.5, out: 4, action: { start: 2, done: 4, end: 6 } }),
    speech: { text: voiceText, words: voiceWords, startUs: 1_000_000, endUs: 3_000_000 } };
  const voiceLine = take(0, voiceText, [voiceFile], { takeRange: [0.5, 4], needAction: '放' });
  assert.equal(plan({ 0: { lineIndex: 0, text: voiceText, durationUs: 2_400_000, words: voiceWords } }, [voiceLine],
    [shot(0, voiceFile, [0])]).cuts.length, 0, '带原声保护的口播镜头保持旧取段');
}

// F. 同片多个动作事实：完成点/0.5 秒余量按所选候选 policy 绑定的事实走，旧单 action 只在无 policy 时兜底。
{
  const text = '把书放下，看看效果。';
  const facts = [
    { id: 'fact-take', kind: 'transition' as const, subject: '书', location: null, action: '取书',
      beforeStates: [], afterStates: ['书在手里'], startUs: 1_000_000, doneUs: 2_000_000, observedFromUs: 0, endUs: 5_500_000,
      evidenceTimesUs: [1_000_000, 2_000_000], uncertainReasons: [] },
    { id: 'fact-put', kind: 'transition' as const, subject: '书', location: null, action: '放下',
      beforeStates: ['书在手里'], afterStates: ['书放稳'], startUs: 4_000_000, doneUs: 5_000_000, observedFromUs: 3_500_000, endUs: 8_000_000,
      evidenceTimesUs: [4_000_000, 5_000_000], uncertainReasons: [] },
  ];
  const actionEvidence = { version: 'video-action-evidence/1', method: 'fixture-vision/1', facts } as SchedulingFile['actionEvidence'];
  // 选「放下」候选（policy 绑定 fact-put，完成点 5s），但旧单 action 仍是「取书」2s：不能被旧字段带偏。
  const putPolicy = { ...policy('cand-put', [[4.0, 5.0]], [[0.5, 8.0]]), factIds: ['fact-put'] };
  const putFile = file('S1', { in: 0, out: 10, action: { start: 1, done: 2, end: 5.5 }, actionEvidence,
    policy: putPolicy, candidateId: 'cand-put' });
  const putLine = take(0, text, [putFile], { takeRange: [3.5, 7.5], needAction: '放下', candidateId: 'cand-put', policy: putPolicy });
  const putResult = plan({ 0: narration(0, text, 2.4) }, [putLine], [shot(0, putFile, [0])], { requirePolicy: true });
  assert.equal(putResult.cuts.length, 1, '选放下候选时仍能排出切点（旧单 action 指向 2s 取书时不应被带偏/拒绝）');
  const putCut = putResult.cuts[0]!;
  assert.equal(putCut.doneUs, 5_000_000);
  assert.equal(putCut.doneFrame, 125, '完成点取 policy 绑定事实的 5.0s（第 125 帧），不是旧单 action 的 2.0s（第 50 帧）');
  assert.equal(putCut.range.inFrame <= putCut.doneFrame!, true);
  assert.ok(putCut.range.outFrame - putCut.doneFrame! >= putCut.holdFrames, '完成后保留 0.5 秒余量（13 帧）');
  assert.ok(putCut.range.outFrame >= 138, '余量必须落在完成点 +0.5s 之后');
  assert.equal(verifyActualClip(putPolicy, {
    inUs: Math.round(putCut.range.inFrame * 1_000_000 / FPS), outUs: Math.round(putCut.range.outFrame * 1_000_000 / FPS),
  }, 'primary').ok, true);

  // 反向：选「取书」候选（policy 绑定 fact-take，完成点 2s），旧单 action 故意写成「放下」5s。
  const takePolicy = { ...policy('cand-take', [[1.0, 2.0]], [[0.5, 3.5]]), factIds: ['fact-take'] };
  const takeFile = file('S1', { in: 0, out: 10, action: { start: 4, done: 5, end: 8 }, actionEvidence,
    policy: takePolicy, candidateId: 'cand-take' });
  const takeLine = take(0, text, [takeFile], { takeRange: [0.5, 3.5], needAction: '取书', candidateId: 'cand-take', policy: takePolicy });
  const takeResult = plan({ 0: narration(0, text, 2.4) }, [takeLine], [shot(0, takeFile, [0])], { requirePolicy: true });
  assert.equal(takeResult.cuts.length, 1);
  const takeCut = takeResult.cuts[0]!;
  assert.equal(takeCut.doneUs, 2_000_000);
  assert.equal(takeCut.doneFrame, 50, '完成点取 policy 绑定事实的 2.0s（第 50 帧），不是旧单 action 的 5.0s（第 125 帧）');
  assert.ok(takeCut.range.outFrame >= 63 && takeCut.range.outFrame - takeCut.doneFrame! >= takeCut.holdFrames);
  assert.equal(verifyActualClip(takePolicy, {
    inUs: Math.round(takeCut.range.inFrame * 1_000_000 / FPS), outUs: Math.round(takeCut.range.outFrame * 1_000_000 / FPS),
  }, 'primary').ok, true);

  // 旧请求没有 policy / facts：继续回退旧单 action（legacy 兼容）。
  const legacyFile = file('S9', { in: 0, out: 10, action: { start: 2, done: 4, end: 6 } });
  const legacyLine = take(0, text, [legacyFile], { takeRange: [0.5, 7], needAction: '放下' });
  const legacyResult = plan({ 0: narration(0, text, 3.2) }, [legacyLine], [shot(0, legacyFile, [0])]);
  assert.equal(legacyResult.cuts.length, 1);
  assert.equal(legacyResult.cuts[0]!.doneFrame, 100, '无 policy 的旧路径继续用 file.action 完成点 4.0s');
}

console.log('cut-fit pure planning: anchor/alignment/hold/borrow/policy/adjacent/filler/fallback passed');
