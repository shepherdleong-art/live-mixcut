/**
 * 方案 C 文案与证据规则的唯一来源（纯函数、无 IO、不读库、不调模型）。
 *
 * 单位/数字、材质/认证/功效/极限说法、现场实测口吻、演示口吻与承诺口吻
 * 原先在 copy-plan / topic-plan / topic-copy-check / selling-point-summary / copy-check
 * 各自抄了一份且集合已经漂移（例如 topic-plan 缺 亿/千/百/米/km/ml/l）。
 * 这里统一维护；规划、写稿提示、前后检查与摘要校验都只从这里取。
 */
import {
  ABSOLUTE_WORDS, CERT_WORDS, EFFICACY_WORDS, MATERIAL_WORDS,
} from './selling-point-rules.ts';

/** 需要详情页依据的说法；沿用 creative studio 的说法清单，按类别合并同义说法。 */
export const CLAIM_RULES: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: '防猫抓', re: /防猫抓|不怕猫|抓不坏|猫抓不/ },
  { label: '耐刮/不留痕', re: /防刮|耐刮|不留痕|没留印|刮不花|看不出痕迹/ },
  { label: '防污/好打理', re: /防污|好打理|一擦就净|易清洁|不怕脏|耐脏/ },
  { label: '防水', re: /防水/ },
  { label: '承重/抗造', re: /承重|抗造|坐不坏|纹丝不动/ },
  { label: '真皮/牛皮材质', re: /真皮|头层牛皮|半青皮|荔枝纹|牛皮/ },
  { label: '实木/落叶松材质', re: /实木|落叶松/ },
  { label: '填充材质', re: /鹅毛|羽绒|绒丝绵|公仔棉|乳胶|记忆棉/ },
  { label: '认证/检测', re: /[Aa]类|甲醛|ENF|E0级|认证|专利|CNAS|质检|检测/ },
  { label: '极限词', re: /最好|最舒服|最佳|顶级|唯一|排名第一|第一名|100%|绝对|永久|彻底|最强|百分百/ },
];

/** 摘要归纳校验沿用的说法集合（材质/认证/功效/极限）；与 CLAIM_RULES 合并去重后供摘要使用。 */
export const CLAIM_WORD_SOURCE = [
  ...[MATERIAL_WORDS, CERT_WORDS, EFFICACY_WORDS, ABSOLUTE_WORDS, ...CLAIM_RULES.map(rule => rule.re)]
    .map(pattern => pattern.source),
].join('|');

/** 型号/配置类编号：字母开头、含数字（XC2A、XC1B-A、A100、PS060、XQ15A）；12cm、3D 等不算。 */
export const MODEL_TOKEN_SOURCE = '[A-Za-z]{1,12}[-_]?\\d{1,8}[A-Za-z0-9]*(?:-[A-Za-z0-9]+)*';

/** 单位别名表：最长/更具体的单位排在前面（平方米先于米、毫升先于升、万次先于万）。 */
export const UNIT_WORDS: ReadonlyArray<readonly [string, RegExp]> = [
  ['平方米', /^平方米/], ['平方厘米', /^平方厘米/], ['立方厘米', /^立方厘米/],
  ['平方毫米', /^平方毫米/], ['立方毫米', /^立方毫米/],
  ['厘米', /^(?:厘米|cm)/i], ['毫米', /^(?:毫米|mm)/i],
  ['公里', /^(?:公里|千米|km)/i], ['米', /^(?:米|m)(?![a-z]|\/)/i],
  ['千克', /^(?:千克|公斤|kg)/i], ['克', /^(?:克|g)(?![a-z])/i],
  ['毫升', /^(?:毫升|ml)/i], ['升', /^(?:升|l)(?![a-z])/i],
  ['小时', /^(?:小时|h)(?![a-z])/i], ['分钟', /^(?:分钟|min)/i], ['个月', /^个月/],
  ['万次', /^万次/], ['万元', /^万元/], ['万块', /^万块/],
  ['万', /^万/], ['亿', /^亿/], ['千', /^千/], ['百', /^百/],
  ['年', /^年/], ['天', /^天/], ['次', /^次/], ['倍', /^倍/], ['斤', /^斤/],
  ['级', /^级/], ['秒', /^秒/], ['岁', /^岁/], ['根', /^根/], ['层', /^层/], ['档', /^档/],
  ['瓦', /^(?:瓦|w)(?![a-z])/i],
  ['英寸', /^(?:英寸|inch|in)(?![a-z])/i],
  ['%', /^(?:%|％|percent)/i], ['℃', /^(?:℃|°c)/i],
];

/** 同一单位的不同写法归到同一个比较键（厘米/cm、公斤/kg、毫升/ml、米/m…）。 */
export function unitKeyOf(unit: string): string {
  const key = String(unit ?? '').trim().toLowerCase();
  if (key === '厘米' || key === 'cm') return 'cm';
  if (key === '毫米' || key === 'mm') return 'mm';
  if (key === '公里' || key === '千米' || key === 'km') return 'km';
  if (key === '米' || key === 'm') return 'm';
  if (key === '千克' || key === '公斤' || key === 'kg') return 'kg';
  if (key === '克' || key === 'g') return 'g';
  if (key === '毫升' || key === 'ml') return 'ml';
  if (key === '升' || key === 'l') return 'l';
  if (key === '小时' || key === 'h') return 'h';
  if (key === '分钟' || key === 'min') return 'min';
  if (key === '％' || key === '%' || key === 'percent') return '%';
  if (key === '℃' || key === '°c') return '℃';
  if (key === '瓦' || key === 'w') return 'w';
  if (key === '英寸' || key === 'inch' || key === 'in') return 'in';
  return key;
}

/** 摘要摘要校验沿用的规范单位名；与前后检查共用同一映射。 */
export function canonicalUnitOf(unit: string): string {
  return unitKeyOf(unit);
}

export interface ViralQuantityPair {
  number: string;
  unit: string | null;
}

/** 抽出「数字 + 相邻单位」；只做本地提示/核对，不推断原文没有的数值。 */
export function quantityPairsOf(text: string): ViralQuantityPair[] {
  const normalized = String(text ?? '').normalize('NFKC');
  const result: ViralQuantityPair[] = [];
  for (const match of normalized.matchAll(/\d+(?:\.\d+)?/g)) {
    const at = (match.index ?? 0) + match[0].length;
    const tail = normalized.slice(at).replace(/^\s+/, '');
    const unit = UNIT_WORDS.find(([, re]) => re.test(tail))?.[0] ?? null;
    result.push({ number: match[0], unit });
  }
  return result;
}

/** 限定原文里的「数字 + 单位」关键词（沿用旧 copy-check 口径：万次取「200万」而非「200万次」）。 */
const KEYWORD_UNITS = [
  '万', '亿', '千', '百', '年', '天', '次', '倍', '厘米', '毫米', 'cm', 'mm', 'kg', '公斤', '米',
  '公里', '千米', 'km', 'ml', '毫升', '升', 'l', '小时', '分钟', '个月', '级', '%', '％', '秒', '英寸',
];
const QUANTITY_KEYWORD_RE = new RegExp(`\\d+(?:\\.\\d+)?\\s*(?:${KEYWORD_UNITS.join('|')})?`, 'gi');

export function quantityKeywordsOf(text: string): string[] {
  const matches = String(text ?? '').normalize('NFKC').match(QUANTITY_KEYWORD_RE) ?? [];
  return Array.from(new Set(matches.map(item => item.replace(/\s+/g, '')).filter(Boolean)));
}

/**
 * 摘要校验用：带单位的数字声明（值规范成数字字符串、单位走同一套 canonicalUnitOf）。
 * 不带单位的纯数字不参与「同单位多值冲突」比较，与原摘要规则一致。
 */
export function numericUnitClaimsOf(text: string): Array<{ value: string; unit: string }> {
  const claims: Array<{ value: string; unit: string }> = [];
  for (const item of quantityPairsOf(text)) {
    if (item.unit === null) continue;
    const number = Number(item.number);
    claims.push({
      value: Number.isFinite(number) ? String(number) : String(item.number),
      unit: canonicalUnitOf(item.unit),
    });
  }
  return claims;
}

/** 现场实测/亲测/测量口吻；详情页参数被写成现场测试过程时使用。 */
export const MEASUREMENT_RE = /现场实测|现场测量|现场测试|现场验证|现场量|当场测|当场量|我量了|我量过|我测了|我测过|实测过|测出来|量出来|亲测|实测数据|实际测量|用尺子量|拿尺子量|卡尺量|实测|测量|测试/g;

/** 演示/拍到/证实口吻：规划检查与按题写稿检查共用同一份（只能由已验证候选支持）。 */
export const DEMO_CLAIM_RE = /实拍演示|实拍|现场演示|现场实测|镜头展示|镜头里|镜头中|画面里|画面中|视频里|视频中|演示给你看|给你演示|展示给你看|演示了?|亲测|实测|测试过|已验证|验证过|实验证明|拍到|拍到了|清楚地看到|能看出(?:动作|过程)/g;

/** 具体动作词：用于判断演示说法有没有对应的已验证动作候选。 */
export const DEMO_ACTION_RE = /放进|放入|放回|放下|放好|放上|放到|放在|取出|拿出|拿起|拿走|拿开|取下|移走|打开|关上|合上|拉开|推开|拉上|盖上|掀开|装入|抽出|推入|拉出|升起|降下|铺上|叠好|抱起|搬起|擦掉|擦净|放|取|拿|推|拉|收|挂|盖|掀|搬|抬|翻|插|拔|拧|按|叠/;

/** 无据效果承诺：一定/保证/绝对/百分百…以及「不会吵醒/零刮花」这类效果句。 */
export const GUARANTEE_RE = /(?:一定|保证|肯定|绝对|百分百|100%|百分之百|彻底|永远|永久|绝不|绝不能)(?:不|不会|能|可以|会|让|把|解决)?[\u4e00-\u9fff0-9A-Za-z]{0,6}/g;
export const EFFECT_PROMISE_RE = /(?:不会|不|没|零|免)(?:吵醒|惊醒|打扰|刮花|抓坏|变形|掉色|褪色|塌陷|晃动|磕到|撞到|伤到)/g;

/** 文案里出现的演示/拍到口吻（唯一命中列表）。 */
export function demoClaimHitsOf(text: string): string[] {
  return Array.from(new Set([...String(text ?? '').matchAll(DEMO_CLAIM_RE)].map(match => match[0]).filter(Boolean)));
}

/** 按题写稿检查用的演示说法命中（与规划检查同一份 DEMO_CLAIM_RE）。 */
export function demoShowcaseHitsOf(text: string): string[] {
  return demoClaimHitsOf(text);
}

/** 承诺口吻命中（原文自己写了的说法在调用方按事实豁免）。 */
export function guaranteeHitsOf(text: string): string[] {
  const body = String(text ?? '');
  const hits: string[] = [];
  for (const pattern of [GUARANTEE_RE, EFFECT_PROMISE_RE]) {
    const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    for (const match of body.matchAll(re)) {
      const hit = match[0];
      if (!hit || hit.length < 2) continue;
      if (pattern === GUARANTEE_RE && /^一定要/.test(hit)) continue;
      hits.push(hit);
    }
  }
  return Array.from(new Set(hits));
}

/** 规格/参数单位命中（数量 + 已知单位），供「只平铺规格」这类检查共用。 */
export function specUnitMatchesOf(text: string): string[] {
  return quantityPairsOf(text).filter(item => item.unit !== null).map(item => `${item.number}${item.unit}`);
}

/** 材质/认证/功效/极限说法命中（摘要与前后检查共用）。 */
export function claimWordHitsOf(text: string): string[] {
  const hits: string[] = [];
  for (const rule of CLAIM_RULES) {
    const re = new RegExp(rule.re.source, 'g');
    for (const match of String(text ?? '').matchAll(re)) if (match[0]) hits.push(match[0]);
  }
  return Array.from(new Set(hits));
}

/** 型号/配置编号命中（仅字母开头且含数字的编号，纯单位如 cm、mm 不算）。 */
export function modelTokenMatchesOf(text: string): string[] {
  return [...String(text ?? '').matchAll(new RegExp(MODEL_TOKEN_SOURCE, 'g'))]
    .map(match => match[0]).filter(token => token.length >= 3 && /\d/.test(token));
}

/** 规范化比较（NFKC、小写、去空白/标点/符号），与 copy-plan 原文核对一致。 */
export function normalizeViralRuleText(value: unknown): string {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

export function escapeViralRuleRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
