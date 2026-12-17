import assert from 'node:assert/strict';
import {
  COPY_MAX_CALLS, COPY_REPAIR_ATTEMPTS, COPY_VOICE_WITHDRAW_ATTEMPTS, COPY_CHARS_PER_SECOND,
  targetCharsForDuration, charBoundsForTarget, cnLength,
  splitCopiesIntoLines, findResidualRuns, copiesTooSimilar, endingMissing, ctaLineSatisfied, linesEndingMissing,
  writeViralCopy, ViralCopyError, mapParagraphLabel, LEGACY_COPY_PROMPT_VERSION,
  type ViralCopyInput, type ViralCopyDeps, type ViralCopySellingPoint, type ViralCopyTemplateInput,
} from '../lib/live-mixcut/viral/copywriter.ts';
import type { ViralMaterialItem } from '../lib/live-mixcut/viral/material-catalog.ts';

/**
 * 07 写文案：按爆文模板改写。
 *
 * 只测纯逻辑和注入的假文本模型：不连数据库、不读文件、不调用任何真实收费模型。
 * 假的模型按提示词里的 kind 回固定 JSON，用来验证整条链、口播台词保护、
 * 切行、整批判重、残留检查、调用上限和文风缓存命中。
 */

// ---------------------------------------------------------------------------
// 测试夹具：编造的模板、卖点和素材，不用真实业务数据。
// ---------------------------------------------------------------------------

const TEMPLATE: ViralCopyTemplateInput = {
  id: 'tpl-1',
  scriptCode: 'J1',
  category: '沙发',
  subCategory: '真皮沙发',
  name: '云朵真皮沙发',
  title: '客厅不大也能放的真皮沙发',
  refText: '开头先问：你家客厅是不是也不大？\n中间说：挑沙发那阵子，我跑了很多家店。\n结尾给理由：喜欢就早点下手。',
  structureText: '钩子>痛点>卖点>逼单',
  structureSummary: '先问一句，再说顾虑，最后给理由',
  contentFingerprint: 'tpl-fingerprint-1',
};

const VO_LINE_1 = '养猫三年，我终于敢买真皮沙发了。';
const VO_LINE_2 = '预算想买真皮沙发的，机会来了。';
const VO_LINES = [VO_LINE_1, VO_LINE_2];

/** 卖点：一条有镜头、一条没镜头、一条不知道。 */
const POINTS = [
  { id: 'sp1', title: '半青皮', factText: '采用半青皮，皮面厚 1.2 毫米', detail: '半青皮耐刮', limits: ['仅中荔枝纹款'], checked: true, hasFootage: true },
  { id: 'sp2', title: '高靠背', factText: '靠背高 97 厘米', detail: '靠背 97 厘米，靠上去脖子不悬空', limits: [], checked: true, hasFootage: false },
  { id: 'sp3', title: '框架质保', factText: '框架质保 20 年', detail: '框架质保 20 年', limits: [], checked: true, hasFootage: null },
];

/** 本平台可用素材：按素材分组汇总画面内容，口播镜头带台词。 */
const MATERIALS = [
  {
    assetId: 'asset-g1', contentFingerprint: 'fp-g1', logicalCode: 'G1', category: 'G',
    group: '悬念-抗造', platforms: ['淘宝信息流' as const], fileName: 'G1_钩子镜头_悬念-抗造_淘宝信息流_单人出镜_猫爪划皮面.mp4',
    description: '猫爪划过皮面', sellingPoints: ['半青皮'], actions: ['猫爪划皮面'],
    usableInUs: 600_000, usableOutUs: 2_500_000, voiceOver: false, voLine: null, speechText: null, missing: [] as string[],
  },
  {
    assetId: 'asset-vo1', contentFingerprint: 'fp-vo1', logicalCode: 'VO1', category: 'VO',
    group: '口播-真人', platforms: [] as Array<'淘宝信息流'>, fileName: 'VO1_通用口播话术_口播-真人_全平台_单人出镜_“养猫三年，我终于敢买真皮沙发了。”.mp4',
    description: '', sellingPoints: [] as string[], actions: [] as string[],
    usableInUs: 1_200_000, usableOutUs: 4_200_000, voiceOver: true, voLine: VO_LINE_1,
    speechText: '养猫三年我终于敢买真皮沙发了', missing: [] as string[],
  },
];

function baseInput(overrides: Partial<ViralCopyInput> = {}): ViralCopyInput {
  return {
    template: TEMPLATE,
    platform: '淘宝信息流',
    durationSec: 15,
    sellingPoints: POINTS,
    materials: MATERIALS,
    voLines: VO_LINES,
    ...overrides,
  };
}

/** 首稿：一条口播逐字写在钩子里，段落齐全，字数落在 15 秒的区间内。 */
const GOOD_DRAFT = {
  title: '真皮沙发也能放心养猫',
  coverTitleParts: { primary: '养猫也能买真皮', secondary: '关键看皮面' },
  note: '把模板里的顾虑换成了半青皮和真皮打理，保留了先问后答的节奏。',
  segments: [
    { label: '钩子', text: VO_LINE_1, refs: [] },
    { label: '痛点', text: '怕猫抓、怕难打理，很多人卡在这一步。', refs: [1] },
    { label: '卖点', text: '这张沙发用半青皮，猫爪划一下也不心疼。', refs: [2] },
    { label: '逼单', text: '点下方链接看看。', refs: [] },
  ],
};

type PromptKind = 'point_filter' | 'template_analysis' | 'draft' | 'repair'
  | 'filter' | 'style' | 'length' | 'humanize' | 'smooth' | 'ending' | 'residual' | 'dedupe' | 'note' | 'vo';

interface RecordedCall {
  kind: PromptKind;
  systemPrompt: string;
  userPrompt: string;
  payload: Record<string, unknown>;
}

type Handler = (payload: Record<string, unknown>, attempt: number) => unknown;

/** 按提示词里的 kind 回答的假模型；没准备回答的步骤直接报错，防止偷偷多调。 */
function makeModel(handlers: Partial<Record<PromptKind, Handler>>) {
  const calls: RecordedCall[] = [];
  const counters = new Map<PromptKind, number>();
  const model = {
    id: 'fake-text', name: '假文本模型', model: 'fake-text/1',
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
      const kind = String(payload.kind ?? '').replace(/^viral_/, '') as PromptKind;
      calls.push({ kind, systemPrompt: input.systemPrompt, userPrompt: input.userPrompt, payload });
      const attempt = (counters.get(kind) ?? 0) + 1;
      counters.set(kind, attempt);
      const handler = handlers[kind];
      if (!handler) throw new Error(`测试没有为 ${kind} 准备回答`);
      const reply = handler(payload, attempt);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { model, calls };
}

function makeDeps(model: ViralCopyDeps['model'], overrides: Partial<ViralCopyDeps> = {}): ViralCopyDeps {
  return { model, signal: new AbortController().signal, ...overrides };
}

/** 正常链路的回答：卖点筛选、文风、首稿、去 AI 味、朗读、修改说明。 */
function happyHandlers(extra: Partial<Record<PromptKind, Handler>> = {}): Partial<Record<PromptKind, Handler>> {
  return {
    point_filter: () => ({ keep: [1, 2] }),
    template_analysis: () => ({ 说话感觉: '像朋友聊天', 开头词: ['你家', '是不是'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给个理由', 禁用词: ['绝了'] }),
    draft: () => GOOD_DRAFT,
    ...extra,
  };
}

async function expectCopyError(promise: Promise<unknown>, code: string, label: string): Promise<ViralCopyError> {
  try {
    await promise;
  } catch (error) {
    assert(error instanceof ViralCopyError, `${label}：应抛 ViralCopyError，实际是 ${String(error)}`);
    assert.equal(error.code, code, `${label}：错误码`);
    return error;
  }
  assert.fail(`${label}：本应失败却成功了`);
}

// ---------------------------------------------------------------------------
// 1. 字数口径：写作按每秒 4 字；平台默认时长在 platforms.ts。
// ---------------------------------------------------------------------------

assert.equal(COPY_CHARS_PER_SECOND, 4, '写作目标按每秒 4 字，不用配音估算的 4.1');
assert.equal(targetCharsForDuration(15), 60);
assert.equal(targetCharsForDuration(30), 120);
assert.deepEqual(charBoundsForTarget(60), { min: 51, max: 69 }, '目标字数上下浮动 15%，下限 20');
assert.deepEqual(charBoundsForTarget(10), { min: 20, max: 23 }, '短目标的下限也是 20 字');
assert.equal(cnLength('a你,好1。'), 2, '字数只数中文字符');

const { VIRAL_DEFAULT_DURATIONS } = await import('../lib/live-mixcut/viral/platforms.ts');
assert.equal(VIRAL_DEFAULT_DURATIONS['淘宝信息流'], 15);
assert.equal(VIRAL_DEFAULT_DURATIONS['抖音'], 15);
assert.equal(VIRAL_DEFAULT_DURATIONS['小红书'], 30);
assert.equal(VIRAL_DEFAULT_DURATIONS['详情页'], 30);

// ---------------------------------------------------------------------------
// 2. 切行：按句切，每行约 18 字，过长在逗号处切；口播台词整句不切。
// ---------------------------------------------------------------------------

assert.equal(mapParagraphLabel('钩子'), 'hook');
assert.equal(mapParagraphLabel('开场白'), 'hook');
assert.equal(mapParagraphLabel('痛点'), 'pain');
assert.equal(mapParagraphLabel('卖点二'), 'selling_point');
assert.equal(mapParagraphLabel('逼单'), 'cta');
assert.equal(mapParagraphLabel('收尾'), 'cta');
assert.equal(mapParagraphLabel('品牌故事'), '品牌故事', '认不出的段落标签原样保留');

const splitLines = splitCopiesIntoLines([
  { label: '钩子', text: '客厅不大也能放下。', sellingPointIds: ['sp1'] },
  {
    label: '卖点',
    text: '这张沙发用的半青皮，猫爪划一下也不心疼，打理起来很省心。',
    sellingPointIds: ['sp1', 'sp2'],
  },
  { label: '逼单', text: '喜欢就点下方链接看看。', sellingPointIds: [] },
], VO_LINES);
assert.deepEqual(splitLines.map(line => line.text), [
  '客厅不大也能放下。',
  '这张沙发用的半青皮，猫爪划一下也不心疼，',
  '打理起来很省心。',
  '喜欢就点下方链接看看。',
], '长句在逗号处切开，不硬切词');
assert(splitLines.every(line => cnLength(line.text) <= 18), '每行约 18 字');
assert.equal(splitLines[0].paragraph, 'hook');
assert.equal(splitLines[1].paragraph, 'selling_point');
assert.deepEqual([...splitLines[1].sellingPointIds], ['sp1', 'sp2']);
assert.equal(splitLines.at(-1)!.paragraph, 'cta');
assert.ok(ctaLineSatisfied(splitLines.at(-1)!), '最后一行是号召下单');
assert(!ctaLineSatisfied(splitLines[1]), '卖点行不是号召下单');
// 逼单段最后一句不一定带「下单」类词，切行不能把末段标签丢掉。
const ctaByLabel = splitCopiesIntoLines([
  { label: '钩子', text: '先问一句。', sellingPointIds: [] },
  { label: '逼单', text: '同款已经上架，喜欢的自己去挑一件合适的。', sellingPointIds: [] },
], VO_LINES);
assert.equal(ctaByLabel.at(-1)!.paragraph, 'cta');
assert.equal(ctaLineSatisfied(ctaByLabel.at(-1)!), false, '这一句本身没有号召下单词');
assert.equal(linesEndingMissing(ctaByLabel), false, '末段标签是逼单也算结尾合格');
assert.deepEqual(splitLines.map(line => line.index), [1, 2, 3, 4], '行号从 1 开始');

const voLong = '养猫三年我终于敢买真皮沙发了这句话本身就超过十八个字了吧';
const voLinesSplit = splitCopiesIntoLines([{ label: '钩子', text: `开头说一句，${voLong}。`, sellingPointIds: [] }],
  [voLong]);
const voLine = voLinesSplit.find(line => line.isVoiceOver);
assert(voLine, '逐字写着口播台词的行要标出来');
assert.equal(voLine.text.includes(voLong), true, '口播台词整句保留，即使超过 18 字也不切');
assert.equal(voLine.voIndex, 0);
assert.equal(voLinesSplit[0].isVoiceOver, false, '前面的短句不是口播');

// ---------------------------------------------------------------------------
// 3. 参考文案残留：连续 12 个中文字相同就算残留。
// ---------------------------------------------------------------------------

const residualHits = findResidualRuns('今天聊客厅里这张真皮沙发的打理问题。', '其实客厅里这张真皮沙发的打理问题不复杂。');
assert.equal(residualHits.length, 1);
assert(residualHits[0].length >= 12);
assert.deepEqual(findResidualRuns('今天聊客厅里这张真皮沙发的打理问题。', '这是一段完全不相干的参考文案句子。'), []);

// ---------------------------------------------------------------------------
// 4. 整批判重：整句不重复（口播豁免）、前 14 字相同、相似度 72%。
// ---------------------------------------------------------------------------

assert.equal(copiesTooSimilar('今天带大家看看这张沙发的坐感', '今天带大家看看这张沙发的坐感', []), true, '完全相同');
assert.equal(copiesTooSimilar('养猫三年我终于敢买真皮沙发了真的', '养猫三年我终于敢买真皮沙发了假的', []), true,
  '前 14 个字相同');
assert.equal(copiesTooSimilar('客厅里想放一张真皮沙发又怕难打理', '客厅里想放一张真皮沙发又担心难打理', []), true,
  '相似度 72% 以上');
assert.equal(copiesTooSimilar('客厅要选一张好打理的沙发', '预算有限也能买到真皮沙发', []), false, '不相干的两句');
assert.equal(copiesTooSimilar(
  `${VO_LINE_1}今天说沙发。`,
  `${VO_LINE_1}今天聊客厅。`,
  VO_LINES,
), false, '口播台词整句豁免');
assert.equal(copiesTooSimilar('今天说沙发。', '今天说沙发。', VO_LINES), true, '整句重复（非口播）算重复');

// ---------------------------------------------------------------------------
// 5. 结尾检查：末段标签是逼单类或末句是号召下单。
// ---------------------------------------------------------------------------

assert.equal(endingMissing([{ label: '钩子', text: '先问一句。', sellingPointIds: [] },
  { label: '总结', text: '今天就聊到这里。', sellingPointIds: [] }]), true);
assert.equal(endingMissing([{ label: '钩子', text: '先问一句。', sellingPointIds: [] },
  { label: '逼单', text: '点下方链接看看。', sellingPointIds: [] }]), false);
assert.equal(endingMissing([{ label: '总结', text: '喜欢就点下方链接看看。', sellingPointIds: [] }]), false,
  '末句命中号召下单也算合格');

// ---------------------------------------------------------------------------
// 6. 正常链路：模板拆解 → 卖点筛选 → 一次首稿；不再全文润色或补说明。
// ---------------------------------------------------------------------------

{
  const { model, calls } = makeModel(happyHandlers());
  const cacheWrites: Array<{ templateFingerprint: string; modelIdentity: unknown; analysis: unknown }> = [];
  const result = await writeViralCopy(baseInput(), makeDeps(model, {
    retryDelaysMs: [],
    styleCache: {
      read: () => null,
      write: (input) => { cacheWrites.push(input); },
    },
  }));

  assert.equal(result.title, '真皮沙发也能放心养猫');
  assert.deepEqual(result.coverTitleParts, { primary: '养猫也能买真皮', secondary: '关键看皮面' });
  assert.equal(result.note, GOOD_DRAFT.note);
  assert.equal(result.noteMissing, false);
  assert.deepEqual(calls.map(call => call.kind), ['point_filter', 'template_analysis', 'draft']);
  assert.equal(result.callCount, 1, '脚本自身只算首稿；准备请求由批次统计单列');
  assert.equal(result.targetChars, 60);
  assert.equal(result.charCount, cnLength(result.bodyText));
  assert.deepEqual(result.whitelistPointIds, ['sp1', 'sp2']);
  assert.deepEqual(result.warnings, []);
  assert(result.bodyText.includes(VO_LINE_1), '正文逐字保留口播台词');
  const voLine = result.lines.find(line => line.isVoiceOver);
  assert(voLine && voLine.text === VO_LINE_1 && voLine.voIndex === 0, '口播行带台词序号');
  assert.equal(result.style.cached, false);
  assert.equal(cacheWrites.length, 1, '模板拆解成功写一次缓存');
  assert.deepEqual(cacheWrites[0].modelIdentity,
    { providerId: 'fake-text', model: 'fake-text/1', promptVersion: LEGACY_COPY_PROMPT_VERSION });

  const draftCall = calls.find(call => call.kind === 'draft')!;
  const draftPrompt = draftCall.userPrompt;
  assert.match(draftPrompt, /悬念-抗造/);
  assert.match(draftPrompt, /猫爪划过皮面/);
  assert.match(draftPrompt, new RegExp(VO_LINE_1));
  const voicePrompt = JSON.parse(draftCall.userPrompt) as {
    voiceOverLines: Array<{ logicalCode: string; voLine: string; platforms: string[] }>;
    rules: string[];
  };
  assert.deepEqual(voicePrompt.voiceOverLines.map(item => [item.logicalCode, item.voLine, item.platforms]),
    [['VO1', VO_LINE_1, []]]);
  assert(voicePrompt.rules.some(rule => rule.includes('核对来源') && rule.includes('语气和节奏')));
  assert.match(draftPrompt, /有镜头/);
  assert.match(draftPrompt, /60/);
  assert.match(draftPrompt, /你家客厅是不是也不大/);
  assert.match(draftCall.systemPrompt, /广告法|极限词/);
}

// 7. 缓存命中：同一模板与卖点准备不再调用模型。
{
  const cachedAnalysis = { feel: '像专家讲解', openingWords: ['先说结论'], sentenceLength: '中长句',
    hookPattern: '先说结论', endingPattern: '给行动', bannedWords: ['家人们'] };
  const { model, calls } = makeModel({
    ...happyHandlers(),
    template_analysis: () => { throw new Error('缓存命中后不应再分析模板'); },
    point_filter: () => { throw new Error('缓存命中后不应再筛选卖点'); },
  });
  const result = await writeViralCopy(baseInput(), makeDeps(model, {
    retryDelaysMs: [],
    styleCache: { read: () => cachedAnalysis, write: () => { throw new Error('缓存命中后不应再写缓存'); } },
    pointFilterCache: {
      read: () => ({ pointIds: ['sp1', 'sp2'], degraded: false }),
      write: () => { throw new Error('缓存命中后不应再写缓存'); },
    },
  }));
  assert.deepEqual(calls.map(call => call.kind), ['draft']);
  assert.equal(result.callCount, 1);
  assert.equal(result.style.cached, true);
  assert.match(calls[0].userPrompt, /像专家讲解/);
}

// 7.5 同模板变体：兄弟文案和轮换主卖点写进首稿提示词。
{
  const { model, calls } = makeModel(happyHandlers());
  await writeViralCopy(baseInput({
    siblingVariants: [{ title: '旧标题', excerpt: '旧正文：这张沙发用半青皮。' }],
  }), makeDeps(model, { retryDelaysMs: [] }));
  const draftPrompt = calls.find(call => call.kind === 'draft')!.userPrompt;
  assert.match(draftPrompt, /旧标题/);
  assert.match(draftPrompt, /旧正文/);
  assert.match(draftPrompt, /第 2 条卖点/);
}

// 8. DJ 模板：首稿不合结构只重取一次；不再进入全文润色。
{
  const opening = '把沙发转个方向，底下这一眼才是重点。';
  const segments = [
    { label: '动作开场', text: opening, refs: [] },
    { label: '翻底展示', text: '翻过来能看实木框架，框架质保二十年，挑沙发这地方可以多看一眼。', refs: [1] },
    { label: '逼单', text: '对比框架，点下方看看。', refs: [] },
  ];
  const { model, calls } = makeModel(happyHandlers({
    template_analysis: () => ({ 钩子套路: '转动沙发制造悬念', 结构走向: segments.map(segment => segment.label) }),
    draft: (_payload, attempt) => ({ ...GOOD_DRAFT, segments: attempt === 1
      ? [{ ...segments[0], text: VO_LINE_1 }, ...segments.slice(1)] : segments }),
  }));
  const input = baseInput({
    platform: '抖音',
    template: { ...TEMPLATE, scriptCode: 'DJ381', structureSummary: '',
      refText: '标题：看看框架 正文：仔细观察沙发背后的框架，再把产品翻转，大家靠近看看结构。' },
    focusPointId: 'sp3',
  });
  const result = await writeViralCopy(input, makeDeps(model, { retryDelaysMs: [] }));
  assert.deepEqual(result.whitelistPointIds, ['sp3']);
  assert.equal(result.segments[0].text, opening);
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2);
  assert.deepEqual(calls.map(call => call.kind), ['template_analysis', 'draft', 'draft']);
  assert(!result.lines.some(line => line.isVoiceOver));

  const noFootage = makeModel(happyHandlers());
  await expectCopyError(writeViralCopy({
    ...input, sellingPoints: POINTS.map(point => ({ ...point, materialCodes: ['G1'] })),
  }, makeDeps(noFootage.model)), 'draft_invalid', '有对照结果的卖点均无抖音镜头时停止写稿');
  assert.equal(noFootage.calls.length, 0);
}

// 9. 硬问题合并一次局部修补：后文断裂和照抄一起修，未命中的段保持原句。
{
  const refEcho = '客厅里这张真皮沙发的打理问题其实一点都不复杂。';
  const template = { ...TEMPLATE, refText: `开头先说：${refEcho}\n结尾给理由：喜欢就早点下手。` };
  const initial = {
    ...GOOD_DRAFT,
    segments: [
      { label: '钩子', text: '同样的户型，为什么我们家更显大？', refs: [] },
      { label: '痛点', text: refEcho, refs: [1] },
      GOOD_DRAFT.segments[2],
      GOOD_DRAFT.segments[3],
    ],
  };
  const repaired = {
    ...GOOD_DRAFT,
    segments: [
      { label: '钩子', text: VO_LINE_1, refs: [] },
      { label: '痛点', text: '真皮沙发的打理没有想象中麻烦，日常擦一擦就行。', refs: [1] },
      GOOD_DRAFT.segments[2],
      GOOD_DRAFT.segments[3],
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => initial, repair: () => repaired }));
  const result = await writeViralCopy(baseInput({ template }), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(calls.filter(call => call.kind === 'repair').length, 1);
  assert.deepEqual(calls.map(call => call.kind), ['point_filter', 'template_analysis', 'draft', 'repair']);
  const repairPrompt = JSON.parse(calls.find(call => call.kind === 'repair')!.userPrompt) as {
    issues: Array<{ code: string; lineNumbers?: number[] }>
  };
  assert.deepEqual(repairPrompt.issues.map(issue => issue.code).sort(), ['copy_break', 'residual_reference']);
  assert.deepEqual(repairPrompt.issues.find(issue => issue.code === 'copy_break')?.lineNumbers, [1, 2],
    '断裂问题要带行号交给局部修补');
  assert.deepEqual(findResidualRuns(result.bodyText, template.refText), []);
  assert(result.bodyText.includes(VO_LINE_1));
  assert.equal(result.segments[2].text, GOOD_DRAFT.segments[2].text, '未命中的卖点段原样保留');
  assert.equal(result.segments[3].text, GOOD_DRAFT.segments[3].text, '未命中的行动段原样保留');
  assert(result.warnings.some(item => item.code === 'copy_continuity_repaired'), '修补结果在写稿结果里标黄');
}

// 10. 修补一次仍照抄 → 只这一条失败，不继续全文重写。
{
  const refEcho = '客厅里这张真皮沙发的打理问题其实一点都不复杂。';
  const template = { ...TEMPLATE, refText: `开头先说：${refEcho}\n结尾给理由：喜欢就早点下手。` };
  const echoing = {
    ...GOOD_DRAFT,
    segments: [GOOD_DRAFT.segments[0],
      { label: '痛点', text: refEcho, refs: [1] }, ...GOOD_DRAFT.segments.slice(2)],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => echoing, repair: () => echoing }));
  await expectCopyError(writeViralCopy(baseInput({ template }), makeDeps(model, { retryDelaysMs: [] })),
    'residual_reference', '残留硬门禁');
  assert.equal(calls.filter(call => call.kind === 'repair').length, 1);
}

// 11. 字数偏离、结尾偏弱、缺修改说明只标黄/灰，不再调用修复或判失败。
{
  const shortDraft = {
    ...GOOD_DRAFT,
    note: '',
    segments: [
      { label: '钩子', text: VO_LINE_1, refs: [] },
      { label: '痛点', text: '这一句写得很短。', refs: [1] },
      { label: '总结', text: '今天就聊到这里。', refs: [] },
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => shortDraft }));
  const result = await writeViralCopy(baseInput(), makeDeps(model, { retryDelaysMs: [] }));
  assert.deepEqual(calls.map(call => call.kind), ['point_filter', 'template_analysis', 'draft']);
  assert.equal(result.noteMissing, true);
  assert(result.warnings.some(item => item.code === 'length_out_of_range' && item.level === 'yellow'));
  assert(result.warnings.some(item => item.code === 'weak_cta' && item.level === 'yellow'));
  assert(result.warnings.some(item => item.code === 'note_missing' && item.level === 'gray'));
}

// 12. 首稿空/坏结构只重取一次；调用预算耗尽时停止。
{
  const { model, calls } = makeModel(happyHandlers({ draft: () => ({ segments: [] }) }));
  const error = await expectCopyError(writeViralCopy(baseInput(), makeDeps(model, { retryDelaysMs: [] })),
    'draft_invalid', '首稿两次都非法');
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2);
  assert.equal(error.callCount, 2);
  assert.equal(COPY_MAX_CALLS, 6);

  const { model: limited, calls: limitedCalls } = makeModel(happyHandlers({ draft: () => ({ segments: [] }) }));
  await expectCopyError(writeViralCopy(baseInput(), makeDeps(limited, { maxCalls: 1, retryDelaysMs: [] })),
    'budget_exhausted', '预算耗尽');
  assert.equal(limitedCalls.filter(call => call.kind === 'draft').length, 1);
}

// 13. 准备失败降级：卖点筛选失败保留全部，首稿仍正常完成。
{
  const { model, calls } = makeModel(happyHandlers({
    point_filter: () => { throw new Error('筛选调用失败'); },
  }));
  const result = await writeViralCopy(baseInput(), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(result.filterDegraded, true);
  assert.deepEqual(result.whitelistPointIds, ['sp1', 'sp2', 'sp3']);
  assert.equal(calls.filter(call => call.kind === 'point_filter').length, 1);
  assert(result.warnings.some(item => item.code === 'filter_degraded' && item.level === 'yellow'));
}

// 14. 显式预分配口播：提示词带素材文件夹与位置提示，只要求逐字保留这一句。
{
  const MATERIALS_WITH_SLOTS = [
    MATERIALS[0],
    { ...MATERIALS[1], folders: ['speech_opening' as const] },
    { ...MATERIALS[1], assetId: 'asset-other-code', logicalCode: 'VO3', folders: ['promo_ending' as const] },
    { ...MATERIALS[1], assetId: 'asset-other-line', voLine: VO_LINE_2 },
    {
      ...MATERIALS[1],
      assetId: 'asset-vo2', contentFingerprint: 'fp-vo2', logicalCode: 'VO2',
      fileName: 'VO2_通用口播话术_口播-真人_全平台_单人出镜.mp4',
      voLine: VO_LINE_2, speechText: '预算想买真皮沙发的机会来了', folders: ['promo_ending' as const],
    },
  ];
  const assignment = {
    code: 'VO1', line: VO_LINE_1, placement: 'opening' as const, folders: ['speech_opening' as const],
  };
  const { model, calls } = makeModel(happyHandlers());
  const result = await writeViralCopy(baseInput({
    materials: MATERIALS_WITH_SLOTS,
    voiceOverAssignment: assignment,
  }), makeDeps(model, { retryDelaysMs: [] }));

  const prompt = JSON.parse(calls.find(call => call.kind === 'draft')!.userPrompt) as {
    hardRules: string[];
    voiceOverLines: Array<{ logicalCode: string; folders: string[]; placement: string; placementLabel: string }>;
    voiceOverReference: Array<{ logicalCode: string; folders: string[]; placementLabel: string }>;
    voiceOverAssignment?: { line: string; placementLabel: string };
  };
  assert.deepEqual(prompt.voiceOverLines.map(item => [item.logicalCode, item.placement, item.placementLabel, item.folders]),
    [['VO1', 'opening', '适合开头', ['speech_opening']]], '只列这一句，并带素材文件夹与位置提示');
  assert.deepEqual(prompt.voiceOverReference.map(item => [item.logicalCode, item.placementLabel, item.folders]),
    [['VO1', '适合开头', ['speech_opening']]], '原声参考按分配的编号和台词筛选');
  assert.equal(prompt.voiceOverAssignment?.line, VO_LINE_1);
  assert.equal(prompt.voiceOverAssignment?.placementLabel, '适合开头');
  const hardRules = prompt.hardRules.join('\n');
  assert(hardRules.includes(VO_LINE_1), '必填口播就是这一句');
  assert(!hardRules.includes(VO_LINE_2), '不再把本平台其他口播台词列为必填');
  assert.equal(result.callCount, 1);
  assert(result.bodyText.includes(VO_LINE_1));
}

// 15. 拿到预分配但首稿漏写：把这一句补回来，只用一次局部修补。
{
  const assignment = {
    code: 'VO1', line: VO_LINE_1, placement: 'any' as const, folders: ['speech_opening' as const],
  };
  const withoutAssigned = {
    ...GOOD_DRAFT,
    segments: [{ label: '钩子', text: VO_LINE_2, refs: [] }, ...GOOD_DRAFT.segments.slice(1)],
  };
  const repaired = { ...GOOD_DRAFT, segments: [
    { ...GOOD_DRAFT.segments[0]!, text: `她说，${VO_LINE_1}` }, ...GOOD_DRAFT.segments.slice(1),
  ] };
  const { model, calls } = makeModel(happyHandlers({ draft: () => withoutAssigned, repair: () => repaired }));
  const result = await writeViralCopy(baseInput({
    voiceOverAssignment: assignment,
    materials: [MATERIALS[0], { ...MATERIALS[1], folders: ['speech_opening' as const] }],
  }), makeDeps(model, { retryDelaysMs: [] }));

  assert.deepEqual(calls.filter(call => call.kind === 'repair').length, 1, '漏写预分配口播走既有的单次修补');
  const repairPrompt = JSON.parse(calls.find(call => call.kind === 'repair')!.userPrompt) as {
    issues: Array<{ code: string; requiredVoiceLines?: string[] }>;
  };
  assert.deepEqual(repairPrompt.issues.map(issue => issue.code), ['vo_missing', 'vo_unauthorized']);
  assert.deepEqual(repairPrompt.issues[0].requiredVoiceLines, [VO_LINE_1], '修补只要求补这一句');
  assert.deepEqual(result.lines.slice(0, 2).map(item => [item.text, item.isVoiceOver]),
    [['她说，', false], [VO_LINE_1, true]]);
  assert(!result.bodyText.includes(VO_LINE_2), '首稿里的其他口播台词被换掉了');
}

// 16. 显式无口播名额（纯配音）：不列必填口播、不触发漏口播、不调用修补。
{
  const PURE_DRAFT = {
    ...GOOD_DRAFT,
    segments: [
      { label: '钩子', text: '客厅不大也能放下一张真皮沙发。', refs: [] },
      GOOD_DRAFT.segments[1],
      GOOD_DRAFT.segments[2],
      GOOD_DRAFT.segments[3],
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => PURE_DRAFT }));
  const result = await writeViralCopy(baseInput({
    voiceOverAssignment: null,
    materials: [MATERIALS[0], { ...MATERIALS[1], folders: ['speech_opening' as const] }],
  }), makeDeps(model, { retryDelaysMs: [] }));

  assert.deepEqual(calls.map(call => call.kind), ['point_filter', 'template_analysis', 'draft'],
    '纯配音模式不会因为漏口播再调用模型');
  const prompt = JSON.parse(calls.find(call => call.kind === 'draft')!.userPrompt) as {
    hardRules: string[];
    rules: string[];
    voiceOverLines: unknown[];
    voiceOverReference: unknown[];
  };
  assert.deepEqual(prompt.voiceOverLines, [], '纯配音不列必填口播清单');
  assert.deepEqual(prompt.voiceOverReference, [], '纯配音不列原声参考');
  assert(!prompt.hardRules.join('\n').includes('必填口播台词'), '纯配音不再有必填口播硬要求');
  assert(prompt.rules.some(rule => rule.includes('纯配音')), '提示词明确要求整篇配音');
  assert.equal(result.callCount, 1);
  assert(!result.bodyText.includes(VO_LINE_1));
  assert(!result.bodyText.includes(VO_LINE_2));
}

// 17. 纯配音模式偷用本平台其他口播台词：拦下并给一次修补，仍不改则判这条失败。
{
  const PURE_DRAFT = {
    ...GOOD_DRAFT,
    segments: [
      { label: '钩子', text: VO_LINE_2, refs: [] },
      GOOD_DRAFT.segments[1],
      GOOD_DRAFT.segments[2],
      GOOD_DRAFT.segments[3],
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => PURE_DRAFT, repair: () => PURE_DRAFT }));
  const error = await expectCopyError(writeViralCopy(baseInput({
    voiceOverAssignment: null,
    materials: [MATERIALS[0], { ...MATERIALS[1], folders: ['speech_opening' as const] }],
  }), makeDeps(model, { retryDelaysMs: [] })), 'vo_unauthorized', '纯配音不得偷用其他口播台词');
  assert.equal(calls.filter(call => call.kind === 'repair').length, 1, '先给模型一次修补机会');
  assert(error.message.includes('口播'));
}

// 18. 未传预分配字段的兼容调用：口播只是候选，写纯配音稿也正常通过。
{
  const noVoiceDraft = {
    ...GOOD_DRAFT,
    segments: [
      { label: '钩子', text: '客厅不大也能放下一张真皮沙发。', refs: [] },
      GOOD_DRAFT.segments[1],
      GOOD_DRAFT.segments[2],
      GOOD_DRAFT.segments[3],
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => noVoiceDraft }));
  const result = await writeViralCopy(baseInput(), makeDeps(model, { retryDelaysMs: [] }));
  assert.deepEqual(calls.map(call => call.kind), ['point_filter', 'template_analysis', 'draft'],
    '兼容模式没写口播不再判红、不再修补');
  assert.equal(result.voiceOverAdopted, false, '没引用任何原声就是纯配音稿');
  assert(![VO_LINE_1, VO_LINE_2].some(line => result.bodyText.includes(line)));
  const prompt = JSON.parse(calls.find(call => call.kind === 'draft')!.userPrompt) as { hardRules: string[] };
  assert(!prompt.hardRules.join('\n').includes('必填'), '旧口径的必填口播要求已经撤掉');
}

// ---------------------------------------------------------------------------
// M72 等价夹具：同一句原声配两条稿，一条接落地矮脚，一条在「显大→这是什么皮」
// 处话题断裂。真实 PS838 的 M72 数据不在单测里，靠语义等价的台词验收：
// 实际原声、计划台词、位置提示和主卖点与写稿链路一致，判断只看「原声＋后文」。
// ---------------------------------------------------------------------------

const M72_LINE = '同样的户型，为什么我们家更显大？';
const M72_ACTUAL = '同样户型为什么我们家的更显大';

function m72Material(): ViralMaterialItem {
  return {
    assetId: 'asset-m72', contentFingerprint: 'fp-m72', logicalCode: 'M72', category: 'VO', group: '口播-真人',
    platforms: [], fileName: 'M72_口播_显大.mp4', description: '', sellingPoints: [], actions: [],
    usableInUs: 0, usableOutUs: 4_000_000, voiceOver: true, voLine: M72_LINE, speechText: M72_ACTUAL,
    voiceReference: {
      id: 'ref-m72', revision: 1, source: 'planned_line', text: M72_LINE,
      plannedLine: M72_LINE, actualText: M72_ACTUAL, inUs: 0, outUs: 4_000_000,
    },
    folders: ['speech_opening'], missing: [],
  };
}

const M72_ASSIGNMENT = {
  code: 'M72', line: M72_LINE, actualText: M72_ACTUAL,
  placement: 'opening' as const, folders: ['speech_opening' as const],
};

function m72Input(overrides: Partial<ViralCopyInput> = {}): ViralCopyInput {
  return baseInput({
    materials: [MATERIALS[0], m72Material()],
    voLines: [M72_LINE],
    voiceOverAssignment: M72_ASSIGNMENT,
    ...overrides,
  });
}

// 19. 适配判断：实际原声接不上本稿主题时写纯配音，不判红、不修补。
{
  const PURE_DRAFT = {
    ...GOOD_DRAFT,
    voiceOverDecision: 'skip',
    voiceOverReason: '这句问的是空间显大，本稿要讲皮料，接不上。',
    segments: [
      { label: '钩子', text: '客厅不大也想买真皮沙发，先看皮面。', refs: [] },
      { label: '痛点', text: '这是什么皮？', refs: [] },
      { label: '卖点', text: '这张沙发用的是半青皮，纹理看得清。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => PURE_DRAFT }));
  const result = await writeViralCopy(m72Input(), makeDeps(model, { retryDelaysMs: [] }));

  assert.deepEqual(calls.map(call => call.kind), ['point_filter', 'template_analysis', 'draft'],
    '模型判断接不上就写纯配音，不触发修补');
  assert.equal(result.voiceOverAdopted, false, '没有采用这段原声');
  assert(!result.bodyText.includes(M72_LINE), '正文不写这句原声');
  assert(!result.lines.some(line => line.isVoiceOver), '没有口播行');
  const warning = result.warnings.find(item => item.code === 'vo_not_used');
  assert(warning && warning.level === 'yellow', '写稿结果标黄说明没采用');
  assert.match(warning!.message, /接不上本稿主题|没有采用/, '写清放弃原因');

  const prompt = JSON.parse(calls.find(call => call.kind === 'draft')!.userPrompt) as {
    voiceOverAssignment?: { line: string; actualText: string; fitRule: string };
    voiceOverLines: Array<{ logicalCode: string; line: string; actualText: string }>;
    outputFormat: { voiceOverDecision?: string };
    rules: string[];
  };
  assert.deepEqual(prompt.voiceOverLines.map(item => [item.logicalCode, item.line, item.actualText]),
    [['M72', M72_LINE, M72_ACTUAL]], '原声清单同时带计划台词和演员实际说的话');
  assert.equal(prompt.voiceOverAssignment?.actualText, M72_ACTUAL, '适配判断看实际台词');
  assert.equal(prompt.voiceOverAssignment?.line, M72_LINE, '采用后逐字保留的仍是计划台词');
  assert.match(prompt.voiceOverAssignment!.fitRule, /skip/, '提示词要求接不上就写 skip');
  assert(prompt.outputFormat.voiceOverDecision, '首稿输出格式带采用/不采用的决定');
  assert(prompt.rules.some(rule => rule.includes('候选')), '口播只是候选，不是硬性名额');
}

// 20. M72 配脚本 4：提问后接落地矮脚和空间感，判为连贯、直接采用。
{
  const ADOPT_DRAFT = {
    ...GOOD_DRAFT,
    voiceOverDecision: 'adopt',
    segments: [
      { label: '钩子', text: M72_LINE, refs: [] },
      { label: '痛点', text: '落地矮脚把视线压低，空间一下就显大了。', refs: [] },
      { label: '卖点', text: '这张沙发用的是半青皮，纹理看得清。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => ADOPT_DRAFT }));
  const result = await writeViralCopy(m72Input(), makeDeps(model, { retryDelaysMs: [] }));

  assert.deepEqual(calls.map(call => call.kind), ['point_filter', 'template_analysis', 'draft'],
    '能自然承接就不修补');
  assert.equal(result.voiceOverAdopted, true);
  assert(result.bodyText.includes(M72_LINE));
  assert(!result.warnings.some(item => item.code === 'copy_continuity_repaired'));
  assert.deepEqual(result.lines.filter(line => line.isVoiceOver).map(line => line.text), [M72_LINE]);
}

// 21. M72 配脚本 8：「显大→这是什么皮」被新验稿判断裂，带行号局部修补后接上。
{
  const BREAK_DRAFT = {
    ...GOOD_DRAFT,
    voiceOverDecision: 'adopt',
    segments: [
      { label: '钩子', text: M72_LINE, refs: [] },
      { label: '痛点', text: '这是什么皮？', refs: [] },
      { label: '卖点', text: '这张沙发用的是半青皮，纹理看得清。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
  const FIXED = {
    ...GOOD_DRAFT,
    voiceOverDecision: 'adopt',
    segments: [
      { label: '钩子', text: M72_LINE, refs: [] },
      { label: '痛点', text: '落地矮脚让视线更低，空间一下就显大了。', refs: [] },
      { label: '卖点', text: '皮面用的是半青皮，纹理看得清。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => BREAK_DRAFT, repair: () => FIXED }));
  const result = await writeViralCopy(m72Input(), makeDeps(model, { retryDelaysMs: [] }));

  const repairCalls = calls.filter(call => call.kind === 'repair');
  assert.equal(repairCalls.length, 1, '断裂走一次局部修补');
  const issues = (repairCalls[0]!.payload as { issues: Array<{ code: string; lineNumbers?: number[] }> }).issues;
  assert.equal(issues[0]!.code, 'copy_break');
  assert.deepEqual(issues[0]!.lineNumbers, [1, 2], '修补提示词带行号');
  assert(result.bodyText.includes(M72_LINE), '修补后仍逐字保留采用的这句原声');
  assert(result.warnings.some(item => item.code === 'copy_continuity_repaired'), '修补结果在写稿结果标黄');
  assert(!result.bodyText.includes('这是什么皮？'), '话题断裂被改写掉');
}

// 22. 修补一次仍不连贯：撤下这段口播改成连贯配音，名额释放；调用次数有上界。
{
  assert.equal(COPY_REPAIR_ATTEMPTS, 1);
  assert.equal(COPY_VOICE_WITHDRAW_ATTEMPTS, 1);
  const BREAK_DRAFT = {
    ...GOOD_DRAFT,
    voiceOverDecision: 'adopt',
    segments: [
      { label: '钩子', text: M72_LINE, refs: [] },
      { label: '痛点', text: '这是什么皮？', refs: [] },
      { label: '卖点', text: '这张沙发用的是半青皮，纹理看得清。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
  const PURE_FIXED = {
    ...GOOD_DRAFT,
    voiceOverDecision: 'skip',
    segments: [
      { label: '钩子', text: '同样的户型，落地矮脚让视线更低，空间更显大。', refs: [] },
      { label: '痛点', text: '这是什么皮？', refs: [] },
      { label: '卖点', text: '皮面用的是半青皮，纹理看得清。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
  let repairs = 0;
  const { model, calls } = makeModel(happyHandlers({
    draft: () => BREAK_DRAFT,
    repair: (payload) => {
      repairs += 1;
      const withdraw = !Object.prototype.hasOwnProperty.call(payload, 'voiceOverAssignment')
        || payload.voiceOverAssignment === null;
      return withdraw ? PURE_FIXED : BREAK_DRAFT;
    },
  }));
  const result = await writeViralCopy(m72Input(), makeDeps(model, { retryDelaysMs: [] }));

  assert.equal(repairs, 2, '一次局部修补 + 一次撤口播，不再整篇重写');
  assert.equal(result.callCount, 3, '首稿一次、修补两次，仍在调用上限内');
  assert.equal(result.voiceOverAdopted, false, '撤下口播后按纯配音出稿');
  assert(!result.bodyText.includes(M72_LINE), '正文不再保留接不上的原声');
  assert(!result.lines.some(line => line.isVoiceOver));
  const warning = result.warnings.find(item => item.code === 'vo_withdrawn');
  assert(warning && warning.level === 'yellow', '撤口播在写稿结果标黄');
  assert.match(warning!.message, /名额没有占用|接不上/, '说明名额已释放、原因可读');
  const withdrawPrompt = JSON.parse(calls.find(call => call.kind === 'repair' && call.userPrompt.includes('withdrawVoiceOverReason'))!
    .userPrompt) as { voiceOverAssignment: null; rules: string[] };
  assert.equal(withdrawPrompt.voiceOverAssignment, null, '撤口播这次不再要求逐字保留');
  assert(withdrawPrompt.rules.some(rule => rule.includes('撤下这段口播')));
}

// 23. 撤口播也修不好：判失败时修补次数仍是 2 次，不无限调用。
{
  const BREAK_DRAFT = {
    ...GOOD_DRAFT,
    voiceOverDecision: 'adopt',
    segments: [
      { label: '钩子', text: M72_LINE, refs: [] },
      { label: '痛点', text: '这是什么皮？', refs: [] },
      { label: '卖点', text: '这张沙发用的是半青皮，纹理看得清。', refs: [2] },
      { label: '逼单', text: '点下方链接看看。', refs: [] },
    ],
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => BREAK_DRAFT, repair: () => BREAK_DRAFT }));
  await expectCopyError(writeViralCopy(m72Input(), makeDeps(model, { retryDelaysMs: [] })),
    'vo_unauthorized', '撤口播后仍保留原台词判失败');
  assert.equal(calls.filter(call => call.kind === 'repair').length, 2, '最多一次修补 + 一次撤口播');
}

// ---------------------------------------------------------------------------
// 抖音专用模板夹具：三段结构，口播镜头按素材文件夹归到开头/结尾。
// ---------------------------------------------------------------------------

const DJ_BEATS = ['动作开场', '翻底展示', '逼单'];
const DJ_OPENING_LINE = '开头先说一句，你家客厅到底多大。';
const DJ_ENDING_LINE = '喜欢就点下方链接，别等涨价。';

function djVoiceMaterial(code: string, line: string,
  folders: NonNullable<ViralMaterialItem['folders']>): ViralMaterialItem {
  return {
    assetId: `asset-${code}`, contentFingerprint: `fp-${code}`, logicalCode: code, category: 'VO',
    group: '口播-真人', platforms: [], fileName: `${code}.mp4`, description: '',
    sellingPoints: [], actions: [], usableInUs: 0, usableOutUs: 3_000_000,
    voiceOver: true, voLine: line, speechText: line.replace(/[，。！？、]/g, ''), folders, missing: [],
  };
}

const DJ_MATERIALS: ViralMaterialItem[] = [
  MATERIALS[0],
  djVoiceMaterial('VOA', DJ_OPENING_LINE, ['speech_opening']),
  djVoiceMaterial('VOB', DJ_ENDING_LINE, ['promo_ending']),
];

function djPoint(relatedLine: string): ViralCopySellingPoint {
  return {
    id: 'dj1', title: '实木框架', factText: '框架质保 20 年', detail: '翻过来能看实木框架',
    limits: [], hasFootage: true, relatedVoiceLines: [relatedLine],
  };
}

function djInput(overrides: Partial<ViralCopyInput> = {}): ViralCopyInput {
  return baseInput({
    platform: '抖音',
    template: { ...TEMPLATE, scriptCode: 'DJ381', structureSummary: '',
      refText: '标题：看看框架 正文：仔细观察沙发背后的框架，再把产品翻转，大家靠近看看结构。' },
    materials: DJ_MATERIALS,
    voLines: [DJ_OPENING_LINE, DJ_ENDING_LINE],
    sellingPoints: [djPoint(DJ_OPENING_LINE)],
    focusPointId: 'dj1',
    ...overrides,
  });
}

function djHandlers(draft: unknown): Partial<Record<PromptKind, Handler>> {
  return happyHandlers({
    template_analysis: () => ({ 钩子套路: '转动沙发制造悬念', 结构走向: DJ_BEATS }),
    draft: () => draft,
  });
}

/** 抖音三段稿：label 按拆解出的结构填，卖点 refs 填在第 2 段。 */
function DJ_DRAFT_SEGMENTS(texts: readonly string[]) {
  return texts.map((text, index) => ({ label: DJ_BEATS[index]!, text, refs: index === 1 ? [1] : [] }));
}

// 19. 抖音：开头类口播直接放第 1 段合格（旧逻辑一律禁止首段口播）。
{
  const openingDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([DJ_OPENING_LINE, '翻过来能看实木框架，框架质保二十年，挑沙发这地方可以多看一眼。', '对比框架，点下方看看。']) };
  const { model, calls } = makeModel(djHandlers(openingDraft));
  const result = await writeViralCopy(djInput({
    sellingPoints: [djPoint('框架质保二十年。')],
  }), makeDeps(model, { retryDelaysMs: [] }));
  const prompt = calls.find(call => call.kind === 'draft')!.payload;
  assert.deepEqual((prompt.voiceOverLines as Array<{ logicalCode: string; placement: string }>)
    .map(item => [item.logicalCode, item.placement]), [['VOA', 'opening'], ['VOB', 'ending']]);
  assert.deepEqual((prompt.voiceOverReference as Array<{ logicalCode: string }>).map(item => item.logicalCode),
    ['VOA', 'VOB']);
  assert.doesNotMatch((prompt.hardRules as string[]).join('\n'), /必填口播/);
  assert.match((prompt.rules as string[]).join('\n'), /整篇配音/);
  assert.equal(calls.filter(call => call.kind === 'draft').length, 1, '首段就是开头口播，不再重取');
  assert.equal(result.segments[0].text, DJ_OPENING_LINE);
  assert(result.bodyText.includes(DJ_OPENING_LINE));
  const voLine = result.lines.find(line => line.isVoiceOver);
  assert(voLine && voLine.text === DJ_OPENING_LINE && voLine.paragraph === 'hook', '第 1 段口播镜头被识别成开场行');
}

// 20. 抖音：结尾类口播放在最后一段末句合格（旧逻辑一律禁止末句口播）。
{
  const endingDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    '把沙发翻过来，先看框架。',
    '翻过来能看实木框架，框架质保二十年，挑沙发这地方可以多看一眼。',
    `对比框架，点下方看看。${DJ_ENDING_LINE}`,
  ]) };
  const { model, calls } = makeModel(djHandlers(endingDraft));
  const result = await writeViralCopy(djInput({
    sellingPoints: [djPoint('框架质保二十年。')],
  }), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 1, '末段结尾口播不再被一刀切判不合格');
  assert(result.segments.at(-1)!.text.endsWith(DJ_ENDING_LINE));
}

// 21. 抖音：拿到开头类预分配时，提示词按位置改写，不再要求开头用配音写新钩子。
{
  const openingDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([DJ_OPENING_LINE, '翻过来能看实木框架，框架质保二十年，挑沙发这地方可以多看一眼。', '对比框架，点下方看看。']) };
  const { model, calls } = makeModel(djHandlers(openingDraft));
  const result = await writeViralCopy(djInput({
    sellingPoints: [djPoint(DJ_OPENING_LINE)],
    voiceOverAssignment: {
      code: 'VOA', line: DJ_OPENING_LINE, placement: 'opening', folders: ['speech_opening'],
    },
  }), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 1);
  const prompt = JSON.parse(calls.find(call => call.kind === 'draft')!.userPrompt) as {
    segmentRule: string;
    rules: string[];
    voiceOverLines: Array<{ placementLabel: string; folders: string[] }>;
  };
  assert(prompt.segmentRule.includes('直接以'), '首段说明改成按位置指导，不再要求开头用配音写钩子');
  assert(!prompt.rules.join('\n').includes('开头用配音写新的钩子'), '删掉和开头口播冲突的指令');
  assert(prompt.rules.some(rule => rule.includes('适合开头')), '规则里带位置提示');
  assert.deepEqual(prompt.voiceOverLines.map(item => [item.placementLabel, item.folders]),
    [['适合开头', ['speech_opening']]]);
  assert(result.bodyText.includes(DJ_OPENING_LINE));
}

// 22. 抖音：没有分配到某句口播时，把它写进正文仍被拦下重取。
{
  const wrongDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    '把沙发翻过来，先看框架。',
    `翻过来能看实木框架，${DJ_ENDING_LINE}`,
    '对比框架，点下方看看。',
  ]) };
  const { model, calls } = makeModel(djHandlers(wrongDraft));
  await expectCopyError(writeViralCopy(djInput({
    voLines: [DJ_OPENING_LINE],
    sellingPoints: [djPoint(DJ_OPENING_LINE)],
  }), makeDeps(model, { retryDelaysMs: [] })), 'draft_invalid', '冻结清单外的结尾类口播不得写进正文');
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2, '先给一次重取机会');
}

// 23. 抖音显式分配：重复引用走一次局部修补，删除一处时不能把旧句恢复回来。
{
  const duplicateDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    DJ_OPENING_LINE,
    `${DJ_OPENING_LINE}翻过来能看实木框架。`,
    '对比框架，点下方看看。',
  ]) };
  const repaired = { ...duplicateDraft, segments: DJ_DRAFT_SEGMENTS([
    '今天带你看实木框架。', duplicateDraft.segments[1]!.text, '无关段落也被模型改了。',
  ]) };
  const { model, calls } = makeModel({ ...djHandlers(duplicateDraft), repair: () => repaired });
  const result = await writeViralCopy(djInput({
    sellingPoints: [djPoint(DJ_OPENING_LINE)],
    voiceOverAssignment: {
      code: 'VOA', line: DJ_OPENING_LINE, placement: 'opening', folders: ['speech_opening'],
    },
  }), makeDeps(model, { retryDelaysMs: [] }));
  assert.deepEqual(calls.filter(call => call.kind === 'draft' || call.kind === 'repair').map(call => call.kind),
    ['draft', 'repair']);
  assert.deepEqual(result.lines.filter(line => line.isVoiceOver).map(line => line.text), [DJ_OPENING_LINE]);
  assert.equal(result.segments[0]!.text, repaired.segments[0]!.text);
  assert.equal(result.segments[2]!.text, duplicateDraft.segments[2]!.text);
}

// 24. 抖音：结尾类口播放在最后一段但不是末句，属于软偏好范围内，不判废。
{
  const lastSegmentDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    '把沙发翻过来，先看框架。',
    '翻过来能看实木框架，框架质保二十年，挑沙发这地方可以多看一眼。',
    `${DJ_ENDING_LINE}对比框架，点下方看看。`,
  ]) };
  const { model, calls } = makeModel(djHandlers(lastSegmentDraft));
  const result = await writeViralCopy(djInput({
    sellingPoints: [djPoint(DJ_ENDING_LINE)],
  }), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 1,
    '结尾类口播落在末段倒数第二句也不判废');
  assert(result.bodyText.includes(DJ_ENDING_LINE));
  assert(result.segments.at(-1)!.text.startsWith(DJ_ENDING_LINE));
}

// 25. 抖音兼容模式（没有显式预分配）：开头类口播放在第 2 段也合规。
{
  const openingAtMiddle = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    '把沙发翻过来，先看框架。',
    `翻过来能看实木框架，${DJ_OPENING_LINE}`,
    '对比框架，点下方看看。',
  ]) };
  const { model, calls } = makeModel(djHandlers(openingAtMiddle));
  const result = await writeViralCopy(djInput({
    sellingPoints: [djPoint(DJ_OPENING_LINE)],
  }), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 1,
    '兼容模式下开头类口播放在第 2 段不再判废');
  assert(result.bodyText.includes(DJ_OPENING_LINE));
}

// 26. 抖音兼容模式：结尾类口播放在第 2 段也合规。
{
  const endingAtMiddle = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    '把沙发翻过来，先看框架。',
    `翻过来能看实木框架，${DJ_ENDING_LINE}`,
    '对比框架，点下方看看。',
  ]) };
  const { model, calls } = makeModel(djHandlers(endingAtMiddle));
  const result = await writeViralCopy(djInput({
    sellingPoints: [djPoint(DJ_ENDING_LINE)],
  }), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 1,
    '兼容模式下结尾类口播放在第 2 段不再判废');
  assert(result.bodyText.includes(DJ_ENDING_LINE));
}

// 27. 抖音兼容模式：中段类口播仍不得放在第 1 段。
{
  const DJ_MIDDLE_LINE = '中段这句口播讲卖点的过程。';
  const middleMaterials = [...DJ_MATERIALS, djVoiceMaterial('VOM', DJ_MIDDLE_LINE, ['selling_process'])];
  const middleAtFirst = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    DJ_MIDDLE_LINE,
    '翻过来能看实木框架，框架质保二十年。',
    '对比框架，点下方看看。',
  ]) };
  const { model, calls } = makeModel(djHandlers(middleAtFirst));
  await expectCopyError(writeViralCopy(djInput({
    materials: middleMaterials,
    voLines: [DJ_OPENING_LINE, DJ_ENDING_LINE, DJ_MIDDLE_LINE],
    sellingPoints: [djPoint(DJ_MIDDLE_LINE)],
  }), makeDeps(model, { retryDelaysMs: [] })), 'draft_invalid', '兼容模式下中段类口播放在第 1 段仍被拦下');
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2, '先给一次重取机会');
}

// ---------------------------------------------------------------------------
// 28. 同批判重豁免：本平台全部已知口播台词都豁免，不只看对上主卖点的那句。
// 跨平台合法复用同一条全平台口播的两条脚本不能因为这句口播被判雷同。
// ---------------------------------------------------------------------------

const XHS_SHARED_DRAFT = {
  ...GOOD_DRAFT,
  segments: [
    { label: '钩子', text: `${DJ_OPENING_LINE}预算不高也想换沙发，先看这张。`, refs: [] },
    { label: '卖点', text: '猫抓不心疼，日常打理也省事。', refs: [1] },
    { label: '逼单', text: '喜欢就点下方链接看看。', refs: [] },
  ],
};

{
  // 小红书先写一条，正文逐字含同一句全平台口播。
  const xhsModel = makeModel(happyHandlers({ draft: () => XHS_SHARED_DRAFT }));
  const xhs = await writeViralCopy(baseInput({
    platform: '小红书',
    sellingPoints: [djPoint(DJ_OPENING_LINE)],
    materials: DJ_MATERIALS,
    voLines: [DJ_OPENING_LINE, DJ_ENDING_LINE],
  }), makeDeps(xhsModel.model, { retryDelaysMs: [] }));
  assert(xhs.bodyText.includes(DJ_OPENING_LINE), '小红书那条也逐字写着这句全平台口播');

  // 抖音这条是预分配的开头类口播；主卖点并没有对上这句口播。
  const sharedDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    `${DJ_OPENING_LINE}今天把框架翻过来给你看。`,
    '翻过来能看实木框架，框架质保二十年。',
    '对比框架，点下方看看。',
  ]) };
  const { model, calls } = makeModel(djHandlers(sharedDraft));
  const douyin = await writeViralCopy(djInput({
    sellingPoints: [djPoint('框架质保二十年')],
    voiceOverAssignment: {
      code: 'VOA', line: DJ_OPENING_LINE, placement: 'opening', folders: ['speech_opening'],
    },
    batchTexts: [xhs.bodyText],
  }), makeDeps(model, { retryDelaysMs: [] }));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 1,
    '同一句全平台口播不按整句雷同判重');
  assert.equal(calls.filter(call => call.kind === 'repair').length, 0, '不该触发判重局部修补');
  assert(douyin.bodyText.includes(DJ_OPENING_LINE));
}

// 29. 真整句雷同（非口播句逐字相同）仍然判重，豁免只针对口播台词。
{
  const SHARED_NON_VO = '把沙发翻过来先看框架。';
  const duplicateDraft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    `${DJ_OPENING_LINE}${SHARED_NON_VO}`,
    '翻过来能看实木框架，框架质保二十年。',
    '对比框架，点下方看看。',
  ]) };
  const { model, calls } = makeModel({
    ...djHandlers(duplicateDraft),
    repair: () => duplicateDraft,
  });
  await expectCopyError(writeViralCopy(djInput({
    sellingPoints: [djPoint('框架质保二十年')],
    voiceOverAssignment: {
      code: 'VOA', line: DJ_OPENING_LINE, placement: 'opening', folders: ['speech_opening'],
    },
    batchTexts: [`${DJ_OPENING_LINE}${SHARED_NON_VO}`],
  }), makeDeps(model, { retryDelaysMs: [] })), 'duplicate_copy', '真整句雷同仍要判重');
  assert.equal(calls.filter(call => call.kind === 'repair').length, 1, '命中判重仍走一次局部修补');
}

// 普通模板的显式分配同样守名额：冻结清单和当前素材各自独有的台词都不能偷用。
for (const platform of ['淘宝信息流', '小红书', '详情页'] as const) {
  const materialOnly = '靠背放平也可以看书。';
  const badDraft = { ...GOOD_DRAFT, segments: [
    GOOD_DRAFT.segments[0]!,
    { ...GOOD_DRAFT.segments[1]!, text: `给你算算，${VO_LINE_2}` },
    { ...GOOD_DRAFT.segments[2]!, text: materialOnly },
    GOOD_DRAFT.segments[3]!,
  ] };
  const { model, calls } = makeModel(happyHandlers({ draft: () => badDraft, repair: () => GOOD_DRAFT }));
  const result = await writeViralCopy(baseInput({ platform,
    materials: [...MATERIALS, djVoiceMaterial('VO3', materialOnly, [])],
    voiceOverAssignment: { code: 'VO1', line: VO_LINE_1, placement: 'any', folders: [] },
  }), makeDeps(model));
  const repairs = calls.filter(call => call.kind === 'repair');
  assert.equal(repairs.length, 1);
  const issues = repairs[0]!.payload.issues as Array<{ code: string; hits: string[]; segmentNumbers: number[] }>;
  assert.deepEqual(issues.map(issue => issue.code), ['vo_unauthorized']);
  assert.deepEqual(new Set(issues[0]!.hits), new Set([VO_LINE_2, materialOnly]));
  assert.deepEqual(issues[0]!.segmentNumbers, [2, 3]);
  assert.deepEqual(result.segments.map(segment => segment.text), GOOD_DRAFT.segments.map(segment => segment.text));
  assert.deepEqual(result.lines.filter(line => line.isVoiceOver).map(line => [line.text, line.voIndex]), [[VO_LINE_1, 0]]);
}

// 同段多次引用或把另一条已知口播嵌入配音，修补后仍违规就拒收。
for (const text of [
  `她说，${VO_LINE_1}我也跟着说，${VO_LINE_1}`,
  `她说，${VO_LINE_1}另一句是，${VO_LINE_2}`,
  `听顾客说，${VO_LINE_1}`,
]) {
  const invalid = { ...GOOD_DRAFT, segments: [{ ...GOOD_DRAFT.segments[0]!, text }, ...GOOD_DRAFT.segments.slice(1)] };
  const { model, calls } = makeModel(happyHandlers({ draft: () => invalid, repair: () => invalid }));
  await expectCopyError(writeViralCopy(baseInput({
    voLines: [...VO_LINES, `听顾客说，${VO_LINE_1}`],
    voiceOverAssignment: { code: 'VO1', line: VO_LINE_1, placement: 'opening', folders: [] },
  }), makeDeps(model)), 'vo_unauthorized', '局部修补后仍只允许引用分配的口播一次');
  assert.equal(calls.filter(call => call.kind === 'repair').length, 1);
}

// 台词自然融进同段时先按原文抽出口播，再切前后配音；一句引用可含多个句子。
for (const line of [VO_LINE_1, '看看靠背。坐下试试。', '先试试靠背']) {
  const draft = { ...GOOD_DRAFT, segments: [
    { ...GOOD_DRAFT.segments[0]!, text: `她说，${line}手放这里。` }, ...GOOD_DRAFT.segments.slice(1),
  ] };
  const { model, calls } = makeModel(happyHandlers({ draft: () => draft }));
  const result = await writeViralCopy(baseInput({
    materials: [djVoiceMaterial('VO2', line, [])], voLines: ['看看靠背。', line],
    voiceOverAssignment: { code: 'VO2', line, placement: 'any', folders: [] },
  }), makeDeps(model));
  assert.deepEqual(result.lines.filter(item => item.isVoiceOver).map(item => [item.text, item.voIndex]), [[line, 1]]);
  assert.deepEqual(result.lines.filter(item => item.paragraph === 'hook').map(item => [item.text, item.isVoiceOver]),
    [['她说，', false], [line, true], ['手放这里。', false]]);
  assert.equal(calls.filter(call => call.kind === 'repair').length, 0);
}

// 兼容写稿与预分配按同一套口播归一化匹配主卖点，括号里的实词仍参与比对。
{
  const draft = { ...GOOD_DRAFT, segments: DJ_DRAFT_SEGMENTS([
    '跟我来看看。', '翻过来能看实木框架。', '点下方看看。',
  ]) };
  const { model, calls } = makeModel(djHandlers(draft));
  await writeViralCopy(djInput({
    materials: [djVoiceMaterial('VOM', DJ_OPENING_LINE, ['selling_process'])],
    sellingPoints: [djPoint(`【提醒】${DJ_OPENING_LINE}`)],
  }), makeDeps(model));
  assert.deepEqual(calls.find(call => call.kind === 'draft')!.payload.voiceOverLines, []);
}

console.log('viral-copywriter: 单稿、局部修补、软提示、调用上限与缓存通过');
