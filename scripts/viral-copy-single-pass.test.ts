import assert from 'node:assert/strict';
import { AnalysisPermitPool } from '../lib/live-mixcut/formula/analysis-concurrency.ts';
import {
  writeViralCopy,
  ViralCopyError,
  type ViralCopyDeps,
  type ViralCopyInput,
  type ViralCopySellingPoint,
  type ViralCopyStyleAnalysis,
} from '../lib/live-mixcut/viral/copywriter.ts';
import {
  COPY_PLAN_VERSION, buyerQuestionForPoint, evidenceRefsFromPoints, type ViralCopyPlanFields,
} from '../lib/live-mixcut/viral/copy-plan.ts';
import type { ViralMaterialItem } from '../lib/live-mixcut/viral/planner-types.ts';
import {
  createProviderEmptyOutputError,
  createProviderOutputError,
  ProviderDiagnosticError,
} from '../lib/script-providers/error-diagnostics.ts';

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
    draft: (_payload, attempt) => attempt === 1
      ? new ProviderDiagnosticError('rate_limited', '上游限流或并发超限', 429)
      : draft(),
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

// 重试预算已经用完时，最后一次网络可重试错误仍必须先发降速信号。
{
  const cases: Array<{ label: string; error: ProviderDiagnosticError }> = [
    { label: '429', error: new ProviderDiagnosticError('rate_limited', '上游限流或并发超限', 429) },
    { label: 'timeout', error: new ProviderDiagnosticError('timeout', '上游请求超时', 504) },
    { label: '400001', error: new ProviderDiagnosticError('company_gateway_rejected',
      '上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）', 400) },
  ];
  for (const item of cases) {
    const { model, calls } = modelWith({ draft: () => item.error });
    const requestKinds: string[] = [];
    const signals: string[] = [];
    await assert.rejects(writeViralCopy(input(), deps(model, {
      retryDelaysMs: [],
      onRequest: kind => requestKinds.push(kind),
      onConcurrencySignal: signal => signals.push(signal),
    })), (error: unknown) => error instanceof ViralCopyError && error.code === 'model_failed');
    assert.deepEqual(calls.map(call => call.kind), ['draft'], item.label);
    assert.deepEqual(requestKinds, ['draft'], item.label);
    assert.deepEqual(signals, ['throttle'], `${item.label} 最后一次失败也必须先降速`);
  }
}

// 公司网关瞬时 400001 复用同一请求内的降速与抖动退避，不算空稿重取。
{
  const { model, calls } = modelWith({
    draft: (_payload, attempt) => attempt === 1
      ? new ProviderDiagnosticError('company_gateway_rejected',
        '上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）', 400)
      : draft(),
  });
  const requestKinds: string[] = [];
  const signals: string[] = [];
  const result = await writeViralCopy(input(), deps(model, {
    retryDelaysMs: [0],
    jitter: () => 0.5,
    onRequest: kind => requestKinds.push(kind),
    onConcurrencySignal: signal => signals.push(signal),
  }));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'draft']);
  assert.deepEqual(requestKinds, ['draft', 'network_retry']);
  assert.deepEqual(signals, ['throttle', 'success']);
  assert.equal(result.callCount, 2);
}

// 重试排队时停止，即使名额刚刚交接，也不能多发请求或多记一次预算。
{
  const controller = new AbortController();
  const permits = new AnalysisPermitPool(() => 1);
  const retryQueued = Promise.withResolvers<void>();
  const requestKinds: string[] = [];
  const { model, calls } = modelWith({
    draft: () => new ProviderDiagnosticError('rate_limited', '上游限流', 429),
  });
  const pending = writeViralCopy(input(), deps(model, {
    signal: controller.signal,
    retryDelaysMs: [0],
    requestPermits: {
      acquire(signal) {
        const permit = permits.acquire(signal);
        if (calls.length) retryQueued.resolve();
        return permit;
      },
      release: () => permits.release(),
    },
    // 另一个请求在第一次失败时排队，退避期间占用唯一名额。
    onConcurrencySignal: () => { void permits.acquire(controller.signal); },
    onRequest: kind => requestKinds.push(kind),
  }));
  await retryQueued.promise;
  permits.release();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(requestKinds, ['draft']);
  assert.equal(calls.length, 1);
  assert.equal(permits.activeCount, 0);
}

// 仅推理、截断、额度不足都只发一次首稿并展示对应的本地原因。
{
  const cases: Array<{ label: string; error: Error; reason: RegExp }> = [
    {
      label: '仅推理 512 字',
      error: createProviderOutputError({ kind: 'reasoning_only', providerName: '模拟网关', reasoningChars: 512 }),
      reason: /只返回了推理内容.*正文为空/,
    },
    {
      label: '截断优先于无效 JSON',
      error: new ProviderDiagnosticError('output_truncated', '模型输出达到最大 Token 上限被截断（max_tokens=4096）'),
      reason: /模型输出达到最大 Token 上限被截断/,
    },
    {
      label: 'HTTP 429 额度不足',
      error: new ProviderDiagnosticError('quota_exceeded', '上游额度不足', 429),
      reason: /上游额度不足/,
    },
    {
      label: '内容审核拒绝',
      error: createProviderEmptyOutputError({ providerName: '模拟网关', finishReason: 'content_filter' }),
      reason: /上游内容审核拒绝/,
    },
  ];
  for (const item of cases) {
    const { model, calls } = modelWith({ draft: () => item.error });
    const requestKinds: string[] = [];
    await assert.rejects(writeViralCopy(input(), deps(model, {
      retryDelaysMs: [0, 0],
      onRequest: kind => requestKinds.push(kind),
    })), (error: unknown) => {
      assert(error instanceof ViralCopyError);
      assert.equal(error.code, 'model_failed', item.label);
      assert.equal(error.callCount, 1, item.label);
      assert.match(error.message, /AI 写文案调用失败（假单稿模型 · fake-single\/1）/, item.label);
      assert.match(error.message, item.reason, item.label);
      assert.doesNotMatch(error.message, /请检查模型配置/, item.label);
      if (item.label === '截断优先于无效 JSON') assert.doesNotMatch(error.message, /返回了无效 JSON/, item.label);
      return true;
    });
    assert.deepEqual(calls.map(call => call.kind), ['draft'], item.label);
    assert.deepEqual(requestKinds, ['draft'], item.label);
  }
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

// 已可信分类的诊断沿用供应商边界生成的本地 message，不再维护第二份文案表。
{
  const trustedMessage = '不支持的参数：max_tokens，或该参数的值无效';
  const { model } = modelWith({
    draft: () => new ProviderDiagnosticError('unsupported_parameter', trustedMessage, 400),
  });
  await assert.rejects(writeViralCopy(input(), deps(model)), (error: unknown) => {
    assert(error instanceof ViralCopyError);
    assert.match(error.message, new RegExp(trustedMessage));
    return true;
  });
}

// 适配器把空响应抛成异常时也算空稿，重新取一次而不是直接判死。
{
  const { model } = modelWith({
    draft: (_payload, attempt) => attempt === 1
      ? createProviderOutputError({ kind: 'empty_response', providerName: '模拟网关' })
      : draft(),
  });
  const requestKinds: string[] = [];
  const result = await writeViralCopy(input(), deps(model, {
    onRequest: kind => requestKinds.push(kind),
  }));
  assert.deepEqual(requestKinds, ['draft', 'draft_refetch']);
  assert.equal(result.callCount, 2);
}

// 适配器报「返回了无效 JSON」时按空稿重取，不当作网络重试。
{
  const { model, calls } = modelWith({
    draft: (_payload, attempt) => attempt === 1
      ? createProviderOutputError({ kind: 'invalid_json', providerName: '模拟网关' })
      : draft(),
  });
  const requestKinds: string[] = [];
  const result = await writeViralCopy(input(), deps(model, {
    retryDelaysMs: [0, 0],
    onRequest: kind => requestKinds.push(kind),
  }));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'draft']);
  assert.deepEqual(requestKinds, ['draft', 'draft_refetch']);
  assert.equal(result.callCount, 2);
}

// 连续两次无效 JSON 只重取一次，随后以本地业务错误结束。
{
  const { model, calls } = modelWith({
    draft: () => createProviderOutputError({ kind: 'invalid_json', providerName: '模拟网关' }),
  });
  const requestKinds: string[] = [];
  await assert.rejects(writeViralCopy(input(), deps(model, {
    onRequest: kind => requestKinds.push(kind),
  })), (error: unknown) =>
    error instanceof ViralCopyError && error.code === 'draft_invalid' && error.callCount === 2);
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'draft']);
  assert.deepEqual(requestKinds, ['draft', 'draft_refetch']);
}

// 照抄、同批雷同合并成一次局部修补；修补后不再重写。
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
  assert.equal(result.bodyText.includes(refEcho), false, '照抄片段已被局部改写掉');
  assert.match(JSON.stringify(calls[1].payload.issues), /residual_reference|duplicate_copy|copy_break/);
}

// 局部修补只复用网络重试，不进入首稿的空稿重取。
{
  const refEcho = '怕猫抓、怕难清理，很多人一直不敢选真皮。';
  const noVoiceDraft = draft(copy => {
    copy.segments[0].text = '你家的沙发真的选对了吗？';
  });
  const { model, calls } = modelWith({
    draft: () => noVoiceDraft,
    repair: (_payload, attempt) => attempt === 1
      ? new ProviderDiagnosticError('network_error', '连接上游服务失败')
      : draft(copy => { copy.segments[1].text = '真皮打理起来其实没那么麻烦。'; }),
  });
  const requestKinds: string[] = [];
  const result = await writeViralCopy(input({
    template: { ...TEMPLATE, refText: `正文：${refEcho}` },
  }), deps(model, {
    retryDelaysMs: [0],
    onRequest: kind => requestKinds.push(kind),
  }));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'repair', 'repair']);
  assert.deepEqual(requestKinds, ['draft', 'repair', 'network_retry']);
  assert.equal(result.callCount, 3);
}

// 修补失败即使适配器报空响应也不触发 draft_refetch，统一转安全类别文案。
{
  const refEcho = '怕猫抓、怕难清理，很多人一直不敢选真皮。';
  const noVoiceDraft = draft(copy => {
    copy.segments[0].text = '你家的沙发真的选对了吗？';
  });
  const { model } = modelWith({
    draft: () => noVoiceDraft,
    repair: () => createProviderOutputError({ kind: 'empty_response', providerName: '模拟网关' }),
  });
  const requestKinds: string[] = [];
  await assert.rejects(writeViralCopy(input({
    template: { ...TEMPLATE, refText: `正文：${refEcho}` },
  }), deps(model, {
    onRequest: kind => requestKinds.push(kind),
  })), (error: unknown) => {
    assert(error instanceof ViralCopyError);
    assert.equal(error.code, 'model_failed');
    assert.match(error.message, /AI 写文案调用失败（假单稿模型 · fake-single\/1）/);
    assert.match(error.message, /返回了空响应/);
    return true;
  });
  assert.deepEqual(requestKinds, ['draft', 'repair']);
}

// 未知异常不读原始 message，固定为本地通用原因。
{
  const leaked = '普通中文台词 HTTP 429 HTTP 503 512 字 提示词=内部指令 '
    + 'https://signed.invalid/a?X-Amz-Signature=secret api_key=sk-test';
  const { model, calls } = modelWith({ draft: () => new Error(leaked) });
  await assert.rejects(writeViralCopy(input(), deps(model)), (error: unknown) => {
    assert(error instanceof ViralCopyError);
    assert.equal(error.code, 'model_failed');
    assert.match(error.message, /AI 写文案调用失败（假单稿模型 · fake-single\/1）：上游未提供可安全识别的原因/);
    assert.doesNotMatch(error.message, /普通中文台词|X-Amz-Signature|sk-test/);
    return true;
  });
  assert.deepEqual(calls.map(call => call.kind), ['draft'], '未知文案里的 429/503/512 字不得触发网络重试');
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

// ---------------------------------------------------------------------------
// 05 计划写稿：新结构化字段、原文核对、一次局部修补与调用上限（假注入模型）
// ---------------------------------------------------------------------------

const PLAN_POINTS: ViralCopySellingPoint[] = [
  { id: 'p1', title: '半青皮', factText: '采用半青皮，皮面厚 1.2 毫米', evidenceQuote: '采用半青皮，皮面厚 1.2 毫米',
    detail: '半青皮', limits: [{ kind: 'spec', text: '皮面厚 1.2 毫米' }], hasFootage: true },
  { id: 'p2', title: '高靠背', factText: '靠背高 97 厘米', evidenceQuote: '靠背高 97 厘米',
    detail: '高靠背', limits: [{ kind: 'model', text: '仅适用云朵款' }], hasFootage: true },
];
const PLAN_EVIDENCE = evidenceRefsFromPoints(PLAN_POINTS);
const PLAN_QUESTION = buyerQuestionForPoint(PLAN_POINTS[1]!, PLAN_EVIDENCE[1]);
const PLAN_BASE: ViralCopyPlanFields = {
  planVersion: COPY_PLAN_VERSION,
  primaryPointId: 'p2',
  buyerQuestion: PLAN_QUESTION,
  evidenceRefs: PLAN_EVIDENCE,
  candidateActions: [],
  ending: { kind: 'action_cta', questionId: PLAN_QUESTION.id, textNeed: '最后一段末句收束问题并给行动引导', source: 'derived' },
  coverage: { complete: true, reasons: [] },
};

function planInput(overrides: Partial<ViralCopyInput> = {}): ViralCopyInput {
  return input({ sellingPoints: PLAN_POINTS, ...PLAN_BASE, ...overrides });
}

function newFormatDraft(modify: (copy: Record<string, any>) => void = () => undefined): Record<string, any> {
  const copy: Record<string, any> = {
    title: '高靠背沙发怎么选',
    coverTitleParts: { primary: '高靠背怎么样', secondary: '看原文' },
    note: '围绕本题买家问题写；数字和材质只引原文。',
    buyerQuestion: { id: PLAN_BASE.buyerQuestion.id, text: PLAN_BASE.buyerQuestion.text },
    ending: { type: 'cta', text: '想看细节就点下方链接。' },
    segments: [
      { label: '钩子', text: VO_LINE, refs: [], evidenceRefs: [], actionRefs: [] },
      { label: '痛点', text: '云朵款靠背高 97 厘米，坐下去靠着很舒服，肩膀也能放松。', refs: [2], evidenceRefs: [2], actionRefs: [] },
      { label: '卖点', text: '这张沙发用半青皮，皮面厚 1.2 毫米，纹理清楚。', refs: [1], evidenceRefs: [1], actionRefs: [] },
      { label: '逼单', text: '想看细节就点下方链接。', refs: [], evidenceRefs: [], actionRefs: [] },
    ],
  };
  modify(copy);
  return copy;
}

// 合格新格式稿：首稿一次通过，输出可回读的买家问题/证据/结尾；口播真实原声照常豁免写稿事实核对。
{
  const { model, calls } = modelWith({ draft: () => newFormatDraft() });
  const result = await writeViralCopy(planInput(), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft']);
  assert.equal(result.callCount, 1);
  assert.equal(result.planVersion, COPY_PLAN_VERSION);
  assert.equal(result.buyerQuestion?.id, PLAN_QUESTION.id);
  assert.equal(result.buyerQuestion?.text, PLAN_QUESTION.text);
  assert.equal(result.evidenceRefs?.length, 2);
  assert.deepEqual(result.planChecks, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.ending?.text, '想看细节就点下方链接。');
  assert.equal(result.ending?.questionId, PLAN_QUESTION.id);
  assert.deepEqual(result.actionRefs, []);
  const payload = calls[0]!.payload as Record<string, any>;
  assert.equal(payload.planVersion, COPY_PLAN_VERSION);
  assert.equal(payload.buyerQuestion.id, PLAN_QUESTION.id);
  assert.equal(payload.evidenceRefs[0].evidenceQuote, '采用半青皮，皮面厚 1.2 毫米');
  assert.equal(payload.evidenceRefs[0].limits[0].kind, 'spec');
  assert.equal(payload.evidenceRefs[1].applicableModels[0], '仅适用云朵款');
  assert.match((payload.hardRules as string[]).join('\n'), /必须回答 buyerQuestion/);
  assert.match((payload.hardRules as string[]).join('\n'), /不是现场实测/);
  assert.match((payload.hardRules as string[]).join('\n'), /actionCandidates/);
}

// 把详情页参数说成现场实测：进同一次局部修补，只采用命中段的修补结果，其余段逐字不变。
{
  const bad = () => newFormatDraft(copy => {
    copy.segments[1].text = '现场实测靠背高 97 厘米，坐下去靠着很舒服，肩膀也能放松。';
  });
  const { model, calls } = modelWith({
    draft: () => bad(),
    repair: (_payload, attempt) => attempt === 1 ? newFormatDraft(copy => {
      // 即使修补稿乱改其他段，合并时也只允许改动命中的第 2 段。
      copy.segments[0].text = '修补稿擅自改了开头。';
      copy.segments[2].text = '修补稿擅自改了第三段。';
      copy.segments[3].text = '修补稿擅自改了结尾，今天先这样。';
    }) : bad(),
  });
  const original = bad();
  const result = await writeViralCopy(planInput(), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'repair']);
  assert.equal(result.callCount, 2);
  assert((calls[1]!.payload.issues as Array<Record<string, any>>).some(issue => issue.code === 'measurement_claim'));
  assert.deepEqual((calls[1]!.payload.issues as Array<Record<string, any>>)[0]!.segmentNumbers, [2]);
  assert.equal(result.segments[1]!.text, newFormatDraft().segments[1]!.text, '命中段改成原文支持的写法');
  assert.equal(result.segments[0]!.text, original.segments[0]!.text, '没命中的开头逐字不变');
  assert.equal(result.segments[2]!.text, original.segments[2]!.text, '没命中的卖点段逐字不变');
  assert.equal(result.segments[3]!.text, original.segments[3]!.text, '没命中的结尾段逐字不变');
  assert.equal(result.warnings.some(warning => warning.code === 'measurement_claim'), false);
  assert(result.callCount <= 2);
}

// 修补一次后仍把原文写成现场实测 → 按失败结束，不进入多轮全文重写。
{
  const bad = () => newFormatDraft(copy => {
    copy.segments[1].text = '现场实测靠背高 97 厘米，坐下去靠着很舒服，肩膀也能放松。';
  });
  const { model, calls } = modelWith({ draft: () => bad(), repair: () => bad() });
  await assert.rejects(writeViralCopy(planInput(), deps(model)), (error: unknown) => {
    assert(error instanceof ViralCopyError);
    assert.equal(error.code, 'measurement_claim');
    assert.equal(error.callCount, 2, '首稿一次＋修补一次，不扩成多轮');
    return true;
  });
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'repair']);
}

// 没有回答买家问题：送入唯一一次局部修补，只改命中段；修补后回答原文事实即通过。
{
  const bad = () => newFormatDraft(copy => {
    copy.segments[1].text = '客厅里摆上沙发，家里看着更整齐。';
  });
  const { model, calls } = modelWith({
    draft: () => bad(),
    repair: () => newFormatDraft(copy => {
      copy.segments[0].text = '修补稿乱改开头。';
      copy.segments[2].text = '修补稿乱改卖点。';
    }),
  });
  const result = await writeViralCopy(planInput(), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'repair']);
  assert((calls[1]!.payload.issues as Array<Record<string, any>>).some(issue => issue.code === 'question_unanswered'));
  assert.equal(result.segments[1]!.text, newFormatDraft().segments[1]!.text);
  assert.equal(result.segments[0]!.text, VO_LINE);
  assert.equal(result.segments[2]!.text, bad().segments[2]!.text);
  assert.equal(result.callCount, 2);
}

// 缺结尾只给一次修补机会；修补稿仍缺结尾只转黄标/灰标，不当硬失败。
{
  const bad = () => newFormatDraft(copy => {
    copy.segments[3].text = '今天就介绍到这里。';
  });
  const { model, calls } = modelWith({ draft: () => bad(), repair: () => bad() });
  const result = await writeViralCopy(planInput(), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'repair']);
  assert((calls[1]!.payload.issues as Array<Record<string, any>>).some(issue => issue.code === 'ending_missing'));
  assert.equal(result.callCount, 2);
  assert(result.callCount <= 2);
  assert(result.warnings.some(warning => warning.code === 'ending_missing' && warning.level === 'yellow'));
  assert(result.planChecks?.some(warning => warning.code === 'ending_missing'));
  assert.equal(result.segments[3]!.text, '今天就介绍到这里。');
  // 修补稿补上结尾则不再黄标。
  const fixed = modelWith({ draft: () => bad(), repair: () => newFormatDraft() });
  const ok = await writeViralCopy(planInput(), deps(fixed.model));
  assert.deepEqual(fixed.calls.map(call => call.kind), ['draft', 'repair']);
  assert.equal(ok.warnings.some(warning => warning.code === 'ending_missing'), false);
  assert.equal(ok.segments[3]!.text, '想看细节就点下方链接。');
}

// H. 新计划请求的模型漏约定字段：属模型不合规，重取一次仍缺 → 判失败，不能当旧稿降成全黄标放行。
{
  for (const field of ['buyerQuestion', 'ending'] as const) {
    const { model, calls } = modelWith({ draft: () => newFormatDraft(copy => { delete copy[field]; }) });
    await assert.rejects(writeViralCopy(planInput(), deps(model)), (error: unknown) => {
      assert(error instanceof ViralCopyError);
      assert.equal(error.code, 'draft_invalid', `新计划漏 ${field} 不得放行`);
      return true;
    });
    assert.equal(calls.filter(call => call.kind === 'draft').length, 2, `漏 ${field} 先重取一次再失败`);
  }
  for (const field of ['evidenceRefs', 'actionRefs'] as const) {
    for (const segmentIndex of [0, 1, 3]) {
      const { model, calls } = modelWith({ draft: () => newFormatDraft(copy => { delete copy.segments[segmentIndex][field]; }) });
      await assert.rejects(writeViralCopy(planInput(), deps(model)), (error: unknown) => {
        assert(error instanceof ViralCopyError);
        assert.equal(error.code, 'draft_invalid', `新计划第 ${segmentIndex + 1} 段漏 ${field} 不得放行`);
        return true;
      });
      assert.equal(calls.filter(call => call.kind === 'draft').length, 2);
    }
  }
  // 修补稿漏字段同样不能被当成合规稿：命中硬问题且修补稿不合规 → 仍判失败。
  const bad = () => newFormatDraft(copy => {
    copy.segments[1].text = '现场实测靠背高 97 厘米，坐下去靠着很舒服，肩膀也能放松。';
  });
  const repairLeak = modelWith({
    draft: () => bad(),
    repair: () => newFormatDraft(copy => { delete copy.buyerQuestion; }),
  });
  await assert.rejects(writeViralCopy(planInput(), deps(repairLeak.model)), (error: unknown) => {
    assert(error instanceof ViralCopyError);
    assert.equal(error.code, 'measurement_claim', '修补稿漏字段不能把硬问题洗成通过');
    return true;
  });
  // 旧调用方没有 planVersion：旧格式回答（无新字段）仍按 legacy 跑通，不要求补字段。
  const legacy = modelWith({ draft: () => draft() });
  const legacyResult = await writeViralCopy(input(), deps(legacy.model));
  assert.deepEqual(legacy.calls.map(call => call.kind), ['draft']);
  assert.equal(legacyResult.planVersion, undefined);
  assert.equal(legacyResult.warnings.some(warning => warning.code === 'question_unanswered'), false);
}

// I. 候选池口播未被真正采用、正文只是它的子串（含实测/无据数字）不豁免；已采用并逐字引用才豁免。
{
  const candidateLine = '我现场实测这款沙发靠背高 97 厘米，坐着特别舒服。';
  const fragment = '现场实测这款沙发靠背高 97 厘米';
  assert(candidateLine.includes(fragment) && fragment.length >= 4);
  const badDraft = () => newFormatDraft(copy => {
    copy.segments[1].text = `${fragment}，坐下去靠着很舒服，肩膀也能放松。`;
    copy.segments[1].refs = [2];
    copy.segments[1].evidenceRefs = [2];
    copy.segments[1].actionRefs = [];
  });
  const { model, calls } = modelWith({
    draft: () => badDraft(),
    repair: (_payload, attempt) => attempt === 1 ? newFormatDraft() : badDraft(),
  });
  const result = await writeViralCopy(planInput({ voLines: [candidateLine] }), deps(model));
  assert.deepEqual(calls.map(call => call.kind), ['draft', 'repair'], '候选口播的子串不豁免实测口吻，进局部修补');
  const issues = calls[1]!.payload.issues as Array<Record<string, any>>;
  assert(issues.some(issue => issue.code === 'measurement_claim' && JSON.stringify(issue.segmentNumbers) === '[2]'),
    '第 2 段只是候选口播的子串，现场实测仍被标为硬问题');
  assert.equal(result.segments[1]!.text, newFormatDraft().segments[1]!.text);
  assert.equal(result.warnings.some(warning => warning.code === 'measurement_claim'), false);

  // 本次真正采用、正文逐字引用完整口播句时，句里的亲测/数字属于固定原声，照常豁免。
  const adoptedLine = '我亲测这款沙发靠背高 97 厘米，坐着特别舒服。';
  const adopted = modelWith({ draft: () => newFormatDraft(copy => {
    copy.segments[0] = { label: '钩子', text: adoptedLine, refs: [], evidenceRefs: [], actionRefs: [] };
  }) });
  const adoptedResult = await writeViralCopy(planInput({ voLines: [adoptedLine] }), deps(adopted.model));
  assert.deepEqual(adopted.calls.map(call => call.kind), ['draft'], '逐字采用的口播原声不触发改写类修补');
  assert.equal(adoptedResult.warnings.some(warning => warning.code === 'measurement_claim'), false);
  assert.equal(adoptedResult.segments[0]!.text, adoptedLine);
}

console.log('viral-copy-single-pass: 单稿、重试、合并修补、软提示与并发去重通过');
