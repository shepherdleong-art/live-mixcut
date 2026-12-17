/**
 * 工单 06：排时间沿用逐句匹配的具体取段，补镜只用本句合格候选。
 *
 * 验收点：
 * - 匹配记录的时段带进排时间：镜头从匹配时段取，不是从有效片段开头取。
 * - 匹配时段与当前有效片段没有交集、或动作打点已不在有效片段里：这句留缺口，
 *   不取空镜开头、不插静帧，也不让整条成片失败。
 * - 主镜头比配音短：用本句合格候选补齐；候选用尽还得缺多少就报多少。
 * - 不合格候选不能因为「相邻景别不同」被选中。
 * - 同批另一条照常排出。
 *
 * 只用编造的素材和文案；不起数据库、不调模型。
 */
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  arrangeFormulaTime, assignFormulaVoice, SCHEDULING_VERSION, validateFormulaShortFilm,
  type NarrationTake, type SchedulingFile, type SchedulingInput, type SchedulingLineTake,
  type SchedulingSlotMaterial, type SchedulingSpeech, type VoicePlan,
} from '../lib/live-mixcut/scheduling/index.ts';
import { resolveFormulaLineMatches, type FormulaLineMatchDocument } from '../lib/live-mixcut/formula/line-matching.ts';
import { insertFormulaLineMatch } from '../lib/live-mixcut/formula/line-match-store.ts';
import { LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL } from '../lib/live-mixcut/schema-v1-sql.ts';
import { buildFormulaSchedulingLineTakes } from '../lib/live-mixcut/formula/pipeline-v2.ts';
import type { FormulaGenerationRequest } from '../lib/live-mixcut/formula/generation.ts';

const US = 1_000_000;

function file(assetId: string, options: {
  in?: number; out?: number; duration?: number; speech?: SchedulingSpeech | null;
  action?: { start: number; done: number | null; end?: number; seen?: boolean } | null;
} = {}): SchedulingFile {
  return {
    assetId, contentFingerprint: `fp-${assetId}`, fileName: `${assetId}.mp4`, logicalCode: assetId,
    durationUs: Math.round((options.duration ?? 10) * US),
    usableInUs: Math.round((options.in ?? 0) * US),
    usableOutUs: Math.round((options.out ?? 8) * US),
    speech: options.speech ?? null,
    ...(options.action === undefined ? {} : { action: options.action === null ? null : {
      startUs: Math.round(options.action.start * US),
      doneUs: options.action.done === null ? null : Math.round(options.action.done * US),
      endUs: Math.round((options.action.end ?? options.action.done ?? options.action.start) * US),
      seen: options.action.seen ?? true,
    } }),
  };
}

function material(code: string, files: SchedulingFile[]): SchedulingSlotMaterial {
  return { logicalCode: code, kind: code.replace(/\d+$/, ''), files, isVo: false, voLine: null,
    wide: false, wideExperience: false };
}

function take(lineIndex: number, text: string, main: SchedulingFile, options: {
  takeIn?: number | null; takeOut?: number | null; candidates?: SchedulingFile[]; missing?: string | null;
} = {}): SchedulingLineTake {
  return {
    lineIndex, text,
    takeInUs: options.takeIn === undefined ? null : options.takeIn === null ? null : Math.round(options.takeIn * US),
    takeOutUs: options.takeOut === undefined ? null : options.takeOut === null ? null : Math.round(options.takeOut * US),
    missing: options.missing ?? null,
    candidates: options.candidates ?? [main],
  };
}

function shotPlan(code: string, asset: SchedulingFile, lineCount = 1): VoicePlan {
  return {
    algorithmVersion: SCHEDULING_VERSION, mode: 'mixed',
    lines: Array.from({ length: lineCount }, (_, index) => ({ index, text: `第 ${index + 1} 句。`, fate: null })),
    items: [{ kind: 'shot', slotIndex: 0, logicalCode: code, file: asset, lineIndexes: [0], dropped: false, substitution: null }],
    voUsage: [], unusedSlots: [], missingCodes: [], movedLast: false, warnings: [],
  };
}

function narrations(seconds: number[]): NarrationTake[] {
  return seconds.map((duration, lineIndex) => ({ lineIndex, text: `第 ${lineIndex + 1} 句。`,
    durationUs: Math.round(duration * US), words: [] }));
}

function arrange(plan: VoicePlan, materials: SchedulingSlotMaterial[], takes: NarrationTake[],
  lineTakes?: SchedulingLineTake[]) {
  return arrangeFormulaTime({ plan, materials, narrations: takes, judgment: null,
    scriptNumber: '1', copyIndex: 1, ...(lineTakes ? { lineTakes } : {}) });
}

function check(plan: VoicePlan, timeline: ReturnType<typeof arrangeFormulaTime>,
  materials: SchedulingSlotMaterial[]) {
  const problems = validateFormulaShortFilm({ plan, timeline, materials });
  assert.deepEqual(problems, [], problems.join('；'));
}

// 下一句即使有足够长的原片，也不能提前占用本句最后一帧。
{
  const main = file('P1', { out: 1 });
  const next = file('P2');
  const materials = [material('P1', [main]), material('P2', [next])];
  const plan = shotPlan('P1', main, 2);
  plan.items.push({ kind: 'shot', slotIndex: 1, logicalCode: 'P2', file: next,
    lineIndexes: [1], dropped: false, substitution: null });
  const timeline = arrange(plan, materials, narrations([1.04, 2]), [
    take(0, '第 1 句。', main, { takeIn: 0, takeOut: 1 }),
    take(1, '第 2 句。', next, { takeIn: 0, takeOut: 8 }),
  ]);
  assert.deepEqual(timeline.lineGaps.map(gap => [gap.lineIndex, gap.timelineStartUs, gap.timelineEndUs]),
    [[0, US, 1_040_000]]);
  assert.equal(timeline.clips.find(clip => clip.assetId === 'P2')!.timelineStartUs, 1_040_000);
  check(plan, timeline, materials);
}

// ① 匹配时段带进排时间：没有动作打点也能从匹配的那一段取，而不是有效片段开头。
{
  const p1 = file('P1', { in: 0, out: 8 });
  const materials = [material('P1', [p1])];
  const plan = shotPlan('P1', p1);
  const timeline = arrange(plan, materials, narrations([1.5]),
    [take(0, '第 1 句。', p1, { takeIn: 4, takeOut: 6 })]);
  const shot = timeline.clips.find(clip => clip.assetId === 'P1')!;
  assert.ok(shot, '有匹配时段时仍要出真实画面');
  assert.equal(shot.sourceInUs, 4 * US, '入点落在匹配时段，而不是有效片段开头');
  // 1.5 秒配音在 25fps 下是 38 帧；收尾在匹配时段里继续往后放，出点停在 6 秒。
  assert.equal(shot.sourceOutUs, 6 * US, '按这一句需要的长度从匹配时段里取，收尾也不越过匹配时段');
  check(plan, timeline, materials);
}

// ② 动作做完在中段：镜头要覆盖做完前后，而不是从 0 开始。
{
  const p1 = file('P1', { in: 0, out: 8, action: { start: 2, done: 7, end: 8 } });
  const materials = [material('P1', [p1])];
  const plan = shotPlan('P1', p1);
  const timeline = arrange(plan, materials, narrations([1.5]),
    [take(0, '第 1 句。', p1, { takeIn: 6, takeOut: 7.6, candidates: [p1], missing: '缺少能看清「靠入靠包」的画面' })]);
  const shot = timeline.clips.find(clip => clip.assetId === 'P1')!;
  assert.ok(shot.sourceInUs <= 7 * US && shot.sourceOutUs >= 7 * US,
    `取段要覆盖动作做完（做过 7 秒），实际 ${shot.sourceInUs / US}–${shot.sourceOutUs / US}`);
  assert.ok(shot.sourceOutUs >= Math.round(7.5 * US), '还要带上看清这 0.5 秒余量');
  check(plan, timeline, materials);
}

// ③ 有效片段只剩空镜（动作在有效片段外）：这一句留缺口，不出画面、不插静帧、不报错。
{
  const sofa = file('P9', { in: 0, out: 3, action: { start: 0.2, done: 6, end: 7 } });
  const sofaCandidate = { ...sofa, matchRange: { inUs: 5 * US, outUs: 6_500_000 } };
  const materials = [material('P9', [sofa])];
  const plan = shotPlan('P9', sofa);
  const takes = narrations([1.5]);
  const timeline = arrange(plan, materials, takes,
    [take(0, '第 1 句。', sofa, { takeIn: 5, takeOut: 6.5, candidates: [sofaCandidate], missing: '缺少能看清「靠入靠包」的画面' })]);
  assert.equal(timeline.clips.length, 0, '动作不在有效片段里：不能取空镜开头，也不能用静帧凑');
  const gap = timeline.lineGaps.find(item => item.lineIndex === 0);
  assert.ok(gap, '必须留下这一句的缺口');
  assert.equal(gap.status, 'no_candidate');
  assert.match(gap.reason, /动作/);
  assert.match(String(gap.missing), /靠入靠包/);
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'narration').length, 1, '缺镜也要保留这一句的声音');
  check(plan, timeline, materials);
}

// ④ 主镜头只有 1.2 秒、配音 4 秒：用本句合格候选补齐，且候选也按自己的匹配时段取。
{
  const main = file('P1', { in: 0, out: 1.2 });
  const second = { ...file('P2', { in: 1, out: 6 }), matchRange: { inUs: 1 * US, outUs: 6 * US } };
  const third = { ...file('P3', { in: 0, out: 6 }), matchRange: { inUs: 0, outUs: 6 * US } };
  const materials = [material('P1', [main]), material('P2', [second]), material('P3', [third])];
  const plan = shotPlan('P1', main);
  const timeline = arrange(plan, materials, narrations([4]),
    [take(0, '第 1 句。', main, { takeIn: 0, takeOut: 1.2, candidates: [main, second, third] })]);
  const fillers = timeline.clips.filter(clip => clip.kind === 'filler');
  assert.ok(fillers.length >= 1, '主镜头不够长要用本句候选补齐');
  assert.ok(fillers.every(clip => ['P2', 'P3'].includes(clip.assetId)), '补镜只能来自本句合格候选');
  const firstFiller = fillers[0];
  assert.ok(firstFiller.sourceInUs >= 1 * US,
    `候选也按自己的匹配时段取，实际从 ${firstFiller.sourceInUs / US} 秒开始`);
  const pictureEnd = timeline.clips.reduce((end, clip) => Math.max(end, clip.timelineEndUs), 0);
  assert.ok(pictureEnd >= 4 * US, `声音读完之前画面要补齐，实际画面到 ${pictureEnd / US} 秒`);
  assert.equal(timeline.lineGaps.length, 0, '补齐了就不该报缺口');
  check(plan, timeline, materials);
}

// ⑤ 本句候选都用尽：报出还缺多少、哪一句，不报警、不静帧。
{
  const main = file('P1', { in: 0, out: 1.2 });
  const tooShort = { ...file('P2', { in: 0, out: 0.4 }), matchRange: { inUs: 0, outUs: 400_000 } };
  const materials = [material('P1', [main]), material('P2', [tooShort])];
  const plan = shotPlan('P1', main);
  const takes = narrations([4]);
  const timeline = arrange(plan, materials, takes,
    [take(0, '第 1 句。', main, { takeIn: 0, takeOut: 1.2, candidates: [main, tooShort] })]);
  const gap = timeline.lineGaps.find(item => item.lineIndex === 0);
  assert.ok(gap, '候选用尽必须报这一句的缺口');
  assert.equal(gap.status, 'short_take');
  assert.equal(gap.text, '第 1 句。');
  assert.match(gap.reason, /缺/);
  assert.ok(gap.timelineEndUs > gap.timelineStartUs, '缺口要标出时间轴上的区间，供补镜页使用');
  assert.ok(timeline.clips.every(clip => clip.timelineEndFrame > clip.timelineStartFrame), '任何一段画面都不能是零长度静帧');
  // 缺口之外，这一条其余部分仍然照常排出。
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'narration').length, 1);
  check(plan, timeline, materials);

  // 同批另一条不受影响。
  const okMain = file('S1', { in: 0, out: 4 });
  const okMaterials = [material('S1', [okMain])];
  const okPlan = shotPlan('S1', okMain);
  const okTimeline = arrange(okPlan, okMaterials, narrations([1.5]), [take(0, '第 1 句。', okMain, { takeIn: 0.5, takeOut: 2 })]);
  assert.equal(okTimeline.lineGaps.length, 0);
  assert.equal(okTimeline.clips[0].sourceInUs, 520_000, '另一条也按自己的匹配时段取（0.5 秒向上取整到帧）');
  check(okPlan, okTimeline, okMaterials);
}

// ⑤b 缺口只标「确实没有画面」的那一段：已排上的合格片段保留为缺口前的有效画面，
//     落成草稿后「画面 ∪ 占位块」必须无缝盖满整句，不能出现既无画面又无占位的空洞。
{
  const { withoutFormulaShotGapClips, resolveFormulaShotGaps } =
    await import('../lib/live-mixcut/formula/shot-gaps.ts');
  // 这句只有 1.2 秒合格片段、人声 4 秒、候选只有 1 个：后半段是真缺口。
  const first = file('P1', { in: 0, out: 1.2 });
  const second = file('P2', { in: 0, out: 6 });
  const materials = [material('P1', [first]), material('P2', [second])];
  const plan: VoicePlan = {
    algorithmVersion: SCHEDULING_VERSION, mode: 'mixed',
    lines: [{ index: 0, text: '第 1 句。', fate: null }, { index: 1, text: '第 2 句。', fate: null }],
    items: [
      { kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: first, lineIndexes: [0], dropped: false, substitution: null },
      { kind: 'shot', slotIndex: 1, logicalCode: 'P2', file: second, lineIndexes: [1], dropped: false, substitution: null },
    ],
    voUsage: [], unusedSlots: [], missingCodes: [], movedLast: false, warnings: [],
  };
  const timeline = arrange(plan, materials, narrations([4, 2]),
    [take(0, '第 1 句。', first, { takeIn: 0, takeOut: 1.2, candidates: [first], missing: '缺少能看清「靠入靠包」的画面' }),
      take(1, '第 2 句。', second, { takeIn: 0, takeOut: 2, candidates: [second] })]);
  const gap = timeline.lineGaps.find(item => item.lineIndex === 0)!;
  assert.ok(gap, '候选用尽要报这一句的缺口');
  // 排时间阶段把缺口开始点卡在「画面真正结束」处：1.2 秒合格片段之后。
  assert.deepEqual([gap.timelineStartUs, gap.timelineEndUs], [1_200_000, 4_000_000],
    '缺口区间只覆盖真的没有画面的那一段（1.2–4 秒），不把已排上的片段算进来');
  assert.match(gap.reason, /第 1 句/, '缺口说明写明缺哪一句');
  assert.match(gap.reason, /2\.8 秒/, `缺口说明写明还缺多少秒，实际 ${gap.reason}`);
  assert.match(gap.reason, /1\.2 秒/, '占位块要标明缺口前保留的是本句已取到的合格画面');
  assert.ok(timeline.clips.every(clip => clip.timelineEndFrame > clip.timelineStartFrame), '任何一段画面都不能是零长度静帧');

  // 落成草稿：缺口句的「缺口前有效画面」不能被整段拿掉。
  const gapInput = { lineIndex: 0, text: gap.text, status: gap.status, missing: gap.missing, reason: gap.reason,
    timelineStartUs: gap.timelineStartUs, timelineEndUs: gap.timelineEndUs };
  const picture = withoutFormulaShotGapClips(timeline.clips, [gapInput]);
  const keptShot = picture.clips.find(clip => clip.assetId === 'P1');
  assert.ok(keptShot, '缺口前已排上的合格片段要保留，不能连画面一起丢掉');
  assert.deepEqual([keptShot!.timelineStartUs, keptShot!.timelineEndUs], [0, 1_200_000]);
  const shotGaps = resolveFormulaShotGaps([gapInput], {
    clips: timeline.clips.map(clip => ({ clipId: clip.id, timelineStartUs: clip.timelineStartUs,
      timelineEndUs: clip.timelineEndUs, lineIndexes: clip.lineIndexes })),
    sounds: timeline.sounds.map(sound => ({ id: sound.id, kind: sound.kind,
      timelineStartUs: sound.timelineStartUs, timelineEndUs: sound.timelineEndUs, lineIndexes: sound.lineIndexes })),
  }, new Set(picture.clips.map(clip => clip.id)));
  assert.equal(shotGaps.length, 1);
  assert.deepEqual([shotGaps[0].timelineStartUs, shotGaps[0].timelineEndUs], [1_200_000, 4_000_000]);

  // 「画面 ∪ 占位块」无缝覆盖 [0, visualDurationUs)：先画面后占位，首尾相接，不允许空洞或重叠。
  const segments = [
    ...picture.clips.map(clip => ({ startUs: clip.timelineStartUs, endUs: clip.timelineEndUs, kind: 'clip' })),
    ...shotGaps.map(item => ({ startUs: item.timelineStartUs, endUs: item.timelineEndUs, kind: 'gap' })),
  ].sort((left, right) => left.startUs - right.startUs);
  const visualDurationUs = Math.max(...segments.map(segment => segment.endUs));
  assert.equal(visualDurationUs, 6_000_000, '草稿可见时长要包含最后一段画面');
  assert.equal(segments[0].startUs, 0, '草稿从 0 开始就要有画面或占位');
  for (const [index, segment] of segments.entries()) {
    assert.ok(segment.endUs > segment.startUs, `第 ${index + 1} 段不能是 0 长空档`);
    if (index > 0) {
      assert.equal(segment.startUs, segments[index - 1].endUs,
        `第 ${index} 段与第 ${index + 1} 段必须首尾相接（实际 ${segments[index - 1].endUs} → ${segment.startUs}）`);
    }
  }
  assert.equal(segments.at(-1)!.endUs, visualDurationUs);
  check(plan, timeline, materials);
}

// ⑥ 不合格候选不能因为「相邻景别不同」被选中：只在合格候选里挑；合格候选内再考虑动作与构图差别。
{
  const candidate = (code: string, score: number, shotScale: 'wide' | 'other' | null, eligible: boolean,
    extra: { group?: string; actionKind?: 'discrete' | 'continuous' } = {}) => ({
    code, assetId: `asset-${code}`, contentFingerprint: 'fp', sourceName: `${code}_${shotScale === 'wide' ? '全景' : '近景'}.mp4`,
    score, shotScale, folders: [], takeInUs: 0, takeOutUs: 1_000_000, eligible,
    rejectedReason: eligible ? null : '动作打点不在当前有效片段里', ...extra,
  });
  const line = (lineIndex: number, text: string, candidates: ReturnType<typeof candidate>[]) => ({
    line: { lineIndex, text, paragraph: 'selling_point' as const }, need: { subject: null, detail: null, action: null },
    needsAction: false, candidates,
  });
  const resolved = resolveFormulaLineMatches({
    lines: [
      line(0, '第一句。', [candidate('A1', 8, 'other', true)]),
      // 作为下一句的对照，上一镜必须带实际分组和动作类型。
      line(1, '第二句。', [candidate('A1', 8, 'other', true, { group: '空间-客厅', actionKind: 'continuous' }),
        candidate('A2', 10, 'wide', false)]),
      // 同分、同使用次数：动作类型和构图分组不同的候选靠前。
      line(2, '第三句。', [candidate('A1', 8, 'other', true, { group: '空间-客厅', actionKind: 'continuous' }),
        candidate('B1', 8, 'other', true, { group: '空间-客厅', actionKind: 'continuous' }),
        candidate('B2', 8, 'other', true, { group: '材质-牛皮', actionKind: 'discrete' })]),
    ],
    copyIndex: 1, scriptNumber: '1', platform: null, usage: new Map(),
    manual: { fixed: new Map(), primary: new Map() },
  });
  assert.equal(resolved[1].status, 'matched');
  assert.equal(resolved[1].code, 'A1', '景别不同也不能把不合格候选顶上来');
  assert.equal(resolved[2].code, 'B2', '合格候选内优先动作类型与构图分组都和上一镜不同的');
}

// ⑦ 逐句匹配记录整理成排时间输入：只带合格候选和它们各自的匹配时段。
{
  const main = file('A1', { in: 0, out: 6 });
  const alternative = file('S9', { in: 0, out: 6 });
  const rejected = file('S8', { in: 0, out: 6 });
  const materials = [material('A1', [main]), material('S9', [alternative]), material('S8', [rejected])];
  const candidate = (assetId: string, code: string, score: number, takeInUs: number | null,
    takeOutUs: number | null, eligible: boolean) => ({
    code, assetId, contentFingerprint: `fp-${assetId}`, sourceName: `${code}.mp4`, score, shotScale: null,
    folders: [], takeInUs, takeOutUs, eligible, rejectedReason: eligible ? null : '动作打点不在当前有效片段里',
  });
  const document: FormulaLineMatchDocument = {
    structureVersion: 'formula-line-matching/1', promptVersion: 'formula-line-matching/1',
    scriptKey: '1:2', scriptNumber: '1', copyIndex: 1, inputFingerprint: 'fp', modelIdentity: null,
    status: 'complete', reused: false, revision: 1, createdAt: new Date().toISOString(),
    lines: [
      { lineIndex: 0, text: '颈和腰都能靠住', paragraph: 'selling_point', status: 'matched', code: 'A1', assetId: 'A1',
        score: 9, takeInUs: 2_000_000, takeOutUs: 4_000_000, source: 'auto', reason: '按模型候选与核验结果选用这份原片',
        missing: null, need: { subject: null, detail: null, action: '靠入靠包' },
        candidates: [candidate('A1', 'A1', 9, 2_000_000, 4_000_000, true),
          candidate('S9', 'S9', 7, 1_000_000, 3_000_000, true),
          candidate('S8', 'S8', 8, null, null, false)] },
      { lineIndex: 1, text: '同样的户型更显大', paragraph: 'selling_point', status: 'matched', code: 'S9', assetId: 'S9',
        score: 8, takeInUs: 0, takeOutUs: 2_000_000, source: 'auto', reason: '按模型候选与核验结果选用这份原片',
        missing: null, need: { subject: null, detail: null, action: null },
        candidates: [candidate('S9', 'S9', 8, 0, 2_000_000, true)] },
    ],
  };
  const db = new Database(':memory:');
  // 这张表有指向生成请求的外键；这里只验整理逻辑，不建整库。
  db.pragma('foreign_keys=OFF');
  db.exec(LIVE_MIXCUT_FORMULA_LINE_MATCHES_TABLE_SQL);
  insertFormulaLineMatch(db, { planId: 'plan-1', projectId: 'p', batchId: 'b', requestId: 'r', scriptKey: '1:2',
    inputFingerprint: 'fp', modelIdentityJson: null, document });
  const request = { input: { scripts: [] },
    outputs: [{ planId: 'plan-1', scriptKey: document.scriptKey }] } as unknown as FormulaGenerationRequest;
  const lineTakes = buildFormulaSchedulingLineTakes(db, request, materials, 'plan-1');
  assert.equal(lineTakes.length, 2);
  assert.deepEqual(lineTakes[0].candidates.map(item => item.assetId), ['A1', 'S9'], '不合格候选不能带进补镜池');
  assert.deepEqual(lineTakes[0].candidates.map(item => item.matchRange),
    [{ inUs: 2_000_000, outUs: 4_000_000 }, { inUs: 1_000_000, outUs: 3_000_000 }], '候选各带自己的匹配时段');
  assert.equal(lineTakes[0].takeInUs, 2_000_000, '主镜头取段来自这一句的匹配记录');
  assert.match(String(lineTakes[0].missing), /靠入靠包/, '缺口说明写清这一句要看清什么');
  assert.deepEqual(lineTakes[1].candidates.map(item => item.assetId), ['S9']);
  db.close();
}

// ⑧ 缺号替代也只能用本句合格候选，不再从全景池或整片相关排序里凑。
{
  const firstShot = file('S1', { in: 0, out: 6 });
  const lineCandidate = { ...file('S9', { in: 0, out: 6 }), matchRange: { inUs: 0, outUs: 2 * US } };
  const materials = [material('S1', [firstShot]), material('S2', [])];
  const input: SchedulingInput = {
    script: { scriptNumber: '1', copyIndex: 1, lines: ['第一句。', '第二句。'], codes: ['S1', 'S2'] },
    materials, judgment: { similar: [], bestVo: null, related: [{ lineIndex: 1, assetIds: ['S1'] }] },
    voiceMode: 'mixed',
    lineTakes: [take(0, '第一句。', firstShot, { takeIn: 0, takeOut: 6 }),
      take(1, '第二句。', lineCandidate, { takeIn: 0, takeOut: 2, candidates: [lineCandidate] })],
  };
  const plan = assignFormulaVoice(input);
  const second = plan.items[1];
  assert.equal(second.kind, 'shot');
  if (second.kind === 'shot') {
    assert.equal(second.substitution?.from, 'line-candidate', '缺号替代来自本句候选');
    assert.equal(second.substitution?.file.assetId, 'S9', '不拿整片相关排序里的 S1 顶上');
  }
}

// ⑨ 同一份本句候选可以用没剪过的另一段补镜，但不重复已剪的那一截。
{
  const main = file('P1', { in: 0, out: 3 });
  const materials = [material('P1', [main])];
  const plan: VoicePlan = {
    algorithmVersion: SCHEDULING_VERSION, mode: 'mixed',
    lines: [{ index: 0, text: '第一句。', fate: null }, { index: 1, text: '第二句。', fate: null }],
    items: [
      { kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: main, lineIndexes: [0], dropped: false, substitution: null },
      { kind: 'ending', lineIndexes: [1] },
    ],
    voUsage: [], unusedSlots: [], missingCodes: [], movedLast: false, warnings: [],
  };
  const candidateFile = { ...main, matchRange: { inUs: 0, outUs: 3 * US } };
  const timeline = arrange(plan, materials, narrations([1, 1]),
    [take(0, '第一句。', main, { takeIn: 0, takeOut: 3, candidates: [candidateFile] }),
      take(1, '第二句。', main, { takeIn: 0, takeOut: 3, candidates: [candidateFile] })]);
  const shot = timeline.clips.find(clip => clip.kind === 'shot')!;
  const filler = timeline.clips.find(clip => clip.kind === 'filler')!;
  assert.ok(filler, '本句候选还有没剪过的时段时可以继续补镜');
  assert.equal(filler.assetId, 'P1');
  assert.ok(filler.sourceInUs >= shot.sourceOutUs,
    `补镜不能重复主镜头已经剪过的那一截（主镜头到 ${shot.sourceOutUs}，补镜从 ${filler.sourceInUs}）`);
  assert.equal(timeline.lineGaps.length, 0);
  check(plan, timeline, materials);
}

console.log('live-mixcut take ranges tests passed');
