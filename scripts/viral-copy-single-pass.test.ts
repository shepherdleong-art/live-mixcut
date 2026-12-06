import assert from 'node:assert/strict';
import {
  writeViralCopy,
  ViralCopyError,
  type ViralCopyDeps,
  type ViralCopyInput,
  type ViralCopyStyleAnalysis,
} from '../lib/live-mixcut/viral/copywriter.ts';
import type { ViralMaterialItem } from '../lib/live-mixcut/viral/planner-types.ts';

const VO_LINE = '养猫三年，我终于敢买真皮沙发了。';
const TEMPLATE = {
  id: 'tpl-single',
  scriptCode: 'J1',
  category: '沙发',
  subCategory: '真皮沙发',
  name: '单稿测试模板',
  title: '客厅用的真皮沙发',
  refText: '开头先问：你家客厅是不是也不大？中间聊挑沙发的顾虑。结尾给理由：喜欢就早点下手。',
  structureText: '钩子>痛点>卖点>逼单',
  contentFingerprint: 'tpl-single-pass',
};
const POINTS = [
  { id: 'p1', title: '半青皮', factText: '采用半青皮', detail: '耐刮', limits: [], hasFootage: true },
  { id: 'p2', title: '高靠背', factText: '靠背高 97 厘米', detail: '靠背高', limits: [], hasFootage: true },
];
const MATERIALS: ViralMaterialItem[] = [
  {
    assetId: 'a1', contentFingerprint: 'fp-a1', logicalCode: 'G1', category: 'G', group: '演示',
    platforms: ['淘宝信息流'], fileName: 'G1.mp4', description: '猫爪划过皮面', sellingPoints: ['半青皮'], actions: ['划皮面'],
    usableInUs: 0, usableOutUs: 2_000_000, voiceOver: false, voLine: null, speechText: null, missing: [],
  },
  {
    assetId: 'a2', contentFingerprint: 'fp-a2', logicalCode: 'VO1', category: 'VO', group: '口播',
    platforms: [], fileName: 'VO1.mp4', description: '', sellingPoints: [], actions: [],
    usableInUs: 0, usableOutUs: 3_000_000, voiceOver: true, voLine: VO_LINE, speechText: VO_LINE, missing: [],
  },
];

type Call = { kind: string; payload: Record<string, unknown> };
interface DraftCopy {
  title: string;
  coverTitleParts: { primary: string; secondary: string };
  note: string;
  segments: Array<{ label: string; text: string; refs: number[] }>;
}

function draft(mutate: (copy: DraftCopy) => void = () => undefined): DraftCopy {
  const copy: DraftCopy = {
    title: '养猫家庭也能选真皮',
    coverTitleParts: { primary: '真皮也耐养猫', secondary: '关键看材质' },
    note: '保留模板的先问后答，只替换本家卖点。',
    segments: [
      { label: '钩子', text: VO_LINE, refs: [] },
      { label: '痛点', text: '怕猫抓、怕难清理，很多人一直不敢选真皮。', refs: [1] },
      { label: '卖点', text: '这张沙发用半青皮，猫爪划一下也不心疼。', refs: [2] },
      { label: '逼单', text: '想看细节就点下方链接。', refs: [] },
    ],
  };
  mutate(copy);
  return copy;
}

function modelWith(handlers: Record<string, (payload: Record<string, unknown>, attempt: number) => unknown>) {
  const calls: Call[] = [];
  const attempts = new Map<string, number>();
  const model = {
    id: 'fake-single', name: '假单稿模型', model: 'fake-single/1',
    async complete(input: { systemPrompt: string; userPrompt: string }) {
      const payload = JSON.parse(input.userPrompt) as Record<string, unknown>;
      const kind = String(payload.kind ?? '').replace(/^viral_/, '');
      const attempt = (attempts.get(kind) ?? 0) + 1;
      attempts.set(kind, attempt);
      calls.push({ kind, payload });
      const handler = handlers[kind];
      if (!handler) throw new Error(`未准备 ${kind}`);
      const reply = handler(payload, attempt);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { model, calls };
}

const cachedStyle: ViralCopyStyleAnalysis = {
  feel: '像朋友', openingWords: ['你家'], sentenceLength: '短句', hookPattern: '先问',
  endingPattern: '给行动', bannedWords: [],
};

function input(overrides: Partial<ViralCopyInput> = {}): ViralCopyInput {
  return {
    template: TEMPLATE,
    platform: '淘宝信息流',
    durationSec: 15,
    sellingPoints: POINTS,
    materials: MATERIALS,
    voLines: [VO_LINE],
    ...overrides,
  };
}

function deps(model: ViralCopyDeps['model'], overrides: Partial<ViralCopyDeps> = {}): ViralCopyDeps {
  return {
    model,
    signal: new AbortController().signal,
    retryDelaysMs: [],
    styleCache: {
      read: () => cachedStyle,
      write: () => undefined,
    },
    pointFilterCache: {
      read: () => ({ pointIds: POINTS.map(point => point.id), degraded: false }),
      write: () => undefined,
    },
    ...overrides,
  };
}

// 合格首稿只调用一次，修改说明已在首稿里，不再单独润色或补说明。
{
  const { model, calls } = modelWith({ draft: () => draft() });
  const result = await writeViralCopy(input(), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft']);
  assert.equal(result.callCount, 1);
  assert.equal(result.noteMissing, false);
  assert.deepEqual(result.warnings, []);
}

// 429/timeout 等网络抖动在同一条请求内自动退避重试，并单独记为额外网络请求。
{
  const { model, calls } = modelWith({
    draft: (_payload, attempt) => attempt === 1 ? new Error('HTTP 429 Too Many Requests') : draft(),
  });
  const requestKinds: string[] = [];
  const result = await writeViralCopy(input(), deps(model, {
    retryDelaysMs: [0, 0],
    onRequest: kind => requestKinds.push(kind),
  }));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'draft']);
  assert.deepEqual(requestKinds, ['draft', 'network_retry']);
  assert.equal(result.callCount, 2);
  assert.deepEqual(result.warnings, []);
}

// 首稿空回复重取一次仍无效，只判这一条失败，调用次数如实保留。
{
  const { model, calls } = modelWith({ draft: () => ({}) });
  const requestKinds: string[] = [];
  await assert.rejects(writeViralCopy(input(), deps(model, {
    onRequest: kind => requestKinds.push(kind),
  })), (error: unknown) =>
    error instanceof ViralCopyError && error.code === 'draft_invalid' && error.callCount === 2);
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'draft']);
  assert.deepEqual(requestKinds, ['draft', 'draft_refetch']);
}

// 适配器把空响应抛成异常时也算空稿，重新取一次而不是直接判死。
{
  const { model } = modelWith({
    draft: (_payload, attempt) => attempt === 1 ? new Error('模型返回了空响应') : draft(),
  });
  const requestKinds: string[] = [];
  const result = await writeViralCopy(input(), deps(model, {
    onRequest: kind => requestKinds.push(kind),
  }));
  assert.deepEqual(requestKinds, ['draft', 'draft_refetch']);
  assert.equal(result.callCount, 2);
}

// 照抄、同批雷同、漏口播合并成一次局部修补；修补后不再重写。
{
  const refEcho = '客厅不大也能放下一张真皮沙发而且打理起来也省心';
  const batch = '这段话和本批第一条文案非常像，开头的表达几乎一模一样。';
  const { model, calls } = modelWith({
    draft: () => draft(copy => {
      copy.segments[0].text = '你家的沙发真的选对了吗？';
      copy.segments[1].text = refEcho;
    }),
    repair: () => draft(),
  });
  const result = await writeViralCopy(input({
    template: { ...TEMPLATE, refText: `正文：${refEcho}。` },
    batchTexts: [batch],
  }), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'repair']);
  assert.equal(result.callCount, 2);
  assert.equal(result.bodyText.includes(VO_LINE), true);
  assert.match(JSON.stringify(calls[1].payload.issues), /照抄|雷同|口播/);
}

// 字数偏离、结尾偏弱、缺修改说明只标黄/灰，正常出稿。
{
  const { model, calls } = modelWith({
    draft: () => draft(copy => {
      copy.note = '';
      copy.segments = [
        { label: '钩子', text: VO_LINE, refs: [] },
        { label: '痛点', text: '这一句写得很短。', refs: [1] },
        { label: '总结', text: '今天就聊到这里。', refs: [] },
      ];
    }),
  });
  const result = await writeViralCopy(input(), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft']);
  assert.equal(result.noteMissing, true);
  assert(result.warnings.some(warning => warning.code === 'length_out_of_range' && warning.level === 'yellow'));
  assert(result.warnings.some(warning => warning.code === 'weak_cta' && warning.level === 'yellow'));
  assert(result.warnings.some(warning => warning.code === 'note_missing' && warning.level === 'gray'));
}

// 同批同模板同候选并发准备只发一次卖点筛选请求。
{
  const { model, calls } = modelWith({
    point_filter: async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return { keep: [1, 2] };
    },
    draft: () => draft(),
  });
  const noCache = {
    model,
    signal: new AbortController().signal,
    retryDelaysMs: [],
    styleCache: { read: () => cachedStyle, write: () => undefined },
    pointFilterCache: { read: () => null, write: () => undefined },
  } satisfies ViralCopyDeps;
  const [left, right] = await Promise.all([
    writeViralCopy(input(), noCache),
    writeViralCopy(input(), noCache),
  ]);
  assert.equal(calls.filter(call => call.kind === 'point_filter').length, 1);
  assert.deepEqual(left.whitelistPointIds, right.whitelistPointIds);
}

// 勾选卖点变化必须换缓存键，重新筛选。
{
  const keys: string[] = [];
  const { model } = modelWith({ point_filter: () => ({ keep: [1, 2] }), draft: () => draft() });
  const cache = {
    read: (cacheInput: { key: string }) => { keys.push(cacheInput.key); return null; },
    write: () => undefined,
  };
  await writeViralCopy(input(), deps(model, { pointFilterCache: cache }));
  const { model: model2 } = modelWith({ point_filter: () => ({ keep: [1, 2] }), draft: () => draft() });
  await writeViralCopy(input({
    sellingPoints: [POINTS[0], { ...POINTS[1], detail: '新版加厚靠背' }],
  }), deps(model2, { pointFilterCache: cache }));
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
}

console.log('viral-copy-single-pass: 单稿、重试、合并修补、软提示与并发去重通过');
