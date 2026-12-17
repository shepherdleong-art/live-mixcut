import assert from 'node:assert/strict';
import {
  arrangeFormulaTime, CUT_FIT_VERSION, SCHEDULING_VERSION, validateFormulaShortFilm,
  type NarrationTake, type SchedulingFile, type SchedulingLineTake, type SchedulingSlotMaterial,
  type SchedulingSpeech, type VoicePlan,
} from '../lib/live-mixcut/scheduling/index.ts';
import type { TakePolicy } from '../lib/live-mixcut/editorial/action-state-policy.ts';

/**
 * Ticket 06: every timeline path uses the frozen hard range.
 *
 * These cases deliberately give the file a wider usable range than its hard
 * range. A scheduling path that reads usableOutUs directly must be caught here.
 */
const US = 1_000_000;

function file(assetId: string, options: {
  duration?: number; in?: number; out?: number; hardIn?: number; hardOut?: number;
  speech?: SchedulingSpeech | null; action?: { start: number; done: number | null; end?: number; seen?: boolean } | null;
}): SchedulingFile {
  return {
    assetId, contentFingerprint: `fp-${assetId}`, fileName: `${assetId}.mp4`, logicalCode: assetId,
    durationUs: Math.round((options.duration ?? 10) * US),
    usableInUs: Math.round((options.in ?? 0.5) * US),
    usableOutUs: Math.round((options.out ?? 6) * US),
    hardRange: { inUs: Math.round((options.hardIn ?? 1) * US), outUs: Math.round((options.hardOut ?? 4) * US) },
    speech: options.speech ?? null,
    ...(options.action === undefined ? {} : { action: options.action === null ? null : {
      startUs: Math.round(options.action.start * US),
      doneUs: options.action.done === null ? null : Math.round(options.action.done * US),
      endUs: Math.round((options.action.end ?? options.action.done ?? options.action.start) * US),
      seen: options.action.seen ?? true,
    } }),
  };
}

function material(code: string, files: SchedulingFile[], options: { vo?: boolean; voLine?: string } = {}): SchedulingSlotMaterial {
  return { logicalCode: code, kind: code.replace(/\d+$/, ''), files, isVo: options.vo ?? /^VO/i.test(code),
    voLine: options.voLine ?? null, wide: false, wideExperience: false };
}

function speech(text: string, startUs: number, endUs: number, extra: { head?: number; tail?: number } = {}): SchedulingSpeech {
  return {
    text,
    startUs: Math.round(startUs * US),
    endUs: Math.round(endUs * US),
    words: [{ text, startUs: Math.round(startUs * US), endUs: Math.round(endUs * US) }],
    headCutEndUs: extra.head === undefined ? null : Math.round(extra.head * US),
    tailCutStartUs: extra.tail === undefined ? null : Math.round(extra.tail * US),
  };
}

function plan(items: VoicePlan['items'], lineTexts: string[], mode: 'mixed' | 'narration' = 'mixed',
  sources: Array<{ lineIndex: number; logicalCode: string }> = []): VoicePlan {
  return {
    algorithmVersion: SCHEDULING_VERSION, mode,
    lines: lineTexts.map((text, index) => {
      const source = sources.find(item => item.lineIndex === index);
      return { index, text, fate: source
        ? { type: 'source' as const, logicalCode: source.logicalCode, basis: 'planned' as const }
        : null };
    }),
    items,
    voUsage: items.filter(item => item.kind === 'vo').map(item => ({ slotIndex: (item as Extract<VoicePlan['items'][number], { kind: 'vo' }>).slotIndex,
      logicalCode: (item as Extract<VoicePlan['items'][number], { kind: 'vo' }>).logicalCode,
      role: 'anchor' as const,
      coversLines: sources.filter(source => source.logicalCode
        === (item as Extract<VoicePlan['items'][number], { kind: 'vo' }>).logicalCode).map(source => source.lineIndex) })),
    unusedSlots: [], missingCodes: [], movedLast: false, warnings: [],
  };
}

function narrations(texts: string[], seconds: number[]): NarrationTake[] {
  return texts.map((text, lineIndex) => ({ lineIndex, text,
    durationUs: Math.round(seconds[lineIndex] * US), words: [] }));
}

function render(planValue: VoicePlan, materials: SchedulingSlotMaterial[], takes: NarrationTake[]) {
  const timeline = arrangeFormulaTime({ plan: planValue, materials, narrations: takes, judgment: null,
    scriptNumber: '1', copyIndex: 1 });
  const problems = validateFormulaShortFilm({ plan: planValue, timeline, materials });
  assert.deepEqual(problems, [], problems.join('；'));
  return timeline;
}

function assertWithin(timeline: ReturnType<typeof arrangeFormulaTime>, hard: Map<string, { inUs: number; outUs: number }>) {
  for (const clip of timeline.clips) {
    const range = hard.get(clip.assetId);
    assert(range, `missing hard range for ${clip.assetId}`);
    assert(clip.sourceInUs >= range.inUs, `${clip.assetId} in ${clip.sourceInUs} < ${range.inUs}`);
    assert(clip.sourceOutUs <= range.outUs, `${clip.assetId} out ${clip.sourceOutUs} > ${range.outUs}`);
    if (clip.kind === 'vo') {
      const sound = timeline.sounds.find(candidate => candidate.kind === 'source' && candidate.slotIndex === clip.slotIndex);
      if (sound) assert(sound.sourceOutUs <= range.outUs, `VO sound out ${sound.sourceOutUs} > ${range.outUs}`);
    }
  }
}

// Formula shot + action margin + tail fallback.
{
  const p1 = file('P1', { in: 0.5, out: 6, hardIn: 1, hardOut: 4,
    action: { start: 1, done: 3.9, end: 5 } });
  const materials = [material('P1', [p1])];
  const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
    lineIndexes: [0], dropped: false, substitution: null }], ['动作镜头读一秒二。']);
  const timeline = render(scriptPlan, materials, narrations(['动作镜头读一秒二。'], [1.2]));
  for (const clip of timeline.clips.filter(item => item.assetId === 'P1')) {
    assert.ok(clip.sourceOutUs <= 4 * US, `action + 0.5s must stop at the hard end, got ${clip.sourceOutUs}`);
  }
  assertWithin(timeline, new Map([['P1', { inUs: 1 * US, outUs: 4 * US }]]));
}

// Insert/gap filler path.
{
  const p1 = file('P1', { in: 0.2, out: 8, hardIn: 1, hardOut: 2.2 });
  const p2 = file('P2', { in: 0, out: 8, hardIn: 0.5, hardOut: 1.7 });
  const materials = [material('P1', [p1]), material('P2', [p2])];
  const scriptPlan = plan([{ kind: 'insert', lineIndexes: [0] }], ['没有公式画面的一行。']);
  const timeline = render(scriptPlan, materials, narrations(['没有公式画面的一行。'], [1]));
  assert.ok(timeline.clips.some(clip => clip.kind === 'filler' && clip.fillerCause === 'gap'));
  assertWithin(timeline, new Map([['P1', { inUs: 1 * US, outUs: 2_200_000 }],
    ['P2', { inUs: 500_000, outUs: 1_700_000 }]]));
}

// Substitute path.
{
  const s9 = file('S9', { in: 0.5, out: 6, hardIn: 2, hardOut: 3 });
  const substitution = { replacedCode: 'S2', from: 'same-kind' as const, file: s9 };
  const materials = [material('S2', []), material('S9', [s9])];
  const scriptPlan = plan([{ kind: 'shot', slotIndex: 1, logicalCode: 'S2', file: s9,
    lineIndexes: [0], dropped: false, substitution }], ['缺号替代读一秒。']);
  const timeline = render(scriptPlan, materials, narrations(['缺号替代读一秒。'], [1]));
  assert.equal(timeline.clips[0].kind, 'substitute');
  assertWithin(timeline, new Map([['S9', { inUs: 2 * US, outUs: 3 * US }]]));
}

// Ending/preferred pool and final fallback filler path.
{
  const e1 = file('E1', { in: 0.5, out: 8, hardIn: 3, hardOut: 4.25 });
  const materials = [material('E1', [e1])];
  const scriptPlan = plan([{ kind: 'ending', lineIndexes: [0] }], ['最后一句收尾。']);
  const timeline = render(scriptPlan, materials, narrations(['最后一句收尾。'], [1]));
  const ending = timeline.clips.filter(clip => clip.fillerCause === 'ending' || clip.kind === 'filler');
  assert.ok(ending.length > 0);
  assertWithin(timeline, new Map([['E1', { inUs: 3 * US, outUs: 4_250_000 }]]));
}

// VO source cutting and tail continuation.
{
  const vo = file('VO1', { duration: 8, in: 0.5, out: 7.5, hardIn: 1.5, hardOut: 4.5,
    speech: speech('实际台词', 2, 4) });
  const materials = [material('VO1', [vo], { vo: true, voLine: '实际台词' })];
  const scriptPlan = plan([{ kind: 'vo', slotIndex: 0, logicalCode: 'VO1', file: vo, role: 'anchor' }],
    ['实际台词'], 'mixed', [{ lineIndex: 0, logicalCode: 'VO1' }]);
  const timeline = render(scriptPlan, materials, []);
  assertWithin(timeline, new Map([['VO1', { inUs: 1_500_000, outUs: 4_500_000 }]]));
  const last = timeline.clips.at(-1)!;
  assert.equal(last.sourceOutUs, 4_480_000,
    'tail continuation reaches the last full frame inside the hard end');
  assert.equal(timeline.sounds.find(sound => sound.kind === 'source')!.sourceOutUs, 4_200_000,
    'VO audio stops at the speech range, not the extended picture');
}

// A speech range wider than the hard range cannot escape it.
{
  const vo = file('VO2', { duration: 8, in: 0.5, out: 7.5, hardIn: 1.5, hardOut: 4.5,
    speech: speech('超出硬边界的台词', 1.8, 5.2) });
  const materials = [material('VO2', [vo], { vo: true, voLine: '超出硬边界的台词' })];
  const scriptPlan = plan([{ kind: 'vo', slotIndex: 0, logicalCode: 'VO2', file: vo, role: 'anchor' }],
    ['超出硬边界的台词'], 'mixed', [{ lineIndex: 0, logicalCode: 'VO2' }]);
  const timeline = render(scriptPlan, materials, []);
  assertWithin(timeline, new Map([['VO2', { inUs: 1_500_000, outUs: 4_500_000 }]]));
  assert.equal(timeline.sounds.find(sound => sound.kind === 'source')!.sourceOutUs, 4_480_000);
  assert.equal(timeline.words[0].endUs, timeline.sounds[0].timelineEndUs, '连续台词的字幕不能比实际声音更长');
}

// 手动出点落在停顿后下一句话的头一个字里。不能留下半个字，也不能把字幕伸进配音。
{
  const original = speech('真皮沙发下一句', 1.24, 4.92);
  original.words = [
    { text: '真皮沙发', startUs: 1_240_000, endUs: 3_800_000 },
    { text: '下', startUs: 4_440_000, endUs: 4_720_000 },
    { text: '一句', startUs: 4_720_000, endUs: 4_920_000 },
  ];
  const vo = file('M73', { hardIn: 1.04, hardOut: 4.6, speech: original });
  const next = file('M27', { hardOut: 5 });
  const scriptPlan = plan([
    { kind: 'vo', slotIndex: 0, logicalCode: 'M73', file: vo, role: 'anchor' },
    { kind: 'shot', slotIndex: 1, logicalCode: 'M27', file: next, lineIndexes: [1], dropped: false, substitution: null },
  ], [original.text, '配音'], 'mixed', [{ lineIndex: 0, logicalCode: 'M73' }]);
  const timeline = render(scriptPlan, [material('M73', [vo], { vo: true }), material('M27', [next])],
    [{ lineIndex: 1, text: '配音', durationUs: 2 * US, words: [] }]);
  assert.equal(timeline.sounds[0].sourceOutUs, 4_000_000, '完整台词后留 0.2 秒');
  assert.equal(timeline.clips[0].sourceOutUs, timeline.sounds[0].sourceOutUs);
  assert.equal(timeline.sounds[1].timelineStartUs, timeline.sounds[0].timelineEndUs);
  assert.equal(timeline.sounds[0].text, '真皮沙发');
  assert.deepEqual(timeline.words.map(w => w.text), ['真皮沙发']);
  assert.equal(original.words.length, 3, '保留冻结的原声识别结果');
  assert.match(timeline.warnings.join(' '), /M73.*原声/);
  const onlyVoice = render(plan([scriptPlan.items[0]], [original.text], 'mixed', [{ lineIndex: 0, logicalCode: 'M73' }]),
    [material('M73', [vo], { vo: true })], []);
  assert.equal(onlyVoice.clips[0].sourceOutUs, onlyVoice.sounds[0].sourceOutUs, '片尾不能重新扩展已避开的原声区间');
}

// Unified narration uses the same frozen picture boundary; it adds no second trim.
{
  const vo = file('VO3', { duration: 8, in: 0.5, out: 7.5, hardIn: 1.5, hardOut: 4.5,
    speech: speech('统一配音台词', 2, 4) });
  const materials = [material('VO3', [vo], { vo: true, voLine: '统一配音台词' })];
  const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'VO3', file: vo,
    lineIndexes: [0], dropped: false, substitution: null }], ['统一配音台词'], 'narration');
  const timeline = render(scriptPlan, materials, narrations(['统一配音台词'], [1]));
  const clip = timeline.clips[0];
  assert.equal(clip.sourceInUs, 1_520_000,
    'unified narration starts at the first full frame inside the frozen hard in');
  assert.ok(clip.sourceOutUs <= 4_500_000);
  assert.equal(timeline.sounds.every(sound => sound.kind === 'narration'), true,
    'unified narration does not play or extend source sound');
  assertWithin(timeline, new Map([['VO3', { inUs: 1_500_000, outUs: 4_500_000 }]]));
}

// Borrowing extra source frames must also respect the hard end.
{
  const p1 = file('P1', { duration: 10, in: 0.5, out: 6, hardIn: 1, hardOut: 3 });
  const materials = [material('P1', [p1]), material('P9', [file('P9', { in: 0, out: 6, hardIn: 0.5, hardOut: 2 })])];
  const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
    lineIndexes: [0], dropped: false, substitution: null }], ['这一行读两秒四。']);
  const timeline = render(scriptPlan, materials, narrations(['这一行读两秒四。'], [2.4]));
  const shot = timeline.clips.find(clip => clip.assetId === 'P1')!;
  assert.ok(shot.sourceOutUs <= 3 * US, `borrow extension must not cross hard end, got ${shot.sourceOutUs}`);
  assertWithin(timeline, new Map([['P1', { inUs: 1 * US, outUs: 3 * US }],
    ['P9', { inUs: 500_000, outUs: 2 * US }]]));
}

// Final validation takes hardRange seriously even if a caller constructs a bad clip.
{
  const p1 = file('P1', { in: 1, out: 3, hardIn: 1, hardOut: 3 });
  const materials = [material('P1', [p1])];
  const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
    lineIndexes: [0], dropped: false, substitution: null }], ['一句。']);
  const timeline = render(scriptPlan, materials, narrations(['一句。'], [1]));
  timeline.clips[0].sourceOutUs = 3 * US + 40_000;
  timeline.clips[0].timelineEndFrame += 1;
  timeline.clips[0].timelineEndUs += 40_000;
  const problems = validateFormulaShortFilm({ plan: scriptPlan, timeline, materials });
  assert(problems.some(problem => problem.includes('有效片段') || problem.includes('hardRange')),
    JSON.stringify(problems));
}

// 02：新规则的统一 TakePolicy 与实际区间复验（纯计算排片/校验，不读库）。
{
  const { EDITORIAL_RULES_VERSION } = await import('../lib/live-mixcut/editorial/action-state-policy.ts');
  const policy = (candidateId: string, requiredUs: Array<[number, number]>,
    allowedUs: Array<[number, number]>, forbiddenUs: Array<[number, number]> = []) => ({
    version: 'take-policy/1' as const, candidateId, bindingId: `bind-${candidateId}`, factIds: ['f-1'],
    needKind: 'transition' as const,
    requiredEvidenceUs: requiredUs.map(([inUs, outUs]) => ({ inUs, outUs })),
    allowedWindowsUs: allowedUs.map(([inUs, outUs]) => ({ inUs, outUs })),
    forbiddenUs: forbiddenUs.map(([inUs, outUs]) => ({ inUs, outUs })),
  });
  const proofFile = (id: string, candidateId: string, range: {
    duration?: number; allowed: Array<[number, number]>; required: Array<[number, number]>;
    forbidden?: Array<[number, number]>;
  }): SchedulingFile => ({
    ...file(id, { duration: range.duration ?? 6, in: 0, out: range.duration ?? 6, hardIn: 0, hardOut: range.duration ?? 6 }),
    candidateId, bindingId: `bind-${candidateId}`, policy: policy(candidateId, range.required, range.allowed, range.forbidden),
  });
  const renderEditorial = (scriptPlan: VoicePlan, editorialMaterials: SchedulingSlotMaterial[],
    editorialTakes: NarrationTake[], lineTakes: import('../lib/live-mixcut/scheduling/types.ts').SchedulingLineTake[]) => {
    const timeline = arrangeFormulaTime({ plan: scriptPlan, materials: editorialMaterials, narrations: editorialTakes,
      judgment: null, scriptNumber: '1', copyIndex: 1, lineTakes, editorialRulesVersion: EDITORIAL_RULES_VERSION });
    const problems = validateFormulaShortFilm({ plan: scriptPlan, timeline, materials: editorialMaterials });
    assert.deepEqual(problems, [], problems.join('；'));
    return timeline;
  };

  // 人工指定占用同一原片的前 40 帧。无论它在自动句之前或之后，自动句只能接用后面的画面。
  for (const manualIndex of [0, 1]) {
    const texts = ['看看皮面', '看这纹理'];
    const source = proofFile('P1', 'cand-look', { allowed: [[0, 4 * US]], required: [] });
    const materials = [material('P1', [source])];
    const scriptPlan = plan(texts.map((_, slotIndex) => ({ kind: 'shot', logicalCode: 'P1', slotIndex, file: source,
      lineIndexes: [slotIndex], dropped: false, substitution: null })), texts);
    const takes = texts.map((text, lineIndex) => ({
      lineIndex, text, manual: lineIndex === manualIndex, missing: null, takeInUs: 0, takeOutUs: 4 * US,
      candidateId: source.candidateId, bindingId: source.bindingId, policy: source.policy, candidates: [source],
    }));
    const voices = texts.map((text, lineIndex) => ({ text, lineIndex, durationUs: 1_600_000,
      words: [{ text, startUs: 0, endUs: 1_500_000 }] }));
    for (const cutFitVersion of [CUT_FIT_VERSION, undefined]) {
      const timeline = arrangeFormulaTime({ plan: scriptPlan, materials, narrations: voices, lineTakes: takes,
        scriptNumber: '1', copyIndex: 1, judgment: null, editorialRulesVersion: EDITORIAL_RULES_VERSION, cutFitVersion });
      assert.deepEqual(timeline.lineGaps, []);
      const locked = timeline.clips[manualIndex], automatic = timeline.clips[1 - manualIndex];
      assert.deepEqual([locked.sourceInUs, locked.sourceOutUs], [0, 1_600_000], '自动镜头及尾延不能挤占人工画面');
      assert.equal(automatic.sourceInUs, 1_600_000, '只让自动镜头移动到相邻空闲范围');
      assert.deepEqual(validateFormulaShortFilm({ plan: scriptPlan, timeline, materials }), []);
      const duplicate = structuredClone(timeline);
      duplicate.clips[1 - manualIndex].sourceInUs -= 40_000;
      duplicate.clips[1 - manualIndex].sourceOutUs -= 40_000;
      assert.ok(validateFormulaShortFilm({ plan: scriptPlan, timeline: duplicate, materials })
        .some(problem => problem.includes('重复')), '最终校验拦截重复一帧的原片区间');
    }
  }

  // 人工选择安全窗中间的一截，前句只能取它之前的余量，连 0.5 秒借用也不能伸进人工范围。
  {
    const texts = ['看皮面', '看背面'];
    const source = proofFile('P1', 'cand-lock', { allowed: [[0, 3 * US]], required: [] });
    const materials = [material('P1', [source])];
    const scriptPlan = plan(texts.map((_, slotIndex) => ({ kind: 'shot', logicalCode: 'P1', slotIndex, file: source,
      lineIndexes: [slotIndex], dropped: false, substitution: null })), texts);
    const takes = texts.map((text, lineIndex) => ({
      lineIndex, text, manual: lineIndex === 1, missing: null, takeInUs: lineIndex ? 1_400_000 : 0, takeOutUs: 3 * US,
      candidateId: source.candidateId, bindingId: source.bindingId, policy: source.policy, candidates: [source],
    }));
    const timeline = renderEditorial(scriptPlan, materials, narrations(texts, [1.6, 1.6]), takes);
    assert.deepEqual(timeline.clips.map(clip => [clip.sourceInUs, clip.sourceOutUs]), [[0, 1_400_000], [1_400_000, 3_000_000]]);
    assert.deepEqual(timeline.lineGaps.map(gap => [gap.lineIndex, gap.timelineStartUs, gap.timelineEndUs]),
      [[0, 1_400_000, 1_600_000]], '余量不足时只给自动句留缺口');
  }

  // 一、借用 0.5 秒不能延入反向动作禁入区：只延到安全上限，不够且候选用尽留 short_take 缺口。
  {
    const p1 = proofFile('P1', 'cand-put', { allowed: [[800_000, 3_000_000]], required: [[1_000_000, 2_000_000]],
      forbidden: [[3_000_000, 5_500_000]] });
    const materials = [material('P1', [p1])];
    const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
      lineIndexes: [0], dropped: false, substitution: null }], ['放书这一句配音更长。']);
    const lineTakes = [{ lineIndex: 0, text: '放书这一句配音更长。', takeInUs: 800_000, takeOutUs: 3_000_000,
      missing: null, candidates: [p1], candidateId: 'cand-put', bindingId: 'bind-cand-put', policy: p1.policy }];
    const timeline = renderEditorial(scriptPlan, materials, narrations(['放书这一句配音更长。'], [2.5]), lineTakes);
    assert.equal(timeline.clips.length, 1, '借用被策略挡住后不插反向补镜，不足部分是缺口');
    assert.equal(timeline.clips[0]!.sourceInUs, 800_000);
    assert.equal(timeline.clips[0]!.sourceOutUs, 3_000_000);
    assert.equal(timeline.clips[0]!.editorialProof?.role, 'primary');
    assert.equal(timeline.lineGaps.length, 1);
    assert.equal(timeline.lineGaps[0]!.status, 'short_take');
    assert.equal(timeline.editorialRulesVersion, EDITORIAL_RULES_VERSION);
  }

  // 二、主镜不够一秒时，补镜只从合格候选的安全延续窗取，并带 continuation 证明。
  {
    const p1 = proofFile('P1', 'cand-put', { allowed: [[0, 2_200_000]], required: [[400_000, 1_200_000]] });
    const p2 = proofFile('P2', 'cand-hold', { allowed: [[3_500_000, 4_600_000]], required: [[3_500_000, 4_600_000]] });
    const materials = [material('P1', [p1]), material('P2', [p2])];
    const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
      lineIndexes: [0], dropped: false, substitution: null }], ['放稳以后继续读很久。']);
    const lineTakes = [{ lineIndex: 0, text: '放稳以后继续读很久。', takeInUs: 0, takeOutUs: 2_200_000,
      missing: null, candidates: [p1, p2], candidateId: 'cand-put', bindingId: 'bind-cand-put', policy: p1.policy }];
    const timeline = renderEditorial(scriptPlan, materials, narrations(['放稳以后继续读很久。'], [3.4]), lineTakes);
    const filler = timeline.clips.find(clip => clip.kind === 'filler')!;
    assert.ok(filler, '超过半秒的余量必须用本句合格候选补镜');
    assert.equal(filler.editorialProof?.role, 'continuation');
    assert.equal(filler.editorialProof?.candidateId, 'cand-hold');
    assert.ok(filler.sourceInUs >= 3_500_000 && filler.sourceOutUs <= 4_600_000, '补镜只在自己的安全窗内');
    assert.equal(timeline.lineGaps[0]?.status, 'short_take');
  }

  // 三、收尾/尾延：只延到安全窗与禁入区的上限；仍不够时不伪造结尾画面。
  {
    const p1 = proofFile('P1', 'cand-put', { allowed: [[0, 3_000_000]], required: [[1_000_000, 2_000_000]],
      forbidden: [[2_200_000, 3_000_000]] });
    const materials = [material('P1', [p1])];
    const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
      lineIndexes: [0], dropped: false, substitution: null }], ['放稳后留一点收尾。']);
    const lineTakes = [{ lineIndex: 0, text: '放稳后留一点收尾。', takeInUs: 1_000_000, takeOutUs: 2_000_000,
      missing: null, candidates: [p1], candidateId: 'cand-put', bindingId: 'bind-cand-put', policy: p1.policy }];
    const timeline = renderEditorial(scriptPlan, materials, narrations(['放稳后留一点收尾。'], [1.0]), lineTakes);
    const clip = timeline.clips[0]!;
    assert.equal(clip.kind, 'shot');
    assert.ok(clip.sourceOutUs <= 2_200_000, `尾延不能进入 2.2s 后的反向禁入区，实际 ${clip.sourceOutUs}`);
    assert.ok(clip.sourceOutUs > 2_000_000, '合法余量仍可使用');
    assert.equal(timeline.clips.length, 1, '没有安全延续窗时不追加未验证结尾画面');
    // validate 兜底：事后把实际出点改到 hardRange 内但落入反向动作，必须报复验违规。
    clip.sourceOutUs = 2_400_000;
    clip.timelineEndFrame += 5;
    clip.timelineEndUs = Math.round(clip.timelineEndFrame * 1_000_000 / 25);
    const problems = validateFormulaShortFilm({ plan: scriptPlan, timeline, materials });
    assert.ok(problems.some(problem => problem.includes('最终取段复验')), JSON.stringify(problems));
    assert.ok(problems.some(problem => problem.includes('禁入') || problem.includes('反向')), JSON.stringify(problems));
  }

  // 四、替代镜头同样携带最终证明；旧无 policy 输入保持旧行为。
  {
    const sub = proofFile('S9', 'cand-sub', { allowed: [[800_000, 2_500_000]], required: [[1_000_000, 1_400_000]] });
    const subMaterial = material('S9', [sub]);
    const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'S2', file: sub,
      lineIndexes: [0], dropped: false, substitution: { replacedCode: 'S2', from: 'same-kind', file: sub } }],
    ['缺号替代读一秒。']);
    const lineTakes = [{ lineIndex: 0, text: '缺号替代读一秒。', takeInUs: 1_000_000, takeOutUs: 1_400_000,
      missing: null, candidates: [sub], candidateId: 'cand-sub', bindingId: 'bind-cand-sub', policy: sub.policy }];
    const timeline = renderEditorial(scriptPlan, [material('S2', []), subMaterial],
      narrations(['缺号替代读一秒。'], [1.0]), lineTakes);
    const clip = timeline.clips[0]!;
    assert.equal(clip.kind, 'substitute');
    assert.equal(clip.editorialProof?.role, 'primary');
    assert.equal(clip.editorialProof?.candidateId, 'cand-sub');
    assert.ok(clip.sourceInUs >= 800_000 && clip.sourceOutUs <= 2_500_000);
    // 旧输入没有 policy/editorial：沿用旧硬边界取段，不需要新证明。
    const legacyFile = file('L1', { in: 0.5, out: 4, hardIn: 1, hardOut: 3 });
    const legacyPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'L1', file: legacyFile,
      lineIndexes: [0], dropped: false, substitution: null }], ['旧规则仍照常取段。']);
    const legacyTimeline = arrangeFormulaTime({ plan: legacyPlan, materials: [material('L1', [legacyFile])],
      narrations: narrations(['旧规则仍照常取段。'], [1]), judgment: null, scriptNumber: '1', copyIndex: 1 });
    assert.equal(legacyTimeline.clips.some(clip => clip.editorialProof), false);
    assert.deepEqual(validateFormulaShortFilm({ plan: legacyPlan, timeline: legacyTimeline,
      materials: [material('L1', [legacyFile])] }), []);
  }
}

// 04 切点规划同样受冻结硬边界约束：主镜在 hardRange/useful 内对齐关键词，余下只用同句候选补镜。
{
  const USLocal = 1_000_000;
  const text = '现在把书放好，看看效果怎么样。';
  const narrationWords = [...text].map((piece, index) => ({
    text: piece, startUs: Math.round(index * 3_200_000 / [...text].length),
    endUs: Math.round((index + 1) * 3_200_000 / [...text].length),
  }));
  const p1 = file('P1', { duration: 6, in: 0.5, out: 6, hardIn: 1, hardOut: 4.5, action: { start: 2, done: 3.2, end: 3.8 } });
  const p2 = file('P2', { duration: 3, in: 0.5, out: 2.2, hardIn: 0.6, hardOut: 2.0 });
  const materials = [material('P1', [p1]), material('P2', [p2])];
  const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
    lineIndexes: [0], dropped: false, substitution: null }], [text]);
  const lineTakes: SchedulingLineTake[] = [{ lineIndex: 0, text, missing: null, takeInUs: 1_000_000, takeOutUs: 3_800_000,
    candidates: [p1, p2], need: { subject: '书', detail: null, action: '放' } }];
  const narrations: NarrationTake[] = [{ lineIndex: 0, text, durationUs: 3_200_000, words: narrationWords }];
  const renderWith = (cutFit: boolean) => arrangeFormulaTime({ plan: scriptPlan, materials, narrations, judgment: null,
    scriptNumber: '1', copyIndex: 1, lineTakes, ...(cutFit ? { cutFitVersion: CUT_FIT_VERSION } : {}) });
  const legacy = renderWith(false);
  const timeline = renderWith(true);
  assert.deepEqual(validateFormulaShortFilm({ plan: scriptPlan, timeline, materials }), []);
  assert.equal(timeline.cutFitVersion, CUT_FIT_VERSION);
  const main = timeline.clips[0];
  assert.equal(main.assetId, 'P1');
  assert.equal(main.sourceInUs, 48 * 40_000);
  assert.equal(main.sourceOutUs, 95 * 40_000);
  assert.ok(main.sourceInUs >= 1 * USLocal && main.sourceOutUs <= 4_500_000, '新主镜不出硬边界');
  assert.ok(main.sourceOutUs - 3_200_000 >= 13 * 40_000, '仍留 0.5 秒完成余量');
  const filler = timeline.clips.find(clip => clip.kind === 'filler')!;
  assert.ok(filler);
  assert.equal(filler.assetId, 'P2');
  assert.ok(filler.sourceInUs >= 600_000 && filler.sourceOutUs <= 2_000_000, '补镜只在自己的硬边界/候选窗内');
  assert.equal(filler.sourceOutUs, 2_000_000, '收尾延长也停在补镜的硬边界上');
  assert.equal(filler.timelineEndFrame - filler.timelineStartFrame, 35, '33 帧补镜 + 2 帧合法收尾');
  assert.equal(timeline.clips.length, 2, '尾延用尽后不从头再播放本句补镜');
  assert.ok(filler.timelineEndFrame - filler.timelineStartFrame >= 25, '补镜至少一秒');
  assert.equal(main.timelineEndFrame - main.timelineStartFrame + 33, 80, '主镜 + 补镜刚好读完本句');
  assert.deepEqual(timeline.sounds, legacy.sounds, '只改画面切点，声音起止不变');
  assert.deepEqual(timeline.words, legacy.words, '逐字时间不变');
  assert.equal(timeline.cutDecisions?.length, 1);
  assert.equal(timeline.cutDecisions![0].sourceInUs, 1_920_000);
  assert.equal(timeline.cutDecisions![0].sourceOutUs, 3_800_000);
  assert.equal(timeline.cutDecisions![0].doneUs, 3_200_000);
  assert.equal(timeline.cutDecisions![0].holdFrames, 13);
  for (let index = 1; index < timeline.clips.length; index += 1) {
    assert.equal(timeline.clips[index].timelineStartFrame, timeline.clips[index - 1].timelineEndFrame);
  }
}

// 04 + 02 policy：借用也走同一策略；策略允许才延出点，完成余量/禁入区/证据覆盖都按最终区间复验。
{
  const makePolicy = (candidateId: string, requiredUs: Array<[number, number]>, allowedUs: Array<[number, number]>,
    forbiddenUs: Array<[number, number]> = []): TakePolicy => ({
    version: 'take-policy/1', candidateId, bindingId: `bind-${candidateId}`, factIds: ['fact-1'], needKind: 'transition',
    requiredEvidenceUs: requiredUs.map(([inUs, outUs]) => ({ inUs, outUs })),
    allowedWindowsUs: allowedUs.map(([inUs, outUs]) => ({ inUs, outUs })),
    forbiddenUs: forbiddenUs.map(([inUs, outUs]) => ({ inUs, outUs })),
  });
  const text = '把书放好，看看效果怎么样。';
  const narrationWords = [...text].map((piece, index) => ({
    text: piece, startUs: Math.round(index * 3_200_000 / [...text].length),
    endUs: Math.round((index + 1) * 3_200_000 / [...text].length),
  }));
  const build = (policyValue: TakePolicy) => {
    const p1: SchedulingFile = { ...file('P1', { duration: 6, in: 0, out: 6, hardIn: 0, hardOut: 6,
      action: { start: 1, done: 2, end: 4 } }), candidateId: 'cand-P1', bindingId: policyValue.bindingId, policy: policyValue };
    const materials = [material('P1', [p1])];
    const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'P1', file: p1,
      lineIndexes: [0], dropped: false, substitution: null }], [text]);
    const lineTakes: SchedulingLineTake[] = [{ lineIndex: 0, text, missing: null, takeInUs: 1_000_000, takeOutUs: 3_800_000,
      candidates: [p1], candidateId: 'cand-P1', bindingId: policyValue.bindingId, policy: policyValue,
      need: { subject: '书', detail: null, action: '放' } }];
    const narrations: NarrationTake[] = [{ lineIndex: 0, text, durationUs: 3_200_000, words: narrationWords }];
    return { p1, materials, scriptPlan, lineTakes, narrations };
  };
  // 借用 10 帧到策略允许窗上界 4.2s，且仍覆盖证据、留足余量。
  {
    const allowed = makePolicy('cand-P1', [[1_000_000, 2_000_000]], [[800_000, 4_200_000]]);
    const { materials, scriptPlan, lineTakes, narrations } = build(allowed);
    const timeline = arrangeFormulaTime({ plan: scriptPlan, materials, narrations, judgment: null,
      scriptNumber: '1', copyIndex: 1, lineTakes, cutFitVersion: CUT_FIT_VERSION,
      editorialRulesVersion: 'action-state-evidence/1' });
    assert.deepEqual(validateFormulaShortFilm({ plan: scriptPlan, timeline, materials }), []);
    assert.equal(timeline.cutFitVersion, CUT_FIT_VERSION);
    assert.equal(timeline.editorialRulesVersion, 'action-state-evidence/1');
    const clip = timeline.clips[0];
    assert.equal(clip.sourceInUs, 1_000_000);
    assert.equal(clip.sourceOutUs, 4_200_000, '借用延到策略允许窗上界即停');
    assert.equal(clip.editorialProof?.role, 'primary');
    assert.deepEqual(timeline.cutDecisions?.[0] && { borrowed: timeline.cutDecisions[0].borrowedFrames,
      sourceOutUs: timeline.cutDecisions[0].sourceOutUs }, { borrowed: 10, sourceOutUs: 4_200_000 });
    assert.match(timeline.cutDecisions![0].reason, /借用/);
    assert.deepEqual(timeline.sounds.map(sound => [sound.timelineStartFrame, sound.timelineEndFrame]), [[0, 80]]);
    assert.equal(timeline.sounds[0].timelineEndUs, 3_200_000);
  }
  // 策略窗不足一秒尾差（4.0s 前就结束）：没有合法借用/补镜 → 整句回旧规则，旧新规则按缺口处理，不造静帧。
  {
    const tight = makePolicy('cand-P1', [[1_000_000, 2_000_000]], [[800_000, 3_800_000]]);
    const { materials, scriptPlan, lineTakes, narrations } = build(tight);
    const timeline = arrangeFormulaTime({ plan: scriptPlan, materials, narrations, judgment: null,
      scriptNumber: '1', copyIndex: 1, lineTakes, cutFitVersion: CUT_FIT_VERSION,
      editorialRulesVersion: 'action-state-evidence/1' });
    assert.deepEqual(validateFormulaShortFilm({ plan: scriptPlan, timeline, materials }), []);
    assert.equal(timeline.cutFitVersion, undefined, '规划不出就整句不产出切点计划');
    assert.equal(timeline.cutDecisions, undefined);
    assert.ok(timeline.lineGaps.length > 0 && timeline.lineGaps[0].status === 'short_take', '旧新规则路径按缺口留下声音');
    assert.equal(timeline.sounds.length, 1);
    assert.equal(timeline.sounds[0].timelineStartFrame, 0);
    assert.equal(timeline.sounds[0].timelineEndUs, 3_200_000);
    for (const clip of timeline.clips) {
      assert.ok(clip.sourceOutUs - clip.sourceInUs > 0);
      assert.ok(clip.sourceOutUs <= 6 * 1_000_000 && clip.sourceOutUs - clip.sourceInUs > 0);
      if (clip.editorialProof) {
        assert.equal(clip.editorialProof.policy.bindingId, 'bind-cand-P1');
      }
    }
  }
}

// 04：替代镜头也走同一词级切点规划，输出 kind 仍为 substitute 且只切画面。
{
  const text = '把书放好，看效果。';
  const narrationWords = [...text].map((piece, index) => ({
    text: piece, startUs: Math.round(index * 2_400_000 / [...text].length),
    endUs: Math.round((index + 1) * 2_400_000 / [...text].length),
  }));
  const sub = file('S9', { duration: 6, in: 0.5, out: 6, hardIn: 0.8, hardOut: 4, action: { start: 1.5, done: 2.4, end: 3.5 } });
  const materials = [material('S2', []), material('S9', [sub])];
  const scriptPlan = plan([{ kind: 'shot', slotIndex: 0, logicalCode: 'S2', file: sub, lineIndexes: [0], dropped: false,
    substitution: { replacedCode: 'S2', from: 'same-kind', file: sub } }], [text]);
  const lineTakes: SchedulingLineTake[] = [{ lineIndex: 0, text, missing: null, takeInUs: 1_000_000, takeOutUs: 3_800_000,
    candidates: [sub], need: { subject: '书', detail: null, action: '放' } }];
  const narrations: NarrationTake[] = [{ lineIndex: 0, text, durationUs: 2_400_000, words: narrationWords }];
  const timeline = arrangeFormulaTime({ plan: scriptPlan, materials, narrations, judgment: null,
    scriptNumber: '1', copyIndex: 1, lineTakes, cutFitVersion: CUT_FIT_VERSION });
  assert.deepEqual(validateFormulaShortFilm({ plan: scriptPlan, timeline, materials }), []);
  const clip = timeline.clips[0];
  assert.equal(clip.kind, 'substitute');
  assert.equal(timeline.cutFitVersion, CUT_FIT_VERSION);
  const decision = timeline.cutDecisions![0];
  assert.equal(decision.lineIndexes[0], 0);
  assert.ok(clip.sourceInUs >= 800_000 && clip.sourceOutUs <= 4_000_000);
  assert.equal(decision.timelineEndFrame - decision.timelineStartFrame, 60, '主镜时长等于本句配音 60 帧');
  assert.ok(clip.timelineEndFrame - clip.timelineStartFrame >= 60, '之后只允许原规则收尾延长');
  assert.equal(timeline.sounds[0].timelineEndUs, 2_400_000);
  assert.deepEqual(timeline.words.map(word => [word.startUs, word.endUs]),
    narrationWords.map(word => [word.startUs, word.endUs]));
}

console.log('scheduling hard-range: formula/insert/substitute/ending/VO/borrow/validation passed');
console.log('02 排片最终区间复验：borrow/补镜/尾延/替代/validate 兜底通过');
console.log('04 切点规划硬边界/策略借用/回退/替代：通过');
