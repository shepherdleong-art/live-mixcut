import assert from 'node:assert/strict';
import {
  COPY_MAX_CALLS, COPY_CHARS_PER_SECOND, targetCharsForDuration, charBoundsForTarget, cnLength,
  splitCopiesIntoLines, findResidualRuns, copiesTooSimilar, endingMissing, ctaLineSatisfied, linesEndingMissing,
  writeViralCopy, ViralCopyError, mapParagraphLabel, VIRAL_COPY_PROMPT_VERSION,
  type ViralCopyInput, type ViralCopyDeps, type ViralCopyStyleAnalysis, type ViralCopyTemplateInput,
} from '../lib/live-mixcut/viral/copywriter.ts';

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
  note: '',
  segments: [
    { label: '钩子', text: VO_LINE_1, refs: [] },
    { label: '痛点', text: '怕猫抓、怕难打理，很多人卡在这一步。', refs: [1] },
    { label: '卖点', text: '这张沙发用半青皮，猫爪划一下也不心疼。', refs: [2] },
    { label: '逼单', text: '点下方链接看看。', refs: [] },
  ],
};

const GOOD_HUMANIZED = {
  text: [
    '【钩子】' + VO_LINE_1,
    '【痛点】担心猫抓、又担心难打理，很多人卡在这一步。',
    '【卖点】这张沙发用半青皮，猫爪划一下也不心疼。',
    '【逼单】点下方链接看看。',
  ].join('\n'),
};
const GOOD_SMOOTHED = {
  text: [
    '【钩子】' + VO_LINE_1,
    '【痛点】担心猫抓，也担心难打理，很多人卡在这一步。',
    '【卖点】这张沙发用的是半青皮，猫爪划一下也不心疼。',
    '【逼单】点下方链接看看。',
  ].join('\n'),
  coverSecondary: '关键看皮面',
};

/** 把分段拼成去 AI 味/朗读检查的「【段名】正文」返回，测试里用来保持段落不变。 */
function structuredReply(segments: Array<{ label: string; text: string }>) {
  return { text: segments.map(segment => `【${segment.label}】${segment.text}`).join('\n') };
}

type PromptKind = 'filter' | 'style' | 'draft' | 'length' | 'humanize' | 'smooth'
  | 'ending' | 'residual' | 'dedupe' | 'note' | 'vo';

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
    filter: () => ({ keep: [1, 2] }),
    style: () => ({ 说话感觉: '像朋友聊天', 开头词: ['你家', '是不是'], 句长: '短句', 钩子套路: '先问一句', 结尾方式: '给个理由', 禁用词: ['绝了'] }),
    draft: () => GOOD_DRAFT,
    humanize: () => GOOD_HUMANIZED,
    smooth: () => GOOD_SMOOTHED,
    note: () => ({ note: '把模板里的顾虑换成了半青皮和真皮打理，保留了先问后答的节奏。' }),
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
// 6. 正常链路：卖点筛选 → 文风 → 首稿 → 去 AI 味 → 朗读 → 修改说明。
// ---------------------------------------------------------------------------

{
  const { model, calls } = makeModel(happyHandlers());
  const cacheWrites: Array<{ templateFingerprint: string; modelIdentity: unknown; analysis: unknown }> = [];
  const result = await writeViralCopy(baseInput(), makeDeps(model, {
    styleCache: {
      read: () => null,
      write: (input) => { cacheWrites.push(input); },
    },
  }));

  assert.equal(result.title, '真皮沙发也能放心养猫');
  assert.deepEqual(result.coverTitleParts, { primary: '养猫也能买真皮', secondary: '关键看皮面' });
  assert.equal(result.note, '把模板里的顾虑换成了半青皮和真皮打理，保留了先问后答的节奏。');
  assert.equal(result.noteMissing, false);
  assert.deepEqual(calls.map(call => call.kind), ['filter', 'style', 'draft', 'humanize', 'smooth', 'note']);
  assert.equal(result.callCount, 6);
  assert.equal(result.targetChars, 60);
  assert.equal(result.charCount, cnLength(result.bodyText), '字数只算正文，标题不配音不参与；正文与实际成句一致');
  assert.deepEqual(result.whitelistPointIds, ['sp1', 'sp2']);
  assert.deepEqual(result.warnings, []);

  const bodyLines = result.bodyText.split('\n');
  assert.equal(bodyLines.length, result.lines.length);
  assert.deepEqual(result.lines.map(line => line.index), [1, 2, 3, 4, 5].slice(0, result.lines.length));
  assert(result.bodyText.includes(VO_LINE_1), '正文逐字保留口播台词');
  const voLine = result.lines.find(line => line.isVoiceOver);
  assert(voLine && voLine.text === VO_LINE_1 && voLine.voIndex === 0, '口播行带台词序号');
  assert.equal(result.lines.at(-1)!.paragraph, 'cta', '最后一行是号召下单');
  assert.ok(ctaLineSatisfied(result.lines.at(-1)!));
  assert.equal(result.filterDegraded, false);
  assert.equal(result.style.degraded, false);
  assert.equal(result.style.cached, false);
  assert.equal(cacheWrites.length, 1, '文风分析成功写一次缓存');
  assert.equal(cacheWrites[0].templateFingerprint, 'tpl-fingerprint-1');
  assert.deepEqual(cacheWrites[0].modelIdentity,
    { providerId: 'fake-text', model: 'fake-text/1', promptVersion: VIRAL_COPY_PROMPT_VERSION },
    '缓存键带提示词版本');

  // 首稿提示词：素材清单按分组汇总、本平台口播台词、说法规矩、卖点白名单、目标字数和参考文案。
  const draftCall = calls.find(call => call.kind === 'draft')!;
  const draftPrompt = draftCall.userPrompt;
  assert.match(draftPrompt, /悬念-抗造/);
  assert.match(draftPrompt, /猫爪划过皮面/);
  assert.match(draftPrompt, /G1/);
  assert.match(draftPrompt, new RegExp(VO_LINE_1));
  assert.ok(!draftPrompt.includes(VO_LINE_2), '本平台素材里没有的口播台词不要求逐字写');
  assert.match(draftPrompt, /逐字/);
  const voicePrompt = JSON.parse(draftCall.userPrompt) as {
    voiceOverLines: Array<{ logicalCode: string; voLine: string; platforms: string[] }>;
    voiceOverReference: Array<{ logicalCode: string; speechText: string }>;
    rules: string[];
  };
  assert.deepEqual(voicePrompt.voiceOverLines.map(item => [item.logicalCode, item.voLine, item.platforms]),
    [['VO1', VO_LINE_1, []]], '口播清单带编号、台词原文和平台标注，只认文件名里的 voLine');
  assert(voicePrompt.voiceOverReference.some(item => item.speechText.includes('养猫三年')), '原声识别结果作参考上下文');
  assert.equal(voicePrompt.voiceOverLines.some(item => item.voLine.includes('养猫三年我终于')), false,
    'speechText 不混进必须逐字写的清单');
  assert(voicePrompt.rules.some(rule => rule.includes('核对来源') && rule.includes('语气和节奏')),
    '提示词写明实际原声只用于核对来源、语气和节奏');
  assert.match(draftPrompt, /只写动作/);
  assert.match(draftPrompt, /数字/);
  assert.match(draftPrompt, /有镜头/, '有 06 结果时主卖点只挑有镜头的卖点');
  assert.match(draftPrompt, /半青皮/);
  assert.match(draftPrompt, /60/);
  assert.match(draftPrompt, /淘宝信息流/);
  assert.match(draftPrompt, /你家客厅是不是也不大/, '参考文案全文进提示词');
  assert.match(draftCall.systemPrompt, /广告法|极限词/);

  // 卖点筛选提示词：按编号列出候选卖点。
  const filterCall = calls.find(call => call.kind === 'filter')!;
  assert.match(filterCall.userPrompt, /半青皮/);
  assert.match(filterCall.userPrompt, /高靠背/);

  // 文风提示词带上参考文案。
  const styleCall = calls.find(call => call.kind === 'style')!;
  assert.match(styleCall.userPrompt, /跑了很多家店/);
}

// ---------------------------------------------------------------------------
// 7. 文风缓存命中：同一模板第二次写不再分析文风。
// ---------------------------------------------------------------------------

{
  const cachedAnalysis = { feel: '像专家讲解', openingWords: ['先说结论'], sentenceLength: '中长句', hookPattern: '先说结论', endingPattern: '给行动', bannedWords: ['家人们'] };
  const { model, calls } = makeModel({
    ...happyHandlers(),
    style: () => { throw new Error('缓存命中后不应再分析文风'); },
  });
  const result = await writeViralCopy(baseInput(), makeDeps(model, {
    styleCache: { read: () => cachedAnalysis, write: () => { throw new Error('缓存命中后不应再写缓存'); } },
  }));
  assert(!calls.some(call => call.kind === 'style'), '命中缓存不调用文风分析');
  assert.equal(result.callCount, 5);
  assert.equal(result.style.cached, true);
  assert.deepEqual(result.style.analysis, cachedAnalysis);
  assert.match(calls.find(call => call.kind === 'draft')!.userPrompt, /像专家讲解/, '缓存里的文风要求进首稿提示词');
}

// ---------------------------------------------------------------------------
// 7.5 同模板变体：兄弟文案和轮换主卖点写进首稿提示词。
// ---------------------------------------------------------------------------

{
  const { model, calls } = makeModel(happyHandlers());
  await writeViralCopy(baseInput({
    siblingVariants: [{ title: '旧标题', excerpt: '旧正文：这张沙发用半青皮。' }],
  }), makeDeps(model));
  const draftPrompt = calls.find(call => call.kind === 'draft')!.userPrompt;
  assert.match(draftPrompt, /旧标题/, '同模板已写好的变体进首稿提示词');
  assert.match(draftPrompt, /旧正文/, '变体正文进提示词');
  assert.match(draftPrompt, /第 2 条卖点/, '按变体数轮换主卖点');
}

// ---------------------------------------------------------------------------
// DJ 模板首稿避开原片开头，同批分配的卖点不被模板筛选挤掉，润色保留开头。
{
  const opening = '把沙发转个方向，底下这一眼才是重点。';
  const segments = [
    { label: '动作开场', text: opening, refs: [] },
    { label: '翻底展示', text: '翻过来能看实木框架，框架质保二十年，挑沙发这地方可以多看一眼。', refs: [1] },
    { label: '逼单', text: '对比框架，点下方看看。', refs: [] },
  ];
  const { model, calls } = makeModel(happyHandlers({
    style: () => ({ 钩子套路: '转动沙发制造悬念', 结构走向: segments.map(segment => segment.label) }),
    draft: (_payload, attempt) => ({ ...GOOD_DRAFT, segments: attempt === 1
      ? [{ ...segments[0], text: VO_LINE_1 }, ...segments.slice(1)] : segments }),
    humanize: () => structuredReply([{ ...segments[0], text: VO_LINE_1 }, ...segments.slice(1)]),
    smooth: () => structuredReply([segments[0], { ...segments[1], text: VO_LINE_1 }, segments[2]]),
  }));
  const input = baseInput({
    platform: '抖音',
    template: { ...TEMPLATE, scriptCode: 'DJ381', structureSummary: '', refText: '标题：看看框架 正文：仔细观察沙发背后的框架，再把产品翻转，大家靠近看看结构。' },
    focusPointId: 'sp3',
  });
  const result = await writeViralCopy(input, makeDeps(model));
  assert.deepEqual(result.whitelistPointIds, ['sp3']);
  assert.equal(result.segments[0].text, opening);
  assert.deepEqual(result.segments.map(segment => segment.label), segments.map(segment => segment.label));
  assert(!calls.some(call => call.kind === 'filter'));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2);
  const draft = JSON.parse(calls.find(call => call.kind === 'draft')!.userPrompt);
  assert.match(draft.template.openingExcerpt, /^仔细观察/);
  assert.equal(draft.focusPointNumber, 1);
  assert.deepEqual(draft.sellingPoints.map((point: { title: string }) => point.title), ['框架质保']);
  assert.deepEqual(draft.voiceOverLines, [], '无关联证据的台词不交给 DJ 写作模型');
  assert(!result.lines.some(line => line.isVoiceOver), '润色插入无关原声时保留原文');
  assert.equal(result.segments[1].text, segments[1].text);

  for (const incorrect of [
    [segments[1], segments[0], segments[2]],
    [segments[0], { ...segments[1], text: VO_LINE_1 }, segments[2]],
  ]) {
    const invalid = makeModel(happyHandlers({
      style: () => ({ 钩子套路: '转动沙发制造悬念', 结构走向: segments.map(segment => segment.label) }),
      draft: () => ({ ...GOOD_DRAFT, segments: incorrect }),
    }));
    await expectCopyError(writeViralCopy(input, makeDeps(invalid.model)), 'draft_invalid', 'DJ 拒绝段落错位或无关原声');
  }

  const sharedCache = new Map<string, ViralCopyStyleAnalysis>();
  const styleCache: NonNullable<ViralCopyDeps['styleCache']> = {
    read: ({ templateFingerprint, modelIdentity }) => sharedCache.get(JSON.stringify([templateFingerprint, modelIdentity])) ?? null,
    write: ({ templateFingerprint, modelIdentity, analysis }) => {
      sharedCache.set(JSON.stringify([templateFingerprint, modelIdentity]), analysis);
    },
  };
  const ordinary = makeModel(happyHandlers());
  await writeViralCopy(baseInput(), makeDeps(ordinary.model, { styleCache }));
  const dj = makeModel(happyHandlers({
    style: () => ({ 钩子套路: '转动沙发制造悬念', 结构走向: segments.map(segment => segment.label) }),
    draft: () => ({ ...GOOD_DRAFT, segments }),
  }));
  const djResult = await writeViralCopy(input, makeDeps(dj.model, { styleCache }));
  assert.equal(djResult.style.cached, false, '同一内容指纹的普通文风缓存不能替代 DJ 的结构拆解');
  assert.equal(dj.calls.filter(call => call.kind === 'style').length, 1);

  const relatedLine = '框架质保二十年，这个可以看质保卡。';
  const withOriginal = [segments[0], { ...segments[1], text: relatedLine }, segments[2]];
  const verified = makeModel(happyHandlers({
    style: () => ({ 钩子套路: '转动沙发制造悬念', 结构走向: segments.map(segment => segment.label) }),
    draft: () => ({ ...GOOD_DRAFT, segments: withOriginal }),
    humanize: () => structuredReply(withOriginal),
    smooth: () => structuredReply(withOriginal),
  }));
  const quoted = await writeViralCopy({
    ...input, durationSec: 12,
    sellingPoints: [{ ...POINTS[2], relatedVoiceLines: ['框架质保二十年这个可以看质保卡'] }],
    materials: [...MATERIALS, { ...MATERIALS[1], assetId: 'asset-vo3', logicalCode: 'VO3',
      voLine: relatedLine, speechText: relatedLine }],
    voLines: [VO_LINE_1, relatedLine],
  }, makeDeps(verified.model));
  assert.deepEqual(quoted.lines.filter(line => line.isVoiceOver).map(line => [line.text, line.voIndex]),
    [[relatedLine, 1]], '正文保留有对照证据的原声和原始台词序号');

  const noFootage = makeModel(happyHandlers());
  await expectCopyError(writeViralCopy({
    ...input, sellingPoints: POINTS.map(point => ({ ...point, materialCodes: ['G1'] })),
  }, makeDeps(noFootage.model)), 'draft_invalid', '有对照结果的卖点均无抖音镜头时停止写稿');
  assert.equal(noFootage.calls.length, 0);
}

// 8. 口播台词保护：去 AI 味和朗读检查改动了台词时，恢复原句。
// ---------------------------------------------------------------------------

{
  const changedVo = '养猫三年我终于敢买真皮沙发。';
  const { model, calls } = makeModel(happyHandlers({
    humanize: () => ({
      text: [
        '【钩子】' + changedVo,
        '【痛点】担心猫抓、又担心难打理，很多人卡在这一步。',
        '【卖点】这张沙发用半青皮，猫爪划一下也不心疼。',
        '【逼单】点下方链接看看。',
      ].join('\n'),
    }),
    smooth: () => ({
      text: [
        '【钩子】养猫三年，我终于敢买真皮沙发。',
        '【痛点】担心猫爪，也担心难打理，很多人卡在这一步。',
        '【卖点】这张沙发用的是半青皮，猫爪划一下也不心疼。',
        '【逼单】点下方链接看看。',
      ].join('\n'),
    }),
  }));
  const result = await writeViralCopy(baseInput(), makeDeps(model));
  assert.equal(calls.filter(call => call.kind === 'humanize').length, 1);
  assert(result.bodyText.includes(VO_LINE_1), '去 AI 味改掉口播台词时恢复原句');
  const voLine = result.lines.find(line => line.isVoiceOver);
  assert.equal(voLine?.text, VO_LINE_1, '口播整句恢复，不是半句拼接');
  assert.equal(result.lines[0].text, VO_LINE_1, '口播所在的钩子段整段用回润色前的文本');
}

// ---------------------------------------------------------------------------
// 9. 字数修正：首稿超区间就修一次；修不回来保留原稿并记 warning。
// ---------------------------------------------------------------------------

{
  const longDraft = {
    ...GOOD_DRAFT,
    segments: [
      ...GOOD_DRAFT.segments.slice(0, 3),
      { label: '卖点', text: '沙发的扶手宽十七厘米，坐深五十六厘米，靠背还能调三个档位，怎么坐都舒服。', refs: [2] },
      GOOD_DRAFT.segments[3],
    ],
  };
  const fixed = {
    ...GOOD_DRAFT,
    segments: GOOD_DRAFT.segments.map((segment, index) => index === 2
      ? { ...segment, text: '这张沙发用半青皮，猫爪划一下也不心疼。' } : segment),
  };
  const { model, calls } = makeModel(happyHandlers({ draft: () => longDraft, length: () => fixed }));
  const result = await writeViralCopy(baseInput(), makeDeps(model));
  assert(calls.some(call => call.kind === 'length'), '首稿超字数要修');
  assert.match(calls.find(call => call.kind === 'length')!.userPrompt, /60/);
  assert.equal(result.lines.some(line => line.text.includes('扶手宽十七厘米')), false, '用修正后的稿子');

  const { model: model2 } = makeModel(happyHandlers({
    draft: () => longDraft,
    length: () => { throw new Error('模型超时'); },
  }));
  const fallback = await writeViralCopy(baseInput(), makeDeps(model2));
  assert.equal(fallback.warnings.some(item => item.code === 'length_fix_skipped'), true, '修不了保留原稿并记降级');
  assert(fallback.bodyText.includes('扶手宽十七厘米'));
}

// ---------------------------------------------------------------------------
// 9.5 字数口径只算正文：标题再长也不触发字数修正。
// ---------------------------------------------------------------------------

{
  const longTitleDraft = {
    ...GOOD_DRAFT,
    title: '养猫家庭也能放心买真皮沙发',
    segments: GOOD_DRAFT.segments.map((segment, index) => index === 1
      ? { ...segment, text: '担心猫抓、又怕难打理，很多人一直卡在这一步。' }
      : segment),
  };
  const bodyChars = longTitleDraft.segments.reduce((sum, segment) => sum + cnLength(segment.text), 0);
  assert.ok(bodyChars >= 51 && bodyChars <= 69, '正文本身落在目标区间内');
  assert.ok(cnLength(longTitleDraft.title) + bodyChars > 69, '标题算进去会超区间（旧口径会触发修正）');
  const { model, calls } = makeModel(happyHandlers({ draft: () => longTitleDraft }));
  const result = await writeViralCopy(baseInput(), makeDeps(model));
  assert.equal(calls.some(call => call.kind === 'length'), false, '标题不计入字数，不应触发字数修正');
  assert.equal(result.charCount, cnLength(result.bodyText), 'charCount 只报正文字数');
  assert.ok(result.charCount <= 69, '正文仍在目标区间内');
  const draftPayload = JSON.parse(calls.find(call => call.kind === 'draft')!.userPrompt) as {
    charRequirement: { rule: string };
  };
  assert.match(draftPayload.charRequirement.rule, /标题不算/);
}

// ---------------------------------------------------------------------------
// 10. 结尾硬门禁：改一次仍缺 → 这条失败。
// ---------------------------------------------------------------------------

{
  const noCta = {
    ...GOOD_DRAFT,
    segments: GOOD_DRAFT.segments.map((segment, index) => index === 3
      ? { label: '总结', text: '今天就聊到这里。' } : segment),
  };
  const { model, calls } = makeModel(happyHandlers({
    draft: () => noCta, ending: () => noCta,
    humanize: () => structuredReply(noCta.segments), smooth: () => structuredReply(noCta.segments),
  }));
  await expectCopyError(writeViralCopy(baseInput(), makeDeps(model)), 'ending_missing', '结尾硬门禁');
  assert.equal(calls.filter(call => call.kind === 'ending').length, 1, '只定向修一次');

  const repaired = {
    ...GOOD_DRAFT,
    segments: [...noCta.segments.slice(0, 3), { label: '逼单', text: '喜欢就点下方链接看看。' }],
  };
  const { model: model2 } = makeModel(happyHandlers({
    draft: () => noCta, ending: () => repaired,
    humanize: () => structuredReply(noCta.segments), smooth: () => structuredReply(noCta.segments),
  }));
  const ok = await writeViralCopy(baseInput(), makeDeps(model2));
  assert.equal(ok.lines.at(-1)!.paragraph, 'cta');
}

// ---------------------------------------------------------------------------
// 11. 参考文案残留：修一次仍连续 12 字相同 → 这条失败。
// ---------------------------------------------------------------------------

{
  const refEcho = '客厅里这张真皮沙发的打理问题其实一点都不复杂。';
  const echoing = {
    ...GOOD_DRAFT,
    segments: [
      GOOD_DRAFT.segments[0],
      { label: '痛点', text: '客厅里这张真皮沙发的打理问题其实一点都不复杂。', refs: [1] },
      ...GOOD_DRAFT.segments.slice(2),
    ],
  };
  const template = { ...TEMPLATE, refText: `开头先说：${refEcho}\n结尾给理由：喜欢就早点下手。` };
  const { model } = makeModel(happyHandlers({
    draft: () => echoing, residual: () => echoing,
    humanize: () => structuredReply(echoing.segments), smooth: () => structuredReply(echoing.segments),
  }));
  await expectCopyError(writeViralCopy(baseInput({ template }), makeDeps(model)), 'residual_reference', '残留硬门禁');

  const cleaned = {
    ...echoing,
    segments: [echoing.segments[0], { label: '痛点', text: '真皮沙发的打理没有想象中麻烦，日常擦一擦就行。', refs: [1] },
      ...echoing.segments.slice(2)],
  };
  const { model: model2, calls } = makeModel(happyHandlers({
    draft: () => echoing, residual: () => cleaned,
    humanize: () => structuredReply(echoing.segments), smooth: () => structuredReply(echoing.segments),
  }));
  const result = await writeViralCopy(baseInput({ template }), makeDeps(model2));
  assert.equal(calls.filter(call => call.kind === 'residual').length, 1, '定向重写一次');
  assert.deepEqual(findResidualRuns(result.bodyText, template.refText), [], '改完不再有残留');
}

// ---------------------------------------------------------------------------
// 12. 整批判重：和批里已有文案太像就定向重写一次，仍像 → 这条失败。
// ---------------------------------------------------------------------------

{
  const batchText = GOOD_DRAFT.segments.map(segment => segment.text).join('\n');
  const rewritten = {
    ...GOOD_DRAFT,
    segments: [
      { label: '钩子', text: VO_LINE_1, refs: [] },
      { label: '痛点', text: '担心猫抓、担心难清理，这些问题我也纠结过。', refs: [1] },
      { label: '卖点', text: '半青皮这个材质，钥匙轻轻划过也不留印子。', refs: [2] },
      { label: '逼单', text: '想看细节就点下方链接。', refs: [] },
    ],
  };
  const { model, calls } = makeModel(happyHandlers({
    dedupe: () => rewritten,
    humanize: () => structuredReply(GOOD_DRAFT.segments), smooth: () => structuredReply(GOOD_DRAFT.segments),
  }));
  const result = await writeViralCopy(baseInput({ batchTexts: [batchText] }), makeDeps(model));
  assert.equal(calls.filter(call => call.kind === 'dedupe').length, 1, '和本批已有文案太像要重写');
  assert.notEqual(result.bodyText, batchText);
  assert.equal(result.lines.at(-1)!.paragraph, 'cta');

  const { model: model2 } = makeModel(happyHandlers({ dedupe: () => GOOD_DRAFT }));
  await expectCopyError(writeViralCopy(baseInput({ batchTexts: [batchText] }), makeDeps(model2)),
    'duplicate_copy', '整批判重失败');

  // 只有口播台词相同不算重复。
  const { model: model3, calls: calls3 } = makeModel(happyHandlers({}));
  const noDup = await writeViralCopy(baseInput({
    batchTexts: [`${VO_LINE_1}\n今天聊点别的沙发知识。`],
  }), makeDeps(model3));
  assert.equal(calls3.some(call => call.kind === 'dedupe'), false, '只共用口播台词不算重复');
  assert.ok(noDup.bodyText.includes(VO_LINE_1));
}

// ---------------------------------------------------------------------------
// 13. 调用上限：每条最多 12 次；重试用尽或预算耗尽都判这条失败。
// ---------------------------------------------------------------------------

{
  const { model, calls } = makeModel(happyHandlers({ draft: () => ({ segments: [] }) }));
  const error = await expectCopyError(writeViralCopy(baseInput(), makeDeps(model)), 'draft_invalid', '首稿两次都非法');
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2, '首稿最多两次');
  assert.equal(error.callCount, 4);
  assert.equal(COPY_MAX_CALLS, 12);
}

{
  const { model, calls } = makeModel(happyHandlers({ draft: () => ({ segments: [] }) }));
  await expectCopyError(writeViralCopy(baseInput(), makeDeps(model, { maxCalls: 3 })), 'budget_exhausted', '预算耗尽');
  assert.equal(calls.length, 3, '超过上限不再调用模型');
}

// ---------------------------------------------------------------------------
// 14. 首稿必须逐字写进一句口播台词：没有就不算合法首稿。
// ---------------------------------------------------------------------------

{
  const noVo = {
    ...GOOD_DRAFT,
    segments: GOOD_DRAFT.segments.map(segment => segment.label === '钩子'
      ? { label: '钩子', text: '你家的沙发真的选对了吗？', refs: [] } : segment),
  };
  const { model, calls } = makeModel(happyHandlers({ draft: (_payload, attempt) => attempt === 1 ? noVo : GOOD_DRAFT }));
  const result = await writeViralCopy(baseInput(), makeDeps(model));
  assert.equal(calls.filter(call => call.kind === 'draft').length, 2, '没写口播台词的首稿要重试');
  assert(result.bodyText.includes(VO_LINE_1));

  const { model: model2 } = makeModel(happyHandlers({ draft: () => noVo }));
  await expectCopyError(writeViralCopy(baseInput(), makeDeps(model2)), 'draft_invalid', '两次都没写口播台词');
}

// ---------------------------------------------------------------------------
// 15. 软失败与降级：卖点筛选失败保留全部卖点，修改说明失败只是缺说明。
// ---------------------------------------------------------------------------

{
  const { model, calls } = makeModel(happyHandlers({
    filter: () => { throw new Error('筛选调用失败'); },
    note: () => { throw new Error('说明调用失败'); },
  }));
  const result = await writeViralCopy(baseInput(), makeDeps(model));
  assert.equal(result.filterDegraded, true, '卖点筛选失败降级为保留全部');
  assert.deepEqual(result.whitelistPointIds, ['sp1', 'sp2', 'sp3']);
  assert.equal(result.noteMissing, true, '修改说明失败只标缺说明');
  assert.equal(result.note, '');
  assert.equal(calls.filter(call => call.kind === 'filter').length, 1, '筛选只尝试一次，不重试');
}

console.log('viral-copywriter: 字数、切行、残留、判重、口播保护、结尾门禁、调用上限、缓存命中通过');
