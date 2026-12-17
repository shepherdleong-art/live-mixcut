/**
 * 排片计算（任务 03）的自动测试。
 * 只用编造的脚本和素材，不放真实文案；不起数据库、不调模型。
 */
import assert from 'node:assert/strict';
import {
  arrangeFormulaTime, assignFormulaVoice, estimatedSpeechUs, framesToMicroseconds, microsecondsToFrames,
  rotationIndex, validateFormulaShortFilm, CUT_FIT_VERSION,
  type NarrationTake, type SchedulingFile, type SchedulingInput, type SchedulingJudgment,
  type SchedulingLineTake, type SchedulingSlotMaterial, type SchedulingSpeech, type SchedulingWord,
  type SchedulingUnifiedNarration,
} from '../lib/live-mixcut/scheduling/index.ts';
import { buildFormulaSchedulePlan, withFormulaFrozenActions } from '../lib/live-mixcut/formula/schedule.ts';
import type { FormulaGenerationRequest } from '../lib/live-mixcut/formula/generation.ts';

const US = 1_000_000;

function file(assetId: string, options: { in?: number; out?: number; duration?: number; speech?: SchedulingSpeech | null;
  action?: { start: number; done: number | null; end?: number; seen?: boolean } | null } = {}): SchedulingFile {
  return {
    assetId, contentFingerprint: `fp-${assetId}`, fileName: `${assetId}.mp4`, logicalCode: assetId,
    durationUs: Math.round((options.duration ?? 6) * US),
    usableInUs: Math.round((options.in ?? 1) * US),
    usableOutUs: Math.round((options.out ?? 5) * US),
    speech: options.speech ?? null,
    ...(options.action === undefined ? {} : { action: options.action === null ? null : {
      startUs: Math.round(options.action.start * US),
      doneUs: options.action.done === null ? null : Math.round(options.action.done * US),
      endUs: Math.round((options.action.end ?? options.action.done ?? options.action.start) * US),
      seen: options.action.seen ?? true,
    } }),
  };
}

function material(code: string, files: SchedulingFile[], options: {
  voLine?: string; wide?: boolean; wideExperience?: boolean; folders?: SchedulingSlotMaterial['folders'];
} = {}): SchedulingSlotMaterial {
  return { logicalCode: code, kind: code.replace(/\d+$/, ''), files, isVo: /^VO/i.test(code),
    voLine: options.voLine ?? null, wide: options.wide ?? false, wideExperience: options.wideExperience ?? false,
    folders: options.folders };
}

function words(text: string, startUs: number, endUs: number): SchedulingWord[] {
  const pieces = [...text];
  const step = Math.max(1, Math.round((endUs - startUs) / Math.max(1, pieces.length)));
  return pieces.map((piece, index) => ({ text: piece, startUs: startUs + index * step,
    endUs: index === pieces.length - 1 ? endUs : startUs + (index + 1) * step }));
}

function speech(text: string, start: number, end: number, extra: { head?: number; tail?: number } = {}): SchedulingSpeech {
  return { text, startUs: Math.round(start * US), endUs: Math.round(end * US),
    words: words(text, Math.round(start * US), Math.round(end * US)),
    headCutEndUs: extra.head === undefined ? null : Math.round(extra.head * US),
    tailCutStartUs: extra.tail === undefined ? null : Math.round(extra.tail * US) };
}

function takes(plan: ReturnType<typeof assignFormulaVoice>, seconds: number | ((lineIndex: number) => number)): NarrationTake[] {
  return plan.lines.filter(line => !line.fate).map(line => ({
    lineIndex: line.index, text: line.text,
    durationUs: Math.round((typeof seconds === 'number' ? seconds : seconds(line.index)) * US),
    words: [],
  }));
}

function build(input: SchedulingInput, seconds: number | ((lineIndex: number) => number)) {
  const plan = assignFormulaVoice(input);
  const timeline = arrangeFormulaTime({ plan, materials: input.materials, narrations: takes(plan, seconds),
    judgment: input.judgment, scriptNumber: input.script.scriptNumber, copyIndex: input.script.copyIndex });
  const problems = validateFormulaShortFilm({ plan, timeline, materials: input.materials });
  assert.deepEqual(problems, [], '规矩 h 必须全部通过');
  return { plan, timeline };
}

function baseInput(overrides: Partial<SchedulingInput> & Pick<SchedulingInput, 'script' | 'materials'>): SchedulingInput {
  return { judgment: null, voiceMode: 'mixed', ...overrides };
}

// ⓪ 旧定声音阶段只存了 5 秒保护；排时间必须用冻结生成请求里的完整动作打点覆盖它。
{
  const oldFile = { ...file('P76', { in: 3.6, out: 31.05 }), protectedOutUs: 5_000_000 };
  const request = { input: {
    materialNotes: [{ bindingId: 'binding-p76', analysis: { action: {
      startUs: 3_600_000, doneUs: 30_600_000, endUs: 31_050_000, seen: true,
    } } }],
    materialIndex: { bindings: [{ id: 'binding-p76', assetId: 'P76' }] },
  } } as unknown as FormulaGenerationRequest;
  const [enriched] = withFormulaFrozenActions([material('P76', [oldFile])], request);
  assert.ok(enriched);
  assert.ok(enriched.files[0]);
  assert.deepEqual(enriched.files[0].action,
    { startUs: 3_600_000, doneUs: 30_600_000, endUs: 31_050_000, seen: true });
}

// ① 普通的一行一个镜头。
{
  const materials = [material('S1', [file('S1')]), material('S2', [file('S2')]), material('S3', [file('S3')])];
  const input = baseInput({ script: { scriptNumber: '1', copyIndex: 1, lines: ['第一句文案。', '第二句文案。', '第三句文案。'], codes: ['S1', 'S2', 'S3'] }, materials });
  const { plan, timeline } = build(input, 2);
  assert.equal(plan.lines.length, 3);
  assert.ok(plan.lines.every(line => line.fate === null));
  assert.deepEqual(plan.items.map(item => item.kind), ['shot', 'shot', 'shot']);
  assert.deepEqual(timeline.clips.map(clip => clip.logicalCode), ['S1', 'S2', 'S3']);
  assert.equal(timeline.clips.filter(clip => clip.kind === 'filler').length, 0);
  // 3 句 × 2 秒 + 0.75 秒收尾。
  assert.equal(timeline.totalDurationUs, 169 * 40_000, '成片时长以读完为准，最后多放 0.76 秒收尾');
}

// 细节句配音比主镜头长，既不能提前切到全景，也不能用全景补镜。
for (const seconds of [2.6, 3.4]) {
  const materials = [
    material('S1', [{ ...file('S1', { in: 0, out: 2 }), visualEvidence: '皮面特写' }]),
    material('S2', [{ ...file('S2'), visualEvidence: '客厅整体外观' }], { wide: true }),
    material('S3', [{ ...file('S3'), visualEvidence: '皮质靠包局部，展示表面纹理' }]),
  ];
  const input = baseInput({ script: { scriptNumber: '1', copyIndex: 1,
    lines: ['这皮面谁懂啊', '客厅看起来更大了'], codes: ['S1', 'S2'] }, materials });
  const { timeline } = build(input, i => i === 0 ? seconds : 2);
  assert.deepEqual(timeline.clips.slice(0, 3).map(clip => clip.assetId), ['S1', 'S3', 'S2']);
  assert.ok(timeline.clips[2].timelineStartUs >= seconds * US);
}

// 本句 2 秒主镜头接 1 秒补镜，排序第一是刚播放过的主镜头，另一位候选不在前排。
{
  const materials = ['S1','S2','S3'].map(code => material(code, [{ ...file(code, { in: 0, out: 2 }),
    visualEvidence: '皮面颗粒纹理特写' }]));
  const input = baseInput({ script: { scriptNumber: '2', copyIndex: 1, lines: ['面料用头层牛皮', '皮纹近看清晰'],
    codes: ['S1','S2'] }, materials,
    judgment: { similar: [], bestVo: null, related: [{ lineIndex: 0, assetIds: ['S1','S2'] }] } });
  const { timeline } = build(input, i => i === 0 ? 3 : 1);
  assert.deepEqual(timeline.clips.slice(0, 3).map(c=>c.assetId), ['S1','S3','S2'], '不得回放刚结束的原片或抢占下一镜');
}

// 触摸没有明确的做完时刻时，不能把动作开始前的空坐垫当作触摸画面。
{
  const materials = [material('M61', [{ ...file('M61', { in: 0.28, out: 4.12,
    action: { start: 1.75, done: null, end: 5.5 } }), visualEvidence: '手掌抚摸皮面特写' }])];
  const input = baseInput({ script: { scriptNumber: '1', copyIndex: 1, lines: ['摸着细腻亲肤'], codes: ['M61'] }, materials });
  const { timeline } = build(input, 1.64);
  // 1.64 秒配音加 0.76 秒收尾，出点最多 4.12 秒，最迟只能从 1.72 秒开始。
  assert.equal(timeline.clips[0].sourceInUs, 1_720_000);
  assert.ok(timeline.clips[0].sourceOutUs <= 4_120_000);
}

// 同批次另一条已经用了首选补镜时，取同样能看到皮面的另一份原片。
{
  const materials = ['S1','S2','S3'].map(code => material(code, [{ ...file(code, { in: 0, out: code === 'S1' ? 2 : 5 }),
    visualEvidence: '皮面颗粒纹理特写' }]));
  const input = baseInput({ script: { scriptNumber: '2', copyIndex: 1, lines: ['皮面纹理'], codes: ['S1'] }, materials,
    judgment: { similar: [], bestVo: null, related: [{ lineIndex: 0, assetIds: ['S2','S3'] }] } });
  const plan = assignFormulaVoice(input);
  const timeline = arrangeFormulaTime({ plan, materials, narrations: takes(plan, 3), judgment: input.judgment,
    scriptNumber: '2', copyIndex: 1, batchUsage: { ordinal: 1, byCode: new Map([['S2',{ count: 1, before: 1 }]]) } });
  assert.equal(timeline.clips[1].assetId, 'S3');
}

// 不同成片补尾时，不能一律退回素材池第一份。
{
  const materials = [material('S1', [file('S1', { in: 0, out: 2 })]),
    material('S2', [file('S2')]), material('S3', [file('S3')])];
  const input = baseInput({ script: { scriptNumber: '1', copyIndex: 1, lines: ['客厅搭配'], codes: ['S1'] }, materials });
  const plan = assignFormulaVoice(input);
  const tail = (ordinal: number) => arrangeFormulaTime({ plan, materials, narrations: takes(plan, 2),
    judgment: null, scriptNumber: '1', copyIndex: ordinal + 1, batchUsage: { ordinal, byCode: new Map() } }).clips.at(-1)!;
  assert.notEqual(tail(0).assetId, tail(1).assetId);
}

// 必须共用一条静态展示时，在边界内错开源区间。完成动作的镜头仍保留动作落点。
for (const action of [undefined, { start: 2, done: 4, end: 5 }]) {
  const materials = [material('S1', [file('S1', { in: 1, out: 7, duration: 8, action })])];
  const input = baseInput({ script: { scriptNumber: '1', copyIndex: 1, lines: ['展示'], codes: ['S1'] }, materials });
  const plan = assignFormulaVoice(input);
  const take = (ordinal: number) => arrangeFormulaTime({ plan, materials, narrations: takes(plan, 2),
    judgment: null, scriptNumber: '1', copyIndex: ordinal + 1,
    batchUsage: { ordinal, byCode: new Map([['S1', { count: 2, before: ordinal }]]) } }).clips[0];
  const a = take(0), b = take(1);
  if (action) assert.equal(b.sourceInUs, a.sourceInUs);
  else assert.ok(b.sourceInUs >= a.sourceOutUs, '相同素材足够长时不重叠');
  assert.ok(b.sourceOutUs <= 7 * US);
}

// 同一批的第二条也要遵守逐句匹配的取段，不能为了错开画面把它移到有效片段末尾。
{
  const source = file('S1', { in: 1, out: 7, duration: 8 });
  const materials = [material('S1', [source])];
  const input = baseInput({ script: { scriptNumber: '1', copyIndex: 2, lines: ['展示'], codes: ['S1'] }, materials });
  const plan = assignFormulaVoice(input);
  const timeline = arrangeFormulaTime({ plan, materials, narrations: takes(plan, 2),
    judgment: null, scriptNumber: '1', copyIndex: 2,
    lineTakes: [{ lineIndex: 0, text: '展示', takeInUs: 2 * US, takeOutUs: 4 * US, missing: null, candidates: [source] }],
    batchUsage: { ordinal: 1, byCode: new Map([['S1', { count: 2, before: 1 }]]) } });
  assert.equal(timeline.clips[0].sourceInUs, 2 * US);
  assert.equal(timeline.clips[0].sourceOutUs, 4 * US);
  assert.deepEqual(timeline.clips[0].lineIndexes, [0]);
}

// 前一句缺不到一秒的画面，后一个公式镜头可以提前进入；配音仍在原句读完后交接。
{
  const materials = [material('S1', [file('S1', { in: 1, out: 4.92 })]),
    material('S2', [file('S2', { in: 1, out: 9, duration: 10 })])];
  const input = baseInput({ script: { scriptNumber: '3', copyIndex: 1,
    lines: ['第一句。', '第二句。'], codes: ['S1', 'S2'] }, materials });
  const { timeline } = build(input, i => i === 0 ? 4.656 : 3);
  assert.deepEqual(timeline.clips.map(c => c.logicalCode), ['S1', 'S2']);
  assert.equal(timeline.clips[1].timelineStartUs, 3.92 * US);
  assert.equal(timeline.sounds[1].timelineStartFrame, 117);
  assert.deepEqual(timeline.clips[1].lineIndexes, [0, 1]);
  assert.ok(!timeline.marks.some(mark => mark.type === 'filler'));
}

// 连续短句共用相邻画面的余量，不改变它们的配音起点或后续口播同步。
{
  const materials = ['S1', 'S2', 'S3', 'S4'].map(code => material(code, [file(code)]));
  materials.push(material('VO1', [file('VO1', { speech: speech('现场原话', 1, 3) })], { voLine: '现场原话' }));
  const input = baseInput({ script: { scriptNumber: '14', copyIndex: 1,
    lines: ['床！', '床！', '实木床。', '比较长的一句。', '现场原话'],
    codes: materials.map(m => m.logicalCode) }, materials });
  const { timeline } = build(input, i => [1.08, 1.6, 1.52, 3][i]);
  assert.ok(timeline.clips.every(c => c.timelineEndFrame - c.timelineStartFrame >= 38));
  assert.deepEqual(timeline.sounds.slice(0, 4).map(s => s.timelineStartFrame), [0, 27, 67, 105]);
  const vo = timeline.clips.find(c => c.kind === 'vo')!;
  const source = timeline.sounds.find(s => s.kind === 'source')!;
  assert.equal(vo.timelineStartFrame, source.timelineStartFrame);
  assert.equal(vo.sourceInUs, source.sourceInUs);
}

// ①.1 落在动作做完：G3 的配音 3.84 秒、做完 5.00 秒，镜头取 1.20～5.04 秒。
{
  const materials = [material('G3', [file('G3', { in: 0, out: 5.04, duration: 6,
    action: { start: 0, done: 5 } })]), material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '1', copyIndex: 1, lines: ['撕开假皮看材质。', '后面还有一句。'],
    codes: ['G3', 'S1'] }, materials });
  const { timeline } = build(input, index => index === 0 ? 3.84 : 1);
  const shot = timeline.clips.find(clip => clip.logicalCode === 'G3')!;
  assert.equal(shot.sourceInUs, Math.round(1.2 * US));
  assert.equal(shot.sourceOutUs, Math.round(5.04 * US), '结尾齐有效片段结尾，开头按配音长度倒推');
  assert.equal(shot.timelineEndFrame - shot.timelineStartFrame, 96, '镜头与这行配音等长；收尾留在最后一句之后');
}

// ①.2 P76 的长动作不再被 5 秒保护截断：取到沙发落地的 30.60 秒附近。
{
  const materials = [material('P76', [file('P76', { in: 3.6, out: 31.05, duration: 31.1,
    action: { start: 3.6, done: 30.6, end: 31.05 } })]), material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '2', copyIndex: 1, lines: ['把沙发搬到位置。', '后面还有一句。'],
    codes: ['P76', 'S1'] }, materials });
  const { timeline } = build(input, index => index === 0 ? 2.26 : 1);
  const shot = timeline.clips.find(clip => clip.logicalCode === 'P76')!;
  assert.ok(shot.sourceOutUs >= 31 * US, `出点应到动作做完附近，实际 ${shot.sourceOutUs}`);
  assert.ok(shot.sourceInUs > 28 * US, `不应再从素材开头取，实际 ${shot.sourceInUs}`);
  assert.ok(shot.timelineEndFrame - shot.timelineStartFrame <= microsecondsToFrames(2.26 * US) + 1,
    '镜头不能为了动作保护比配音长出超过一帧');
  const orderedSounds = [...timeline.sounds].sort((left, right) => left.timelineStartUs - right.timelineStartUs);
  assert.ok(orderedSounds.slice(1).every((sound, index) => sound.timelineStartUs - orderedSounds[index].timelineEndUs <= 1 * US),
    '动作保护不再在相邻两句声音之间留下超过 1 秒的空档');
}

// ①.3 S72 当补镜：动作有明确做完时间时，取动作结束附近，不取做完后的静止段。
{
  const materials = [material('P1', [file('P1', { in: 1, out: 3 })]),
    material('S72', [file('S72', { in: 6, out: 13.92, duration: 14,
      action: { start: 6, done: 9.9, end: 13.92 } })]), material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '3', copyIndex: 1, lines: ['这一行要读四秒四。', '后面还有一句。'],
    codes: ['P1', 'S1'] }, materials,
  judgment: { similar: [], bestVo: null, related: [{ lineIndex: 0, assetIds: ['S72'] }] } });
  const { timeline } = build(input, index => index === 0 ? 4.4 : 1);
  const filler = timeline.clips.find(clip => clip.kind === 'filler')!;
  assert.ok(filler.sourceOutUs >= Math.round(10.3 * US) && filler.sourceOutUs <= Math.round(10.5 * US),
    `补镜结尾应在做完后 0.5 秒附近，实际 ${filler.sourceOutUs}`);
  assert.ok(filler.sourceInUs < Math.round(8.2 * US), `补镜应包含铺盖动作，实际开头 ${filler.sourceInUs}`);
}

// ①.4 动作比配音短：从有效片段开头取，放满配音；没有做完时间也从开头取。
{
  const materials = [material('P1', [file('P1', { in: 1, out: 5,
    action: { start: 1, done: 1.6, end: 2 } })]), material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '4', copyIndex: 1, lines: ['动作很短但这一行读三秒。', '后面还有一句。'],
    codes: ['P1', 'S1'] }, materials });
  const { timeline } = build(input, index => index === 0 ? 3 : 1);
  const shot = timeline.clips.find(clip => clip.logicalCode === 'P1')!;
  assert.equal(shot.sourceInUs, 1 * US);
  assert.equal(shot.sourceOutUs, 4 * US);
}

// ①.5 做完时间离有效片段结尾不足余量时，镜头停在有效片段结尾。
{
  const materials = [material('P1', [file('P1', { in: 0, out: 5,
    action: { start: 0, done: 4.8, end: 5 } })]), material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '5', copyIndex: 1, lines: ['这一行读一点二秒。', '后面还有一句。'],
    codes: ['P1', 'S1'] }, materials });
  const { timeline } = build(input, index => index === 0 ? 1.2 : 1);
  const shot = timeline.clips.find(clip => clip.logicalCode === 'P1')!;
  assert.equal(shot.sourceOutUs, 5 * US, '余量不能顶到有效片段之外');
  assert.equal(shot.sourceInUs, Math.round(3.8 * US));
}

// ①.6 没有明确做完时间（持续动作）时，从有效片段开头取。
{
  const materials = [material('P1', [file('P1', { in: 2, out: 6,
    action: { start: 2, done: null, end: 6, seen: true } })]), material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '6', copyIndex: 1, lines: ['持续动作读两秒。', '后面还有一句。'],
    codes: ['P1', 'S1'] }, materials });
  const { timeline } = build(input, index => index === 0 ? 2 : 1);
  const shot = timeline.clips.find(clip => clip.logicalCode === 'P1')!;
  assert.equal(shot.sourceInUs, 2 * US);
  assert.equal(shot.sourceOutUs, 4 * US);
}

// ② 文案里逐字写着口播台词：这一行不配音，由那段口播的原片来说。
{
  const vo = material('VO1', [file('VO1', { duration: 8, out: 8, speech: speech('预算想买真皮沙发的，机会来了。', 2, 5) })],
    { voLine: '预算想买真皮沙发的，机会来了。' });
  const materials = [material('S1', [file('S1')]), vo, material('S2', [file('S2')])];
  const input = baseInput({
    script: { scriptNumber: '2', copyIndex: 1, lines: ['开场先说一句。', '预算想买真皮沙发的，机会来了。', '最后号召下单。'], codes: ['S1', 'VO1', 'S2'] },
    materials,
  });
  const { plan, timeline } = build(input, 2);
  assert.deepEqual(plan.lines[1].fate, { type: 'source', logicalCode: 'VO1', basis: 'planned' });
  assert.deepEqual(timeline.sounds.filter(sound => sound.kind === 'narration').map(sound => sound.lineIndexes[0]), [0, 2]);
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'source').length, 1);
  const voClip = timeline.clips.find(clip => clip.kind === 'vo')!;
  assert.equal(voClip.sourceInUs, framesToMicroseconds(microsecondsToFrames(1.80 * US)), '说话起点前留 0.2 秒');
  assert.equal(voClip.sourceOutUs, framesToMicroseconds(microsecondsToFrames(5.20 * US)), '说话终点后留 0.2 秒');
  assert.ok(timeline.marks.some(mark => mark.type === 'skipped-line' && mark.basis === 'planned' && mark.lineIndex === 1));
}

// ③ AI 判断相近：两段内容不同的口播都放原片，两行都不配音。
{
  const first = material('VO1', [file('VO1', { duration: 8, speech: speech('这个面料摸着很舒服', 1, 4) })], { voLine: '这个面料摸着很舒服' });
  const second = material('VO2', [file('VO2', { duration: 8, speech: speech('靠背角度刚好托住腰', 1, 4) })], { voLine: '靠背角度刚好托住腰' });
  const materials = [material('S1', [file('S1')]), first, material('S2', [file('S2')]), second, material('S3', [file('S3')])];
  const judgment: SchedulingJudgment = { similar: [{ lineIndex: 1, logicalCode: 'VO1' }, { lineIndex: 3, logicalCode: 'VO2' }], bestVo: null, related: [] };
  const input = baseInput({
    script: { scriptNumber: '3', copyIndex: 1, lines: ['先说第一段。', '坐上去像被托住一样。', '再说第二段。', '腰一点都不累。', '最后收尾。'], codes: ['S1', 'VO1', 'S2', 'VO2', 'S3'] },
    materials, judgment,
  });
  const { plan, timeline } = build(input, 2);
  assert.equal(plan.lines[1].fate?.type, 'source');
  assert.equal(plan.lines[3].fate?.type, 'source');
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'source').length, 2, '两段内容不同的口播都放原片');
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'narration').length, 3);
  // 声音顺序仍按文案：第 0 行 → 原声（第 1 行）→ 第 2 行 → 原声（第 3 行）→ 第 4 行。
  const order = timeline.sounds.map(sound => sound.kind === 'source' ? sound.logicalCode : `L${sound.lineIndexes[0]}`);
  assert.deepEqual(order, ['L0', 'VO1', 'L2', 'VO2', 'L4']);
}

// ③b AI 返回的原声对应反了：画面仍按公式，声音不能倒序；此时退回逐行配音。
{
  const first = material('VO1', [file('VO1', { duration: 8, speech: speech('第二行文案。', 1, 4) })]);
  const second = material('VO2', [file('VO2', { duration: 8, speech: speech('第一行文案。', 1, 4) })]);
  const materials = [first, material('G1', [file('G1')]), second];
  const input = baseInput({
    script: { scriptNumber: '3b', copyIndex: 1, lines: ['第一行文案。', '第二行文案。'], codes: ['VO1', 'G1', 'VO2'] },
    materials,
    judgment: { similar: [{ lineIndex: 1, logicalCode: 'VO1' }, { lineIndex: 0, logicalCode: 'VO2' }], bestVo: null, related: [] },
  });
  const { plan, timeline } = build(input, 1);
  assert.ok(plan.lines.every(line => line.fate === null), '冲突的原声映射不能覆盖文案顺序');
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'source').length, 0);
  assert.ok(timeline.warnings.some(message => message.includes('原声顺序')));
}

// ④ 一段都没对上：AI 挑一段放原片，文案照常全部配音。
{
  const vo = material('VO4', [file('VO4', { duration: 8, speech: speech('随便说了一句现场的话', 1, 4) })], { voLine: '随便说了一句现场的话' });
  const materials = [material('S1', [file('S1')]), vo, material('S2', [file('S2')])];
  const judgment: SchedulingJudgment = { similar: [], bestVo: 'VO4', related: [] };
  const input = baseInput({
    script: { scriptNumber: '4', copyIndex: 1, lines: ['第一句。', '第二句。'], codes: ['S1', 'VO4', 'S2'] }, materials, judgment,
  });
  const { plan, timeline } = build(input, 2);
  assert.ok(plan.lines.every(line => line.fate === null), '文案照常全部配音');
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'source').length, 1, '公式里的口播只挑一段');
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'narration').length, 2);
}

// ⑤ 会「结两次尾」的公式：最后一行挪到片尾。
{
  const vo = material('VO9', [file('VO9', { duration: 8, speech: speech('现场说的一段话', 1, 4) })], { voLine: '现场说的一段话' });
  const materials = [material('P1', [file('P1')]), material('P2', [file('P2')]), material('P3', [file('P3')]), vo, material('P5', [file('P5')])];
  const judgment: SchedulingJudgment = { similar: [], bestVo: 'VO9', related: [] };
  const input = baseInput({
    script: { scriptNumber: '5', copyIndex: 1, lines: ['第一句。', '第二句。', '同款已上架，趁活动赶紧冲。'], codes: ['P1', 'P2', 'P3', 'VO9', 'P5'] },
    materials, judgment,
  });
  const { plan, timeline } = build(input, 2);
  assert.equal(plan.movedLast, true);
  assert.equal(timeline.sounds.at(-1)!.kind, 'narration');
  assert.deepEqual(timeline.sounds.at(-1)!.lineIndexes, [2], '号召下单那句是最后一句声音');
  assert.ok(timeline.marks.some(mark => mark.type === 'last-line-moved'));
}

// ⑥ 某段口播前文案比镜头多：多出来的行接在这一段最后一个镜头上。
{
  const vo = material('VO2', [file('VO2', { duration: 8, speech: speech('第七行是它的台词', 1, 4) })], { voLine: '第七行是它的台词' });
  const materials = [material('P1', [file('P1')]), vo, material('P2', [file('P2')])];
  const input = baseInput({
    script: { scriptNumber: '6', copyIndex: 1, lines: ['第一句。', '第二句。', '第三句。', '第七行是它的台词'], codes: ['P1', 'VO2', 'P2'] },
    materials,
  });
  const { plan } = build(input, 2);
  const first = plan.items[0];
  assert.equal(first.kind, 'shot');
  if (first.kind === 'shot') assert.deepEqual(first.lineIndexes, [0, 1, 2], '口播前面的三行都接在唯一一个镜头上');
}

// ⑦ 镜头比文案多：多出来的镜头不用，记下原因。
{
  const materials = [material('S1', [file('S1')]), material('S2', [file('S2')]), material('S3', [file('S3')])];
  const input = baseInput({ script: { scriptNumber: '7', copyIndex: 1, lines: ['只有一句。'], codes: ['S1', 'S2', 'S3'] }, materials });
  const { plan, timeline } = build(input, 2);
  assert.deepEqual(timeline.clips.map(clip => clip.logicalCode), ['S1']);
  assert.ok(plan.unusedSlots.some(slot => slot.logicalCode === 'S2'));
  assert.ok(timeline.marks.some(mark => mark.type === 'unused-shot' && mark.logicalCode === 'S3'));
}

// ⑧ 缺号：缺非口播从同一类挑；缺口播先从全景展示挑；排到时文案已读完就不替代。
{
  const materials = [
    material('S1', [file('S1')]),
    material('S2', []),                                        // 缺，且有要读的行
    material('S9', [file('S9')]),                              // 同类的备用
    material('VO1', []),                                       // 缺口播，有要读的行
    material('W1', [file('W1')], { wide: true }),              // 全景展示
    material('S3', []),                                        // 缺，但排到时文案已读完
  ];
  const input = baseInput({
    script: { scriptNumber: '8', copyIndex: 1, lines: ['第一句。', '第二句。', '第三句。'], codes: ['S1', 'S2', 'VO1', 'S3'] },
    materials,
  });
  const { plan, timeline } = build(input, 2);
  const substituted = plan.items.filter(item => item.kind === 'shot' && item.substitution);
  assert.equal(substituted.length, 2, 'S2 和 VO1 都找到了替代');
  const s2 = plan.items.find(item => item.kind === 'shot' && item.logicalCode === 'S2');
  assert.equal(s2?.kind === 'shot' ? s2.substitution?.from : null, 'same-kind');
  const vo1 = plan.items.find(item => item.kind === 'shot' && item.logicalCode === 'VO1');
  assert.equal(vo1?.kind === 'shot' ? vo1.substitution?.from : null, 'wide');
  assert.ok(plan.missingCodes.includes('S2') && plan.missingCodes.includes('VO1') && plan.missingCodes.includes('S3'));
  assert.ok(timeline.marks.some(mark => mark.type === 'substitute' && mark.replacedCode === 'S2'));
  assert.ok(!plan.items.some(item => item.kind === 'shot' && item.logicalCode === 'S3'), '文案读完后的缺号不替代');
}

// ⑨ 有效片段太短：差半秒以内多用原片；超过半秒插补镜，补镜至少 1 秒。
{
  const materials = [material('P1', [file('P1', { in: 1, out: 3 })]), material('P9', [file('P9', { in: 0, out: 4 })])];
  // 配音 2.4 秒，比有效片段长 0.4 秒：不能越过有效片段结尾，改用补镜。
  {
    const input = baseInput({ script: { scriptNumber: '9', copyIndex: 1, lines: ['这一行要读两秒四。'], codes: ['P1'] }, materials });
    const { timeline } = build(input, 2.4);
    const shot = timeline.clips.find(clip => clip.logicalCode === 'P1')!;
    assert.ok(shot.sourceOutUs <= 3 * US, '平衡切点不能越过有效片段结尾');
    assert.equal(timeline.clips.filter(clip => clip.kind === 'filler').length, 1, '差 0.4 秒改用补镜，不越界');
  }
  // 配音 3.6 秒：P1 放满有效片段，后面插补镜。
  {
    const input = baseInput({ script: { scriptNumber: '9', copyIndex: 1, lines: ['这一行要读三秒六。'], codes: ['P1'] }, materials,
      judgment: { similar: [], bestVo: null, related: [{ lineIndex: 0, assetIds: ['P9'] }] } });
    const { timeline } = build(input, 3.6);
    const filler = timeline.clips.filter(clip => clip.kind === 'filler');
    assert.equal(filler.length, 1);
    assert.ok((filler[0].timelineEndFrame - filler[0].timelineStartFrame) >= 25, '补镜至少 1 秒');
  }
  // 只差 0.2 秒、原片后面也没余量：仍旧插 1 秒补镜，不会一闪而过。
  {
    const tight = [material('P1', [file('P1', { in: 1, out: 3, duration: 3 })]), material('P9', [file('P9', { in: 0, out: 4 })])];
    const input = baseInput({ script: { scriptNumber: '9', copyIndex: 1, lines: ['这一行读两秒二。'], codes: ['P1'] }, materials: tight,
      judgment: { similar: [], bestVo: null, related: [{ lineIndex: 0, assetIds: ['P9'] }] } });
    const { timeline } = build(input, 2.2);
    const filler = timeline.clips.filter(clip => clip.kind === 'filler');
    assert.equal(filler.length, 1);
    assert.ok((filler[0].timelineEndFrame - filler[0].timelineStartFrame) >= 25);
  }
  // 所有素材的有效片段都不到 1 秒：不能放静帧，直接让这条成片失败。
  {
    const thin = [material('P1', [file('P1', { in: 1, out: 1.5 })]), material('P9', [file('P9', { in: 1, out: 1.5 })])];
    const input = baseInput({ script: { scriptNumber: '9', copyIndex: 1, lines: ['这一行读三秒六。'], codes: ['P1'] }, materials: thin,
      judgment: { similar: [], bestVo: null, related: [{ lineIndex: 0, assetIds: ['P9'] }] } });
    const plan = assignFormulaVoice(input);
    assert.throws(() => arrangeFormulaTime({ plan, materials: input.materials, narrations: takes(plan, 3.6),
      judgment: input.judgment, scriptNumber: input.script.scriptNumber, copyIndex: input.script.copyIndex }),
    /可用画面不足|静帧/);
  }
}

// ⑩ 结尾镜头：先用公式里没用上的镜头（从靠后的开始），再全景展示，再全景体验。
{
  // 最后一行挪到片尾，公式里剩下没用上的镜头。
  const vo = material('VO1', [file('VO1', { duration: 8, speech: speech('现场的话', 1, 4) })], { voLine: '现场的话' });
  const materials = [material('P1', [file('P1')]), material('P2', [file('P2')]), vo,
    material('P3', [file('P3', { in: 1, out: 5, action: { start: 1, done: 4, end: 5 } })]),
    material('W1', [file('W1')], { wide: true }), material('E1', [file('E1')], { wideExperience: true })];
  const judgment: SchedulingJudgment = { similar: [], bestVo: 'VO1', related: [] };
  const input = baseInput({
    script: { scriptNumber: '10', copyIndex: 1, lines: ['第一句。', '第二句。', '最后一句。'], codes: ['P1', 'P2', 'P3', 'VO1'] },
    materials, judgment,
  });
  const { timeline } = build(input, 2);
  const ending = timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.ok(ending.length > 0);
  assert.equal(ending[0].logicalCode, 'P3', '公式里没用上的镜头从靠后的开始挑（P3 因最后一行挪走而空出来）');
  assert.ok(Math.abs(ending[0].sourceInUs - 2.5 * US) <= 40_000, '结尾镜头也按倒推取动作');
  assert.ok(ending[0].sourceOutUs >= Math.round(4.4 * US) && ending[0].sourceOutUs <= Math.round(5.3 * US),
    '结尾镜头落到动作做完后，并由收尾继续往后放一点原片');
}
{
  // 没有空出来的公式镜头时，用全景展示。
  const materials = [material('P1', [file('P1')]), material('P2', [file('P2')]), material('W1', [file('W1')], { wide: true }),
    material('E1', [file('E1')], { wideExperience: true })];
  const input = baseInput({ script: { scriptNumber: '11', copyIndex: 1, lines: ['第一句。', '第二句。', '最后一句。'], codes: ['P1', 'P2'] }, materials });
  const { timeline } = build(input, 2);
  const ending = timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.equal(ending[0].logicalCode, 'W1', '公式镜头用完了就用全景展示');
}

// ⑩.1 结尾镜头优先符合结尾用途且满足硬条件的素材，排在 spare、全景展示、全景体验之前。
{
  const vo = material('VO1', [file('VO1', { duration: 8, speech: speech('现场的话', 1, 4) })], { voLine: '现场的话' });
  const materials = [
    material('P1', [file('P1')]),
    material('P2', [file('P2')]),
    vo,
    material('P3', [file('P3', { in: 1, out: 5 })]), // 公式里没用上：原有 spare
    material('W1', [file('W1')], { wide: true }),
    material('WE1', [file('WE1')], { wideExperience: true }),
    material('E1', [file('E1', { in: 1, out: 5, duration: 6 })], { folders: ['atmosphere_ending'] }),
  ];
  const input = baseInput({
    script: { scriptNumber: '10.1', copyIndex: 1, lines: ['第一句。', '第二句。', '最后一句。'], codes: ['P1', 'P2', 'P3', 'VO1'] },
    materials,
  });
  const { timeline } = build(input, 2);
  const ending = timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.ok(ending.length > 0);
  assert.ok(ending.every(clip => clip.logicalCode === 'E1'), '结尾用途优先于 spare 和全景');
  const first = ending[0];
  assert.ok(first.sourceInUs >= 1 * US, '结尾镜头不越过有效片段开头');
  assert.ok(first.sourceOutUs <= 5 * US, '结尾镜头不越过有效片段结尾');
  assert.ok(first.timelineEndFrame - first.timelineStartFrame >= 25, '结尾镜头仍是真实画面，不静帧');
  assert.deepEqual(timeline.clips.filter(clip => clip.kind === 'shot' || clip.kind === 'vo').map(clip => clip.logicalCode),
    ['P1', 'P2', 'VO1'], '用途偏好只影响结尾补镜，不改写公式镜头');
}

// ⑩.2 兼具开头和结尾用途的素材可以当结尾镜头；已经用过的同一素材不能重复用。
{
  const dual = material('D1', [file('D1')], { folders: ['atmosphere_opening', 'atmosphere_ending'] });
  const vo = material('VO1', [file('VO1', { duration: 8, speech: speech('现场的话', 1, 4) })], { voLine: '现场的话' });
  const materials = [material('P1', [file('P1')]), material('P2', [file('P2')]), vo, dual];
  const input = baseInput({
    script: { scriptNumber: '10.2', copyIndex: 1, lines: ['第一句。', '第二句。', '最后一句。'], codes: ['P1', 'D1', 'P2', 'VO1'] },
    materials,
  });
  const { timeline } = build(input, 2);
  const all = timeline.clips.map(clip => clip.assetId);
  assert.equal(new Set(all).size, all.length, '同一素材不因多用途在同一条成片里重复');
  const ending = timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.ok(ending.length > 0);
  assert.ok(ending.every(clip => clip.logicalCode !== 'D1'), 'D1 已在公式里用过，结尾不重复用');
}

// ⑩.3 仅结尾用途的口播素材不进入结尾补镜；仍先用公式没用上的非口播镜头。
{
  const vo = material('VO1', [file('VO1', { duration: 8, speech: speech('现场的话', 1, 4) })], { voLine: '现场的话' });
  const endingVoice = material('VO2', [file('VO2', { duration: 8, speech: speech('另一段现场的话', 1, 4) })],
    { voLine: '另一段现场的话', folders: ['atmosphere_ending'] });
  const materials = [material('P1', [file('P1')]), material('P2', [file('P2')]), vo,
    material('P3', [file('P3')]), endingVoice];
  const input = baseInput({
    script: { scriptNumber: '10.3', copyIndex: 1, lines: ['第一句。', '第二句。', '最后一句。'], codes: ['P1', 'P2', 'P3', 'VO1'] },
    materials,
  });
  const { timeline } = build(input, 2);
  const ending = timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.ok(ending.length > 0);
  assert.ok(ending.every(clip => clip.logicalCode === 'P3'), '结尾补镜只用非口播；没有结尾用途时保持原有的 spare 顺序');
}

// ⑪ 同号轮换：脚本 18 用第 1 份，脚本 49 用第 2 份（份次从 0 数）。
{
  assert.equal(rotationIndex('18', 0, 2), 0);
  assert.equal(rotationIndex('49', 0, 2), 1);
  const files = [file('S32a'), file('S32b')];
  for (const [scriptNumber, expected] of [['18', 'S32a'], ['49', 'S32b']] as const) {
    const input = baseInput({ script: { scriptNumber, copyIndex: 1, lines: ['一句。'], codes: ['S32'] }, materials: [material('S32', files)] });
    const { timeline } = build(input, 2);
    assert.equal(timeline.clips[0].assetId, expected);
  }
}

// ⑫ 统一配音：全部配音，口播只留一段、静音，只当画面。
{
  const vo1 = material('VO1', [file('VO1', { duration: 8, speech: speech('第一段口播', 1, 4) })], { voLine: '第一段口播' });
  const vo2 = material('VO2', [file('VO2', { duration: 8, speech: speech('第二段口播', 1, 4) })], { voLine: '第二段口播' });
  const materials = [material('S1', [file('S1')]), vo1, material('S2', [file('S2')]), vo2];
  const judgment: SchedulingJudgment = { similar: [], bestVo: 'VO2', related: [] };
  const input = baseInput({
    script: { scriptNumber: '12', copyIndex: 1, lines: ['第一句。', '第二句。', '第三句。', '第四句。'], codes: ['S1', 'VO1', 'S2', 'VO2'] },
    materials, judgment, voiceMode: 'narration',
  });
  const { plan, timeline } = build(input, 2);
  assert.ok(plan.lines.every(line => line.fate === null));
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'source').length, 0, '统一配音时口播静音');
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'narration').length, 4);
  assert.ok(plan.unusedSlots.some(slot => slot.logicalCode === 'VO1'));
  assert.ok(timeline.marks.some(mark => mark.type === 'muted-vo' && mark.logicalCode === 'VO2'));
  assert.ok(plan.items.some(item => item.kind === 'shot' && item.logicalCode === 'VO2'), '留下的口播当一个普通镜头用');
}

// ⑬ 恢复一行：AI 判断相近的行改回配音；那段口播不再顶任何行时按「一段都没用上」处理。
{
  const vo = material('VO1', [file('VO1', { duration: 8, speech: speech('意思相近的一段话', 1, 4) })], { voLine: '意思相近的一段话' });
  const materials = [material('S1', [file('S1')]), vo, material('S2', [file('S2')])];
  const judgment: SchedulingJudgment = { similar: [{ lineIndex: 1, logicalCode: 'VO1' }], bestVo: 'VO1', related: [] };
  const script = { scriptNumber: '13', copyIndex: 1, lines: ['第一句。', '第二句要恢复。', '第三句。'], codes: ['S1', 'VO1', 'S2'] };
  const before = build(baseInput({ script, materials, judgment }), 2);
  assert.equal(before.plan.lines[1].fate?.type, 'source');
  const after = build(baseInput({ script, materials, judgment, restoredLines: [1] }), 2);
  assert.equal(after.plan.lines[1].fate, null, '恢复后这一行重新配音');
  assert.equal(after.timeline.sounds.filter(sound => sound.kind === 'narration').length, 3);
  assert.equal(after.timeline.sounds.filter(sound => sound.kind === 'source').length, 1, '那段口播按「一段都没用上」被挑中');
}

// ⑭ 有替换表：按表替代，不按同类的相关排序。
{
  const materials = [material('S1', [file('S1')]), material('S9', [file('S9')])];
  const input = baseInput({
    script: { scriptNumber: '14', copyIndex: 1, lines: ['第一句。', '第二句。'], codes: ['S1', 'S2'] },
    materials, replacements: { S2: 'S9' },
  });
  const { plan } = build(input, 2);
  const second = plan.items[1];
  assert.equal(second.kind, 'shot');
  if (second.kind === 'shot') {
    assert.equal(second.substitution?.from, 'replacement-table');
    assert.equal(second.file.assetId, 'S9');
  }
}

// ⑮ 口播余量不能伸进被剪掉的倒数和口令。
{
  const vo = material('VO1', [file('VO1', { duration: 8, in: 0, out: 8, speech: speech('开始说正事', 1.0, 4.0, { head: 0.95, tail: 4.1 }) })], { voLine: '开始说正事' });
  const materials = [material('S1', [file('S1')]), vo];
  const input = baseInput({ script: { scriptNumber: '15', copyIndex: 1, lines: ['开始说正事'], codes: ['VO1'] }, materials });
  const { timeline } = build(input, 2);
  const clip = timeline.clips.find(item => item.kind === 'vo')!;
  assert.equal(clip.sourceInUs, framesToMicroseconds(microsecondsToFrames(0.95 * US)), '余量停在被剪掉的倒数结束处');
  assert.equal(clip.sourceOutUs, 4_080_000, '余量停在被剪掉的口令开始处前的最后一个整帧');
}

// ⑯ 随机生成一批脚本，逐条检查规矩 h。
{
  let seed = 20_261_028;
  const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
  const pick = <T,>(list: T[]): T => list[Math.floor(random() * list.length)];
  const lineWords = ['先看一眼。', '这个细节很扎实。', '坐上去很舒服。', '颜色也好看。', '同款已上架。', '快来看看。'];
  for (let round = 0; round < 120; round += 1) {
    const voSpeech = speech('演员现场说的这句话', 0.8, 0.8 + random() * 2.4);
    const materials: SchedulingSlotMaterial[] = [
      material('S1', [file('S1', { in: random() * 1, out: 2 + random() * 3 })]),
      material('S2', [file('S2', { in: random() * 1, out: 2 + random() * 3 })]),
      material('P1', [file('P1', { in: random() * 1, out: 2 + random() * 3 })]),
      material('VO1', [file('VO1', { duration: 9, speech: voSpeech })], { voLine: '演员现场说的这句话' }),
      material('VO2', [file('VO2', { duration: 9, speech: speech('另一段现场的话', 1, 3) })], { voLine: '另一段现场的话' }),
      material('VO3', []),
      material('W1', [file('W1', { in: 0, out: 3 })], { wide: true }),
      material('E1', [file('E1', { in: 0, out: 3 })], { wideExperience: true }),
    ];
    const codes = Array.from({ length: 3 + Math.floor(random() * 5) }, () => pick(['S1', 'S2', 'P1', 'VO1', 'VO2', 'VO3', 'W1', 'E1']));
    const lines = Array.from({ length: 1 + Math.floor(random() * 5) }, () => pick(lineWords));
    if (random() < 0.4) lines.push('演员现场说的这句话');
    const judgment: SchedulingJudgment = {
      similar: random() < 0.4 && lines.length > 2 ? [{ lineIndex: 1, logicalCode: 'VO2' }] : [],
      bestVo: pick(['VO1', 'VO2', null]),
      related: lines.map((_, lineIndex) => ({ lineIndex, assetIds: ['P1', 'S2', 'W1', 'E1'] })),
    };
    const input = baseInput({
      script: { scriptNumber: String(1 + Math.floor(random() * 300)), copyIndex: 1 + Math.floor(random() * 3), lines, codes },
      materials, judgment, voiceMode: random() < 0.3 ? 'narration' : 'mixed',
    });
    const plan = assignFormulaVoice(input);
    const timeline = arrangeFormulaTime({ plan, materials, narrations: takes(plan, () => 1 + random() * 3),
      judgment, scriptNumber: input.script.scriptNumber, copyIndex: input.script.copyIndex });
    const problems = validateFormulaShortFilm({ plan, timeline, materials });
    assert.deepEqual(problems, [], `第 ${round} 轮随机脚本：${problems.join('；')}`);
  }
}

// ⑰ 统一配音：文案里逐字写着口播台词，也不能漏读——口播是静音的，这一行必须配音。
{
  const vo = material('VO1', [file('VO1', { duration: 8, speech: speech('今天说沙发的坐感', 1, 4) })], { voLine: '今天说沙发的坐感' });
  const materials = [material('S1', [file('S1')]), vo, material('S2', [file('S2')])];
  const input = baseInput({
    script: { scriptNumber: '17', copyIndex: 1, lines: ['钩子一句。', '今天说沙发的坐感。'], codes: ['S1', 'VO1', 'S2'] },
    materials, voiceMode: 'narration',
  });
  const { plan, timeline } = build(input, 2);
  assert.ok(plan.lines.every(line => line.fate === null), '统一配音不做原声锚行');
  assert.deepEqual(timeline.sounds.filter(sound => sound.kind === 'narration').map(sound => sound.lineIndexes[0]), [0, 1],
    '写着口播台词的行照样配音，不能既不放原声又漏掉这一行');
  assert.equal(timeline.sounds.filter(sound => sound.kind === 'source').length, 0, '统一配音时口播静音');
  assert.ok(plan.items.some(item => item.kind === 'shot' && item.logicalCode === 'VO1'), '口播只当画面');
}

// ⑱ 缺号和别的类都没有：最后从其余非口播素材挑，审片说「其他素材」，不冒充同类。
{
  const materials = [material('S1', [file('S1')]), material('S2', [file('S2')])];
  const input = baseInput({ script: { scriptNumber: '18', copyIndex: 1, lines: ['第一句。', '第二句。'], codes: ['S1', 'P1'] }, materials });
  const { plan, timeline } = build(input, 2);
  const second = plan.items[1];
  assert.equal(second.kind, 'shot');
  if (second.kind === 'shot') {
    assert.equal(second.substitution?.from, 'other');
    assert.equal(second.file.assetId, 'S2', '先用本条没用过的其余非口播素材');
  }
  assert.ok(timeline.marks.some(mark => mark.type === 'substitute' && mark.replacedCode === 'P1' && mark.from === 'other'));
}

// ⑲ 片尾：全景都用过了就重复用，不先拿别的普通素材顶。
{
  const materials = [material('W1', [file('W1')], { wide: true }), material('S9', [file('S9')])];
  const input = baseInput({ script: { scriptNumber: '19', copyIndex: 1, lines: ['第一句。', '第二句。', '第三句。'], codes: ['W1'] }, materials });
  const { timeline } = build(input, 2);
  const ending = timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.ok(ending.length > 0);
  assert.ok(ending.every(clip => clip.logicalCode === 'W1'), '全景都用过了重复用，不先拿普通素材');
}

// ⑳ 片尾：连全景都没有时，退回本条其余非口播素材，片尾不能没画面。
{
  const materials = [material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '20', copyIndex: 1, lines: ['第一句。', '第二句。', '第三句。'], codes: ['S1'] }, materials });
  const { timeline } = build(input, 2);
  const ending = timeline.clips.filter(clip => clip.kind === 'filler' && clip.fillerCause === 'ending');
  assert.ok(ending.length > 0);
  assert.ok(ending.every(clip => clip.logicalCode === 'S1'));
}

// ㉑ 配音时长不是整帧：声音终点按真实毫秒数写，不能被取整拉长或压短。
// 成片校验要求「原片长度 = 时间线长度」，配音的原片就是音频文件本身。
{
  const materials = [material('S1', [file('S1')]), material('S2', [file('S2')])];
  const input = baseInput({ script: { scriptNumber: '21', copyIndex: 1, lines: ['第一句。', '第二句。'], codes: ['S1', 'S2'] }, materials });
  // 4.032 秒不是当前帧率的整帧数，取整会有毫秒差。
  const { timeline } = build(input, lineIndex => (lineIndex === 0 ? 4.032 : 3.624));
  for (const sound of timeline.sounds.filter(sound => sound.kind === 'narration')) {
    assert.equal(sound.timelineEndUs - sound.timelineStartUs, sound.sourceOutUs - sound.sourceInUs,
      '配音的时间线长度必须等于音频真实长度');
  }
  // 有效片段是硬边界：镜头放满后，多出的配音由后续补镜覆盖，不静帧也不越过边界。
  const first = timeline.sounds.find(sound => sound.kind === 'narration')!;
  const coveringIndex = timeline.clips.findIndex(clip => clip.timelineStartFrame === first.timelineStartFrame);
  const covering = timeline.clips[coveringIndex]!;
  assert.ok(covering.sourceOutUs <= 5 * US, '镜头不越过有效片段结尾');
  const coveredUntil = timeline.clips[coveringIndex + 1]?.timelineEndUs ?? covering.timelineEndUs;
  assert.ok(coveredUntil >= first.timelineEndUs, '配音尾部由后续补镜覆盖');
}

// ㉒ 成片最后一段是口播镜头时，收尾只拉长画面，原声不能被一起拉长。
{
  const vo = material('VO1', [file('VO1', { duration: 8, speech: speech('收尾这句由原片说。', 2, 4) })],
    { voLine: '收尾这句由原片说。' });
  const materials = [material('S1', [file('S1')]), vo];
  const input = baseInput({
    script: { scriptNumber: '22', copyIndex: 1, lines: ['开场一句。', '收尾这句由原片说。'], codes: ['S1', 'VO1'] }, materials });
  const { timeline } = build(input, 2);
  for (const sound of timeline.sounds) {
    // 帧边界逐帧取整，两端相减允许 1 微秒的取整差；不能出现拉伸。
    assert.ok(Math.abs((sound.timelineEndUs - sound.timelineStartUs) - (sound.sourceOutUs - sound.sourceInUs)) <= 1,
      '原声的时间线长度等于它取用的原片长度，收尾不拉伸声音');
  }
  const last = timeline.clips.at(-1)!;
  if (last.kind === 'vo') assert.ok(last.timelineEndUs > timeline.sounds.at(-1)!.timelineEndUs, '收尾留了画面');
}

// ㉓ 收尾必须用真实画面：原片后面还有余量时，多放的是原片本身，不是把最后一段拉慢。
{
  const materials = [material('S1', [file('S1')])];
  const input = baseInput({ script: { scriptNumber: '23', copyIndex: 1, lines: ['只有一句。'], codes: ['S1'] }, materials });
  const { timeline } = build(input, 2);
  assert.equal(timeline.clips.length, 1, '原片有余量时不接第二段画面');
  const last = timeline.clips[0];
  assert.equal(last.timelineEndFrame - last.timelineStartFrame, 50 + 19, '收尾仍然是 0.76 秒');
  assert.equal(microsecondsToFrames(last.sourceOutUs) - microsecondsToFrames(last.sourceInUs),
    last.timelineEndFrame - last.timelineStartFrame, '收尾多放的是原片，时间线长度等于原片长度');
  assert.equal(timeline.totalFrames, 69);
}

// ㉔ 原片没有余量：在声音结束处收尾，不再重复切回同一份素材。
{
  const materials = [material('S1', [file('S1', { in: 1, out: 3, duration: 3 })])];
  const input = baseInput({ script: { scriptNumber: '24', copyIndex: 1, lines: ['只有一句。'], codes: ['S1'] }, materials });
  const { timeline } = build(input, 2);
  assert.equal(timeline.clips.length, 1);
  assert.equal(timeline.totalFrames, 50);
  for (const clip of timeline.clips) {
    assert.equal(microsecondsToFrames(clip.sourceOutUs) - microsecondsToFrames(clip.sourceInUs),
      clip.timelineEndFrame - clip.timelineStartFrame, `画面 ${clip.logicalCode} 不许变速`);
  }
  assert.ok(!timeline.marks.some(mark => mark.type === 'filler' && mark.lineIndexes.length === 0),
    '收尾是规矩本身，不打审片标记');
}

// ㉕ 补镜已经越过声音结尾时，多出的画面计入收尾，不能再追加一段 0.76 秒。
{
  const materials = [material('S1', [file('S1', { in: 1, out: 2, duration: 2 })])];
  const input = baseInput({ script: { scriptNumber: '25', copyIndex: 1, lines: ['只有一句。'], codes: ['S1'] }, materials });
  const { timeline } = build(input, 1.2);
  assert.equal(timeline.clips.length, 2, '短画面后仍按规矩插入最短 1 秒补镜');
  assert.equal(timeline.clips.at(-1)!.kind, 'filler');
  assert.equal(timeline.totalFrames, 50, '补镜结束已经覆盖声音后的收尾，不再重复追加');
  assert.equal(timeline.totalFrames - microsecondsToFrames(timeline.speechEndUs), 20,
    '声音后实际留 0.8 秒画面，而不是 0.8 + 0.76 秒');
}

// ㉖ 没有可用结尾画面：收尾降级为停在最后一句声音后，产生 warning 且不静帧/黑场。
{
  const materials = [material('S1', [file('S1', { in: 1, out: 3, duration: 3 })])];
  const input = baseInput({ script: { scriptNumber: '26', copyIndex: 1, lines: ['只有一句。'], codes: ['S1'] }, materials });
  const { timeline } = build(input, 2);
  assert.ok(timeline.warnings.some(message => message.includes('没有可用的结尾画面')),
    '缺少结尾画面时必须留下降级 warning，不能静默吞掉');
  assert.equal(timeline.totalFrames, 50, '没有真实结尾画面时不追加静帧凑收尾');
  const last = timeline.clips.at(-1)!;
  assert.ok(last.timelineEndFrame > last.timelineStartFrame, '最后一镜仍有真实画面，不是静帧');
  assert.equal(timeline.clips.some(clip => clip.timelineEndFrame <= clip.timelineStartFrame), false,
    '任何一段画面都不能是零长度静帧');
  assert.ok(timeline.sounds.every(sound => sound.timelineEndFrame <= last.timelineEndFrame),
    '声音不超过最后一幅画面，避免黑场');
}

// 末句没有候选时，上一镜即使还有余量，也不能伸进空位或截断末句配音。
{
  const shot = file('G1');
  const materials = [material('G1', [shot])];
  const lines = ['展示。', '缺画面。'];
  const plan = assignFormulaVoice(baseInput({ voiceMode: 'narration', materials,
    script: { scriptNumber: '27', copyIndex: 1, lines, codes: ['G1'] } }));
  plan.items = [
    { kind: 'shot', slotIndex: 0, logicalCode: 'G1', file: shot, lineIndexes: [0], dropped: false, substitution: null },
    { kind: 'insert', lineIndexes: [1] },
  ];
  const timeline = arrangeFormulaTime({ plan, materials, narrations: takes(plan, 2),
    judgment: null, scriptNumber: '27', copyIndex: 1, lineTakes: [
      { lineIndex: 0, text: lines[0], takeInUs: US, takeOutUs: 5 * US, missing: null, candidates: [shot] },
      { lineIndex: 1, text: lines[1], takeInUs: null, takeOutUs: null, missing: '缺画面', candidates: [] },
    ] });
  assert.equal(timeline.totalDurationUs, 4 * US);
  assert.equal(timeline.clips.at(-1)?.timelineEndUs, 2 * US);
  assert.deepEqual(timeline.lineGaps.map(gap => [gap.timelineStartUs, gap.timelineEndUs]), [[2 * US, 4 * US]]);
  assert.deepEqual(validateFormulaShortFilm({ plan, timeline, materials }), []);
}

// 只有一份合格素材时，同片第二次使用优先另取有效区间，不移动人工指定。
{
  const shot = file('G1');
  const materials = [material('G1', [shot])];
  const lines = ['展示正面。', '再看细节。'];
  const plan = assignFormulaVoice(baseInput({ voiceMode: 'narration', materials,
    script: { scriptNumber: '28', copyIndex: 1, lines, codes: ['G1', 'G1'] } }));
  plan.items = lines.map((_, i) => ({ kind: 'shot' as const, slotIndex: i, logicalCode: 'G1',
    file: shot, lineIndexes: [i], dropped: false, substitution: null }));
  for (const manual of [false, true]) {
    const timeline = arrangeFormulaTime({ plan, materials, narrations: takes(plan, 2), scriptNumber: '28', copyIndex: 1,
      judgment: null, lineTakes: lines.map((text, lineIndex) => ({ lineIndex, text, manual,
        takeInUs: US, takeOutUs: 5 * US, missing: null, candidates: [shot] })) });
    assert.equal(timeline.clips[1].sourceInUs, manual ? US : 3 * US);
    assert.equal(timeline.lineGaps.length, 0);
  }
}

// 估算时长只作参考：字数为 0 时也给一个最短时长。
assert.ok(estimatedSpeechUs('') >= 600_000);

// 04：按真实词级时间把动作完成点对齐关键词；只改画面切点，声音/逐字字幕逐微秒不变。
{
  const text = '把书放好，看看效果怎么样。';
  const durationUs = 3_200_000;
  const p1 = file('P1', { in: 0, out: 10, duration: 10, action: { start: 2, done: 4, end: 6 } });
  const materials = [material('P1', [p1])];
  const plan = assignFormulaVoice(baseInput({ script: { scriptNumber: '1', copyIndex: 1, lines: [text], codes: ['P1'] }, materials }));
  const narrationWords = words(text, 0, durationUs);
  const narrations: NarrationTake[] = [{ lineIndex: 0, text, durationUs, words: narrationWords }];
  const lineTakes: SchedulingLineTake[] = [{ lineIndex: 0, text, missing: null, takeInUs: 500_000, takeOutUs: 8_000_000,
    candidates: [p1], need: { subject: '书', detail: null, action: '放' } }];
  const legacy = arrangeFormulaTime({ plan, materials, narrations, judgment: null, scriptNumber: '1', copyIndex: 1, lineTakes });
  const cutFit = arrangeFormulaTime({ plan, materials, narrations, judgment: null, scriptNumber: '1', copyIndex: 1, lineTakes,
    cutFitVersion: CUT_FIT_VERSION });
  const oldShot = legacy.clips[0], newShot = cutFit.clips[0];
  assert.deepEqual(validateFormulaShortFilm({ plan, timeline: cutFit, materials }), []);
  assert.equal(oldShot.sourceInUs, 1_320_000, '旧规则仍从完成余量贴着句尾倒推');
  assert.equal(oldShot.sourceOutUs, 5_280_000, '旧规则出点 4.52s 再沿用 0.75 秒收尾');
  assert.equal(newShot.sourceInUs, 3_000_000, '新规则：完成点(4.0s)在词尾(约0.985s)入画');
  assert.equal(newShot.sourceOutUs, 6_960_000, '新规则出点 6.20s 同样按原规则收尾（不越过取段窗 8s）');
  assert.equal(newShot.sourceInUs + 1_000_000, 4_000_000, '动作完成点在台词念完「放好」后 1.0s 入画，与词尾差不超过 1 帧');
  assert.equal(cutFit.cutDecisions![0].sourceOutUs, 6_200_000);
  assert.ok(cutFit.cutDecisions![0].sourceOutUs - 4_000_000 >= 13 * 40_000, '动作完成后至少保留现有 0.5 秒余量');
  assert.equal(cutFit.totalFrames, legacy.totalFrames, '总帧数不变');
  assert.deepEqual(cutFit.sounds, legacy.sounds, '声音起止与文本逐微秒不变');
  assert.deepEqual(cutFit.words, legacy.words, 'TimelineWord 字幕时间不漂移');
  assert.deepEqual(cutFit.clips.filter(clip => clip.kind === 'vo').map(clip => clip.sourceInUs), legacy.clips.filter(clip => clip.kind === 'vo').map(clip => clip.sourceInUs));
  assert.equal(cutFit.cutFitVersion, CUT_FIT_VERSION);
  assert.equal(legacy.cutFitVersion, undefined, '未传规则版本不产出新字段');
  assert.equal(cutFit.cutDecisions?.length, 1);
  const decision = cutFit.cutDecisions![0];
  assert.deepEqual(decision.lineIndexes, [0]);
  assert.equal(decision.assetId, 'P1');
  assert.equal(decision.sourceInUs, 3_000_000);
  assert.equal(decision.sourceOutUs, 6_200_000);
  assert.equal(decision.timelineStartFrame, 0);
  assert.equal(decision.timelineEndFrame, 80);
  assert.deepEqual(decision.anchor, { text: '放好', startUs: 492_308, endUs: 984_616 });
  assert.equal(decision.doneUs, 4_000_000);
  assert.equal(decision.holdFrames, 13);
  assert.equal(decision.sharedFromLine, null);
  assert.equal(decision.borrowedFrames, 0);
  assert.match(decision.reason, /放好/);
  // 无新重叠/静帧/越界：相邻片段时间线首尾相接，源帧数等于时间线帧数。
  for (let index = 1; index < cutFit.clips.length; index += 1) {
    assert.equal(cutFit.clips[index].timelineStartFrame, cutFit.clips[index - 1].timelineEndFrame);
  }
  for (const clip of cutFit.clips) {
    assert.equal(microsecondsToFrames(clip.sourceOutUs) - microsecondsToFrames(clip.sourceInUs),
      clip.timelineEndFrame - clip.timelineStartFrame);
  }
}

// 04 回退矩阵：无可靠词/空词表、人工锁定必须与旧输出逐字段一致；省略版本号也是旧行为。
{
  const text = '把书放好，看看效果怎么样。';
  const p1 = file('P1', { in: 0, out: 10, duration: 10, action: { start: 2, done: 4, end: 6 } });
  const materials = [material('P1', [p1])];
  const plan = assignFormulaVoice(baseInput({ script: { scriptNumber: '1', copyIndex: 1, lines: [text], codes: ['P1'] }, materials }));
  const emptyNarration: NarrationTake[] = [{ lineIndex: 0, text, durationUs: 3_200_000, words: [] }];
  const baseTakes = (manual: boolean): SchedulingLineTake[] => [{ lineIndex: 0, text, manual, missing: null,
    takeInUs: 500_000, takeOutUs: 7_000_000, candidates: [p1], need: { subject: '书', detail: null, action: '放' } }];
  const legacyEmpty = arrangeFormulaTime({ plan, materials, narrations: emptyNarration, judgment: null,
    scriptNumber: '1', copyIndex: 1, lineTakes: baseTakes(false) });
  const cutEmpty = arrangeFormulaTime({ plan, materials, narrations: emptyNarration, judgment: null,
    scriptNumber: '1', copyIndex: 1, lineTakes: baseTakes(false), cutFitVersion: CUT_FIT_VERSION });
  assert.deepEqual(cutEmpty, legacyEmpty, '没有真实逐字时间时整条时间轴与旧规则一致');
  const withWords: NarrationTake[] = [{ lineIndex: 0, text, durationUs: 3_200_000, words: words(text, 0, 3_200_000) }];
  const legacyManual = arrangeFormulaTime({ plan, materials, narrations: withWords, judgment: null,
    scriptNumber: '1', copyIndex: 1, lineTakes: baseTakes(true) });
  const cutManual = arrangeFormulaTime({ plan, materials, narrations: withWords, judgment: null,
    scriptNumber: '1', copyIndex: 1, lineTakes: baseTakes(true), cutFitVersion: CUT_FIT_VERSION });
  assert.deepEqual(cutManual, legacyManual, '人工锁定的句子即使有词也保持旧切点');
  assert.equal(cutManual.clips[0].sourceInUs, 1_320_000);
  // 02 新规则存在但本句候选缺 policy：切点规划不接手，交给旧新规则路径决定（不伪造证明）。
  const bare = arrangeFormulaTime({ plan, materials, narrations: withWords, judgment: null,
    scriptNumber: '1', copyIndex: 1, lineTakes: baseTakes(false), cutFitVersion: CUT_FIT_VERSION,
    editorialRulesVersion: 'action-state-evidence/1' });
  assert.equal(bare.cutDecisions, undefined, '缺 policy 的旧新规则输入不产出切点决策');
  assert.ok(bare.lineGaps.length > 0 || bare.clips.every(clip => !clip.editorialProof), '缺证明时沿用旧新规则结果，不冒充已复验');
}

// 04：外部整篇配音按行均分（words 为空，不推断逐字时间）→ 与旧输出逐字段一致，仍只播放一次整段声音。
{
  const line = '把书放好，看看效果怎么样。';
  const p1 = file('P1', { in: 0, out: 10, duration: 10, action: { start: 2, done: 4, end: 6 } });
  const materials = [material('P1', [p1])];
  const voicePlan = assignFormulaVoice(baseInput({ voiceMode: 'narration', script: { scriptNumber: '1', copyIndex: 1,
    lines: [line], codes: ['P1'] }, materials }));
  const narration = { status: 'ready' as const, algorithmVersion: 'formula-narration-stage/2' as const, executionReady: false as const,
    items: [{ id: 'line-0', lineIndex: 0, text: line, audio: { relativePath: 'audio/ext.wav', fingerprint: 'ext-fp',
      durationUs: 3_200_000, words: [], timingSource: 'manual' as const, externalNarrationId: 'external-1' } }] };
  const lineTakes: SchedulingLineTake[] = [{ lineIndex: 0, text: line, missing: null, takeInUs: 500_000, takeOutUs: 7_000_000,
    candidates: [p1], need: { subject: '书', detail: null, action: '放' } }];
  const baseInputPlan = { script: { scriptNumber: '1', copyIndex: 1, lines: [line], codes: ['P1'] }, plan: voicePlan,
    materials, judgment: { similar: [], bestVo: null, related: [] }, narration, lineTakes };
  const legacy = buildFormulaSchedulePlan(baseInputPlan);
  const cut = buildFormulaSchedulePlan({ ...baseInputPlan, cutFitVersion: CUT_FIT_VERSION });
  assert.deepEqual(cut, legacy, '外部整篇均分时不使用按词切点，整条时间轴保持旧行为');
  assert.equal(cut.sounds.length, 1);
  assert.equal(cut.sounds[0].externalNarrationId, 'external-1');
  assert.equal(cut.cutDecisions, undefined);
}

// 04：原声口播镜头仍按原样取段/留余量，只对同片里需要配音的镜头按词级时间移切点。
{
  const voText = '现场原话';
  const shotText = '把书放好，看看效果怎么样。';
  const vo = file('VO1', { duration: 8, in: 0.5, out: 7.5, speech: speech(voText, 2, 4) });
  const p1 = file('P1', { duration: 10, in: 0, out: 10, action: { start: 2, done: 4, end: 6 } });
  const materials = [material('VO1', [vo], { voLine: voText }), material('P1', [p1])];
  const plan = assignFormulaVoice(baseInput({ voiceMode: 'mixed', materials,
    script: { scriptNumber: '1', copyIndex: 1, lines: [voText, shotText], codes: ['VO1', 'P1'] } }));
  assert.equal(plan.lines[0].fate?.type, 'source');
  const narrations: NarrationTake[] = [{ lineIndex: 1, text: shotText, durationUs: 3_200_000,
    words: words(shotText, 0, 3_200_000) }];
  const lineTakes: SchedulingLineTake[] = [{ lineIndex: 1, text: shotText, missing: null,
    takeInUs: 500_000, takeOutUs: 8_000_000, candidates: [p1], need: { subject: '书', detail: null, action: '放' } }];
  const legacy = arrangeFormulaTime({ plan, materials, narrations, judgment: null, scriptNumber: '1', copyIndex: 1, lineTakes });
  const cut = arrangeFormulaTime({ plan, materials, narrations, judgment: null, scriptNumber: '1', copyIndex: 1, lineTakes,
    cutFitVersion: CUT_FIT_VERSION });
  assert.deepEqual(validateFormulaShortFilm({ plan, timeline: cut, materials }), []);
  const legacyVo = legacy.clips.find(clip => clip.kind === 'vo')!;
  const cutVo = cut.clips.find(clip => clip.kind === 'vo')!;
  assert.deepEqual(cutVo, legacyVo, '原声口播镜头的取段/声音/字幕不被切点规划改动');
  assert.deepEqual(cut.sounds, legacy.sounds, '原声与配音起止逐帧不变');
  assert.deepEqual(cut.words, legacy.words, '原声逐字字幕不变');
  assert.equal(cut.cutDecisions?.length, 1);
  assert.deepEqual(cut.cutDecisions![0].lineIndexes, [1], '只为配音句产出切点决策');
  assert.equal(cut.cutDecisions![0].assetId, 'P1');
  assert.notEqual(cut.clips.find(clip => clip.kind === 'shot')!.sourceInUs, legacy.clips.find(clip => clip.kind === 'shot')!.sourceInUs);
}

// 06 single-take scheduling pure assertions
{
  const line0 = '把10本放好。';
  const line1 = '再放两本。';
  const p1 = file('P1', { duration: 10, in: 0, out: 10 });
  const p2 = file('P2', { duration: 10, in: 0, out: 10 });
  const materials = [material('P1', [p1]), material('P2', [p2])];
  const plan = assignFormulaVoice(baseInput({ voiceMode: 'narration', materials,
    script: { scriptNumber: '1', copyIndex: 1, lines: [line0, line1], codes: ['P1', 'P2'] } }));
  const unified: SchedulingUnifiedNarration = {
    version: 'single-take/1', durationUs: 3_200_000, relativePath: 'live-mixcut/narration/p/whole/narration.wav',
    contentFingerprint: 'whole-fp',
    words: [
      { text: '把', startUs: 100_000, endUs: 300_000 }, { text: '10', startUs: 300_000, endUs: 600_000 },
      { text: '本', startUs: 600_000, endUs: 800_000 }, { text: '放好。', startUs: 800_000, endUs: 1_200_000 },
      { text: '再', startUs: 1_600_000, endUs: 1_800_000 }, { text: '放', startUs: 1_800_000, endUs: 2_100_000 },
      { text: '两本', startUs: 2_100_000, endUs: 2_600_000 },
    ],
    lines: [
      { lineIndex: 0, text: line0, speechStartUs: 100_000, speechEndUs: 1_200_000, windowStartUs: 0, windowEndUs: 1_600_000,
        words: [{ text: '把', startUs: 100_000, endUs: 300_000 }, { text: '10', startUs: 300_000, endUs: 600_000 },
          { text: '本', startUs: 600_000, endUs: 800_000 }, { text: '放好。', startUs: 800_000, endUs: 1_200_000 }] },
      { lineIndex: 1, text: line1, speechStartUs: 1_600_000, speechEndUs: 2_600_000, windowStartUs: 1_600_000, windowEndUs: 3_200_000,
        words: [{ text: '再', startUs: 1_600_000, endUs: 1_800_000 }, { text: '放', startUs: 1_800_000, endUs: 2_100_000 },
          { text: '两本', startUs: 2_100_000, endUs: 2_600_000 }] },
    ],
  };
  const timeline = arrangeFormulaTime({ plan, materials, narrations: [], judgment: null, scriptNumber: '1', copyIndex: 1,
    unifiedNarration: unified });
  assert.deepEqual(validateFormulaShortFilm({ plan, timeline, materials }), []);
  const narrationSounds = timeline.sounds.filter(sound => sound.kind === 'narration');
  assert.equal(narrationSounds.length, 1);
  const sound = narrationSounds[0];
  assert.equal(sound.id, 'narration:unified');
  assert.equal(sound.narrationId, 'unified');
  assert.equal(sound.unifiedNarrationVersion, 'single-take/1');
  assert.deepEqual(sound.lineIndexes, [0, 1]);
  assert.equal(sound.timelineStartUs, 0);
  assert.equal(sound.timelineEndUs, 3_200_000);
  assert.equal(sound.timelineEndFrame, 80);
  assert.equal(sound.sourceInUs, 0);
  assert.equal(sound.sourceOutUs, 3_200_000);
  assert.equal(sound.relativePath, unified.relativePath);
  assert.equal(sound.contentFingerprint, 'whole-fp');
  assert.equal(timeline.words.length, 7);
  assert.ok(timeline.words.every(word => word.soundId === 'narration:unified'));
  assert.deepEqual(timeline.words.map(word => word.text), ['把', '10', '本', '放好。', '再', '放', '两本']);
  assert.deepEqual(timeline.words.map(word => [word.startUs, word.endUs]), unified.words.map(word => [word.startUs, word.endUs]));
  const shot1 = timeline.clips.find(clip => clip.logicalCode === 'P1')!;
  const shot2 = timeline.clips.find(clip => clip.logicalCode === 'P2')!;
  assert.equal(shot1.timelineStartFrame, 0);
  assert.equal(shot1.timelineEndFrame, 40);
  assert.equal(shot2.timelineStartFrame, 40);
  assert.equal(shot2.timelineStartUs, 1_600_000);
  assert.equal(timeline.clips[timeline.clips.length - 1].timelineEndUs, timeline.totalDurationUs);
  // 04 切点规划仍可显式启用：只改画面取段，整段声音/字幕/行窗口预算不漂移。
  const lineTakes: SchedulingLineTake[] = [
    { lineIndex: 0, text: line0, missing: null, takeInUs: 500_000, takeOutUs: 8_000_000,
      candidates: [p1], need: { subject: '本', detail: null, action: '放' } },
    { lineIndex: 1, text: line1, missing: null, takeInUs: 500_000, takeOutUs: 8_000_000,
      candidates: [p2], need: { subject: '本', detail: null, action: '放' } },
  ];
  const legacyLineTakes = arrangeFormulaTime({ plan, materials, narrations: [], judgment: null, scriptNumber: '1', copyIndex: 1,
    unifiedNarration: unified, lineTakes });
  const cutFitTimeline = arrangeFormulaTime({ plan, materials, narrations: [], judgment: null, scriptNumber: '1', copyIndex: 1,
    unifiedNarration: unified, lineTakes, cutFitVersion: CUT_FIT_VERSION });
  assert.equal(cutFitTimeline.cutFitVersion, CUT_FIT_VERSION);
  assert.equal(cutFitTimeline.cutDecisions?.length, 2, '统一整稿配音每句仍产出切点决策');
  assert.deepEqual(cutFitTimeline.sounds, legacyLineTakes.sounds, '整段 WAV 仍只排一次且起止不漂移');
  assert.deepEqual(cutFitTimeline.words, legacyLineTakes.words, '整段真实词字幕时间不漂移');
  assert.deepEqual(validateFormulaShortFilm({ plan, timeline: cutFitTimeline, materials }), []);
  assert.deepEqual(cutFitTimeline.clips.map(clip => clip.timelineEndFrame), legacyLineTakes.clips.map(clip => clip.timelineEndFrame),
    '画面预算仍按真实行窗口帧数');
  assert.throws(() => arrangeFormulaTime({ plan, materials, narrations: [], judgment: null, scriptNumber: '1', copyIndex: 1,
    unifiedNarration: { ...unified, lines: [unified.lines[0], { ...unified.lines[1], windowStartUs: 1_700_000 }] } }),
  /整稿配音|窗口|行/);
  assert.throws(() => arrangeFormulaTime({ plan, materials, narrations: [], judgment: null, scriptNumber: '1', copyIndex: 1,
    unifiedNarration: { ...unified, durationUs: 3_300_000 } }), /整稿配音|窗口|时长/);
  assert.throws(() => arrangeFormulaTime({ plan, materials, narrations: [], judgment: null, scriptNumber: '1', copyIndex: 1,
    unifiedNarration: { ...unified, lines: [unified.lines[0]] } }), /整稿配音|缺少|行/);
}
console.log('live-mixcut scheduling tests passed');
