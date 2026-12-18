/**
 * 工单 10：按选题策划写稿时的文案检查（纯函数，不读库、不调模型）。
 *
 * 在 05 计划检查（买家问题/证据原文/数字/适用款/实测口吻/动作方向/结尾）之上，
 * 补查按人群选题写稿特有的问题：
 * - 承诺原文没有保证的效果（「一定不吵醒」「绝不会…」等）→ 阻断，进一次局部修补；
 * - 没有已验证演示却写成「实拍演示/镜头里…」→ 阻断，进一次局部修补；
 * - 只平铺规格参数、没有落到本题生活场景/痛点 → 可修补，修补后仍在转黄标；
 * - 只点出人群称呼、没有写本题具体场景 → 黄标提示。
 *
 * 所有提示带段/句位置；不硬编码任何产品、人群或样例文案。
 */

export interface ViralTopicCopyFact {
  factId: string;
  title: string;
  factText: string;
  evidenceQuote: string;
  detail: string;
  limits: Array<{ kind?: string; text: string }>;
  applicableModels: string[];
  evidenceRefs: Array<{ pageIndex: number; tileRef?: string }>;
  source: 'detail' | 'derived';
}

export interface ViralTopicCopyCandidate {
  materialCode: string;
  factId: string;
  requirementText: string;
  subject: string | null;
  part: string | null;
  direction: string | null;
  observedAction: string | null;
  result: string | null;
  usableInUs: number | null;
  usableOutUs: number | null;
  evidenceFrames: number[];
  evidenceTimesUs: number[];
  supportReasons: string[];
  reasons: string[];
}

/** 传给写稿器的本题选题策划快照（随请求进入真实模型提示词与本地检查）。 */
export interface ViralTopicCopyContext {
  planId: string;
  planRevision: number;
  planSource: 'ai' | 'manual';
  platform: string;
  scene: string;
  painPoint: string;
  buyerQuestion: string;
  angle: string;
  howProductSolves: string;
  benefit: string;
  primaryPointId: string;
  primaryPointTitle: string;
  auxiliaryPoints: Array<{ id: string; title: string; factText: string }>;
  audience: {
    id: string;
    name: string;
    origin: 'ai' | 'custom';
    source: 'ai_auto' | 'operator_assigned' | 'custom';
    isHypothesis: boolean;
    hypothesisNote: string;
  };
  voiceMode: 'mixed' | 'narration';
  voiceModeLabel: string;
  copies: number;
  uncertainties: string[];
  boundary: {
    canClaimDemo: boolean;
    needsShoot: boolean;
    textOnlyNote: string | null;
    note: string;
  };
  evidenceStatus: string;
  staleReasons: string[];
  facts: ViralTopicCopyFact[];
  candidates: ViralTopicCopyCandidate[];
}

export type ViralTopicCopyIssueCode =
  | 'unproven_promise'
  | 'unverified_demo'
  | 'flat_spec'
  | 'audience_label_only'
  | 'topic_brief_missing';

export interface ViralTopicCopyIssue {
  code: ViralTopicCopyIssueCode;
  /** blocking=修补后仍不通过判失败；repairable=进一次修补，仍在转黄标；advisory=直接黄标。 */
  severity: 'blocking' | 'repairable' | 'advisory';
  message: string;
  segmentIndexes: number[];
  hits?: string[];
}

export interface ViralTopicCopyCheckInput {
  segments: ReadonlyArray<{ label?: string; text: string }>;
  topic: ViralTopicCopyContext;
}

const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/;
const GUARANTEE_RE = /(?:一定|保证|肯定|绝对|百分百|100%|百分之百|彻底|永远|永久|绝不|绝不能)(?:不|不会|能|可以|会|让|把|解决)?[\u4e00-\u9fff0-9A-Za-z]{0,6}/g;
const EFFECT_PROMISE_RE = /(?:不会|不|没|零|免)(?:吵醒|惊醒|打扰|刮花|抓坏|变形|掉色|褪色|塌陷|晃动|磕到|撞到|伤到)/g;
const DEMO_RE = /实拍演示|实拍|现场演示|现场实测|镜头里|镜头中|画面里|画面中|视频里|视频中|演示给你看|给你演示|展示给你看/g;
const SPEC_UNIT_RE = /\d+(?:\.\d+)?\s*(?:厘米|毫米|cm|mm|kg|公斤|斤|米|万|亿|次|年|天|个月|小时|分钟|级|%|％|升|毫升|瓦)/gi;

function normalizeCue(value: string): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** 两段文字最长的连续中文相同长度；用于判断有没有落到某个场景/痛点。 */
function longestHanRun(left: string, right: string): number {
  const a = String(left ?? '').normalize('NFKC');
  const b = String(right ?? '').normalize('NFKC');
  if (!a || !b) return 0;
  let best = 0;
  let previous = new Uint16Array(b.length + 1);
  let current = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1] === b[j - 1] && HAN.test(a[i - 1] ?? '')) {
        current[j] = previous[j - 1]! + 1;
        if (current[j]! > best) best = current[j]!;
      } else {
        current[j] = 0;
      }
    }
    const swap = previous;
    previous = current;
    current = swap;
    current.fill(0);
  }
  return best;
}

function segmentsWriting(segments: ReadonlyArray<{ text: string }>, pattern: RegExp): number[] {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  const result: number[] = [];
  for (const [index, segment] of segments.entries()) {
    re.lastIndex = 0;
    if (re.test(segment.text)) result.push(index);
  }
  return result;
}

function allFactsText(topic: ViralTopicCopyContext): string {
  return topic.facts.map(fact => [fact.title, fact.factText, fact.evidenceQuote, fact.detail,
    ...fact.limits.map(limit => limit.text), ...fact.applicableModels].filter(Boolean).join('\n')).join('\n');
}

function positionLabel(indexes: readonly number[], segments: ReadonlyArray<{ label?: string }>): string {
  if (!indexes.length) return '';
  const first = indexes[0]!;
  const label = segments[first]?.label ? `「${segments[first]!.label}」` : '';
  return `第 ${indexes.map(index => index + 1).join('、')} 段${label}：`;
}

/** 本题有没有落到具体生活场景/痛点：与场景/痛点共享 3 字以上连续内容，或与买家问题共享 4 字以上。 */
function narrativeCueScore(text: string, topic: ViralTopicCopyContext): number {
  const scene = longestHanRun(text, topic.scene);
  const pain = longestHanRun(text, topic.painPoint);
  const question = longestHanRun(text, topic.buyerQuestion);
  return Math.max(
    scene >= 3 ? scene : 0,
    pain >= 3 ? pain : 0,
    question >= 4 ? question : 0,
  );
}

/** 规格/参数密度：数量+单位、材质/功效/认证说法命中的段数。 */
function specHeavySegments(segments: ReadonlyArray<{ text: string }>): number[] {
  const result: number[] = [];
  for (const [index, segment] of segments.entries()) {
    const text = String(segment.text ?? '').normalize('NFKC');
    const units = text.match(SPEC_UNIT_RE)?.length ?? 0;
    const specs = /(?:规格|尺寸|参数|毫米|厘米|材质|承重|厚度|高度|宽度|长度|直径|容量|功率|型号|适用)/.test(text) ? 1 : 0;
    if (units >= 1 || specs) result.push(index);
  }
  return result;
}

/**
 * 按选题策划检查一份终稿/改稿。只返回问题，不抛错；由写稿器决定修补/黄标/失败。
 */
export function checkViralTopicCopy(input: ViralTopicCopyCheckInput): ViralTopicCopyIssue[] {
  const { segments, topic } = input;
  const issues: ViralTopicCopyIssue[] = [];
  const body = segments.map(segment => segment.text).join('\n');
  if (!body.trim()) return issues;
  const facts = allFactsText(topic);
  const factsNormalized = normalizeCue(facts);

  // 1) 承诺原文没有保证的效果（一定不吵醒/保证…/绝不会…）。
  const guaranteeHits: string[] = [];
  for (const match of body.matchAll(GUARANTEE_RE)) {
    const hit = match[0];
    if (!hit || hit.length < 2) continue;
    if (factsNormalized.includes(normalizeCue(hit))) continue;
    // 过于泛的「一定要…」不是效果承诺，跳过。
    if (/^一定要/.test(hit)) continue;
    guaranteeHits.push(hit);
  }
  for (const match of body.matchAll(EFFECT_PROMISE_RE)) {
    const hit = match[0];
    if (!hit) continue;
    if (factsNormalized.includes(normalizeCue(hit))) continue;
    if (!guaranteeHits.includes(hit)) guaranteeHits.push(hit);
  }
  if (guaranteeHits.length) {
    const hits = [...new Set(guaranteeHits)];
    const indexes = segmentsWriting(segments, new RegExp(hits.map(escapeRegExp).join('|')));
    issues.push({
      code: 'unproven_promise', severity: 'blocking',
      message: `${positionLabel(indexes, segments)}承诺了原文没有保证的效果「${hits.join('」「')}」：实拍与详情页只能说明动作/事实，不能写成必然结果`,
      segmentIndexes: indexes.length ? indexes : [0], hits,
    });
  }

  // 2) 没有已验证演示，却写成实拍演示/镜头里看到。
  if (!topic.boundary.canClaimDemo || topic.evidenceStatus === 'text_only' || topic.evidenceStatus === 'unavailable') {
    const demoHits = [...new Set([...body.matchAll(DEMO_RE)].map(match => match[0]).filter(Boolean))];
    if (demoHits.length) {
      const indexes = segmentsWriting(segments, new RegExp(demoHits.map(escapeRegExp).join('|')));
      issues.push({
        code: 'unverified_demo', severity: 'blocking',
        message: `${positionLabel(indexes, segments)}本题没有已验证的实拍演示（${topic.boundary.textOnlyNote || topic.evidenceStatus}），不能写成「${demoHits.join('」「')}」；请改为文字依据/静态说明`,
        segmentIndexes: indexes.length ? indexes : [0], hits: demoHits,
      });
    }
  }

  // 3) 平铺规格参数：≥2 处规格/参数信号且没有落到场景/痛点/问题。
  const heavy = specHeavySegments(segments);
  if (heavy.length >= 2 && narrativeCueScore(body, topic) === 0) {
    issues.push({
      code: 'flat_spec', severity: 'repairable',
      message: `${positionLabel(heavy, segments)}通篇只平铺规格/参数，没有落到本题生活场景「${topic.scene || topic.buyerQuestion}」或痛点「${topic.painPoint || topic.buyerQuestion}」；请补一句具体场景再讲参数`,
      segmentIndexes: heavy,
    });
  }

  // 4) 只点出人群称呼，没有写具体场景/痛点。
  const audienceName = String(topic.audience?.name ?? '').trim();
  const audienceCore = audienceName.replace(/(?:家庭|人群|群体|用户|者|族|们)$/u, '');
  if (audienceCore.length >= 2 && body.includes(audienceCore) && narrativeCueScore(body, topic) === 0) {
    const indexes = segmentsWriting(segments, new RegExp(escapeRegExp(audienceCore)));
    issues.push({
      code: 'audience_label_only', severity: 'advisory',
      message: `${positionLabel(indexes, segments)}只点出了人群称呼「${audienceName}」，没有写到本题具体生活场景/痛点；请围绕「${topic.buyerQuestion}」写具体内容，不能只替换称呼`,
      segmentIndexes: indexes.length ? indexes : [0], hits: [audienceName],
    });
  }

  // 5) 场景/痛点/问题/解法/利益全空：无法按选题写稿。
  if (!String(topic.scene).trim() && !String(topic.painPoint).trim() && !String(topic.buyerQuestion).trim()) {
    issues.push({
      code: 'topic_brief_missing', severity: 'advisory',
      message: '本题缺少场景/痛点/买家问题策划；请返回准备脚本补全后再写稿',
      segmentIndexes: [0],
    });
  }

  return issues;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把非阻断的选题检查问题转成审表黄标（带位置）。 */
export function topicWarningsOf(issues: readonly ViralTopicCopyIssue[]): Array<{
  code: string; message: string; level: 'yellow' | 'gray'; lineIndex?: number;
}> {
  return issues.filter(issue => issue.severity !== 'blocking').map(issue => ({
    code: issue.code,
    message: issue.message,
    level: issue.severity === 'advisory' ? 'yellow' : 'yellow',
    ...(issue.segmentIndexes.length ? { lineIndex: issue.segmentIndexes[0]! + 1 } : {}),
  }));
}
