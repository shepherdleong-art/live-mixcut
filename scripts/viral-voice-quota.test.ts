import assert from 'node:assert/strict';
import {
  assignVoiceSlots,
  buildPlatformVoiceSlots,
  deductVoiceSlots,
  normalizeVoiceOverLine,
  voiceOccupationsOf,
  voicePlacementLabel,
  voiceSlotPlacementOf,
  type ViralVoiceCandidate,
  type ViralVoiceSlot,
} from '../lib/live-mixcut/viral/voice-quota.ts';
import type { FormulaMaterialFolder } from '../lib/live-mixcut/formula/material-folders.ts';
import type { ViralMaterialItem } from '../lib/live-mixcut/viral/material-catalog.ts';

/**
 * 02 口播名额与位置纯计算：位置分类与台词归一化。
 *
 * 只断言对外可观察的纯函数返回：8 类素材文件夹映射成四种位置提示、
 * 多文件夹按「开头 > 结尾 > 中段 > 不限」取优先级、台词归一化口径。
 */

// ---------------------------------------------------------------------------
// 1. 素材文件夹 → 位置：8 类逐一对应，空/未分类位置不限。
// ---------------------------------------------------------------------------

const FOLDER_CASES: Array<[FormulaMaterialFolder, string]> = [
  ['hook_opening', 'opening'],
  ['pain_opening', 'opening'],
  ['speech_opening', 'opening'],
  ['atmosphere_opening', 'opening'],
  ['selling_process', 'middle'],
  ['experience_process', 'middle'],
  ['promo_ending', 'ending'],
  ['atmosphere_ending', 'ending'],
];
for (const [folder, placement] of FOLDER_CASES) {
  assert.equal(voiceSlotPlacementOf([folder]), placement, `${folder} 的位置分类`);
}
assert.equal(voiceSlotPlacementOf([]), 'any', '空文件夹位置不限');
assert.equal(voiceSlotPlacementOf(null), 'any', 'null 文件夹位置不限');
assert.equal(voiceSlotPlacementOf(undefined), 'any', '未传文件夹位置不限');

// 一个编号有多个文件夹时按 开头 > 结尾 > 中段 > 不限 取。
assert.equal(voiceSlotPlacementOf(['promo_ending', 'speech_opening']), 'opening', '开头优先于结尾');
assert.equal(voiceSlotPlacementOf(['selling_process', 'atmosphere_opening']), 'opening', '开头优先于中段');
assert.equal(voiceSlotPlacementOf(['selling_process', 'promo_ending']), 'ending', '结尾优先于中段');
assert.equal(voiceSlotPlacementOf(['experience_process', 'selling_process']), 'middle', '两个过程验证都是中段');

// ---------------------------------------------------------------------------
// 2. 位置提示的中文标签：提示词和审脚本表共用同一套说法。
// ---------------------------------------------------------------------------

assert.equal(voicePlacementLabel('opening'), '适合开头');
assert.equal(voicePlacementLabel('middle'), '适合中段');
assert.equal(voicePlacementLabel('ending'), '适合结尾');
assert.equal(voicePlacementLabel('any'), '位置不限');

// ---------------------------------------------------------------------------
// 3. 台词归一化：去空白、标点与符号，全角半角同一口径，拉丁字母不分大小写。
// ---------------------------------------------------------------------------

assert.equal(normalizeVoiceOverLine('养猫三年，我终于敢买真皮沙发了。'), '养猫三年我终于敢买真皮沙发了');
assert.equal(normalizeVoiceOverLine('  ＶＯ１：开头—「你好」  '), 'vo1开头你好');
assert.equal(normalizeVoiceOverLine('养猫三年 我终于敢买真皮沙发了'), normalizeVoiceOverLine('养猫三年，我终于敢买真皮沙发了！'));
assert.equal(normalizeVoiceOverLine(''), '');

// ---------------------------------------------------------------------------
// 4. 平台名额列表：按平台过滤、按素材编号去重合并文件夹、按编号自然排序。
// ---------------------------------------------------------------------------

/** 造一条可用素材；没写的字段按口播镜头的常见值补齐。 */
function material(
  { logicalCode: code, ...overrides }: Partial<ViralMaterialItem> & { logicalCode: string },
): ViralMaterialItem {
  return {
    assetId: `asset-${code}`,
    contentFingerprint: `fp-${code}`,
    logicalCode: code,
    category: 'VO',
    group: '口播-真人',
    platforms: [],
    fileName: `${code}.mp4`,
    description: '',
    sellingPoints: [],
    actions: [],
    usableInUs: 0,
    usableOutUs: 2_000_000,
    voiceOver: true,
    voLine: null,
    speechText: null,
    folders: [],
    missing: [],
    ...overrides,
  };
}

// V1 有两份文件（同编号），V2 只标淘宝信息流，V5 只标小红书，V10 不限平台。
const SLOT_MATERIALS: ViralMaterialItem[] = [
  material({ logicalCode: 'V2', platforms: ['淘宝信息流'], folders: ['promo_ending'], voLine: '结尾这句' }),
  material({ logicalCode: 'V10', folders: ['speech_opening'], voLine: '开头这句' }),
  material({ logicalCode: 'V1', platforms: ['淘宝信息流'], folders: ['selling_process'], voLine: '中段这句' }),
  material({ logicalCode: 'V1', assetId: 'asset-V1b', platforms: ['淘宝信息流'], folders: ['experience_process'], voLine: '中段这句' }),
  material({ logicalCode: 'V5', platforms: ['小红书'], voLine: '小红书这句' }),
  material({ logicalCode: 'V6', voiceOver: false, voLine: '不是口播的台词' }),
  material({ logicalCode: 'V7' }),
];

const taobaoSlots = buildPlatformVoiceSlots(SLOT_MATERIALS, '淘宝信息流');
assert.deepEqual(taobaoSlots.map(slot => slot.code), ['V1', 'V2', 'V10'], '按编号自然排序，V10 在 V2 之后');
assert.deepEqual(
  taobaoSlots.map(slot => [slot.code, slot.line, slot.placement, slot.folders]),
  [
    ['V1', '中段这句', 'middle', ['selling_process', 'experience_process']],
    ['V2', '结尾这句', 'ending', ['promo_ending']],
    ['V10', '开头这句', 'opening', ['speech_opening']],
  ],
  '同编号多份文件合并成 1 个名额并取文件夹并集；只留这个平台能用的口播镜头',
);
assert.deepEqual(buildPlatformVoiceSlots(SLOT_MATERIALS, '淘宝信息流'), taobaoSlots, '同一输入两次结果一致');

const xiaohongshuSlots = buildPlatformVoiceSlots(SLOT_MATERIALS, '小红书');
assert.deepEqual(xiaohongshuSlots.map(slot => [slot.code, slot.line]),
  [['V5', '小红书这句'], ['V10', '开头这句']], '不限平台的口播镜头在别的平台重新算 1 个名额');
assert.deepEqual(buildPlatformVoiceSlots([], '抖音'), [], '没有素材就没有名额');

// ---------------------------------------------------------------------------
// 5. 扣减旧稿占用：优先按素材编号，缺编号时按归一化台词扣首个匹配名额。
// ---------------------------------------------------------------------------

const SLOTS: ViralVoiceSlot[] = taobaoSlots;
assert.deepEqual(deductVoiceSlots(SLOTS, []).map(slot => slot.code), ['V1', 'V2', 'V10'], '没有占用时名额不变');
assert.deepEqual(deductVoiceSlots(SLOTS, [{ code: 'V2' }]).map(slot => slot.code),
  ['V1', 'V10'], '有素材编号时精确扣减');
assert.deepEqual(deductVoiceSlots(SLOTS, [{ line: '  开头这句。' }]).map(slot => slot.code),
  ['V1', 'V2'], '没有编号时按归一化台词扣减');
assert.deepEqual(deductVoiceSlots(SLOTS, [{ code: 'V2', line: '开头这句' }]).map(slot => slot.code),
  ['V1', 'V10'], '编号优先于台词');
assert.deepEqual(deductVoiceSlots(SLOTS, [{ code: 'V99' }]).map(slot => slot.code),
  ['V1', 'V2', 'V10'], '认不出的编号不误扣别的名额');
assert.deepEqual(deductVoiceSlots(SLOTS, [{ code: null, line: null }]).map(slot => slot.code),
  ['V1', 'V2', 'V10'], '空占用不扣名额');
assert.deepEqual(deductVoiceSlots(SLOTS, [{ code: 'V2' }, { code: 'V2' }]).map(slot => slot.code),
  ['V1', 'V10'], '同一个编号占用两次也只扣一个名额');

const sameLineSlots: ViralVoiceSlot[] = [
  { code: 'V3', line: '同一句台词', placement: 'any', folders: [] },
  { code: 'V4', line: '同一句台词', placement: 'any', folders: [] },
];
assert.deepEqual(deductVoiceSlots(sameLineSlots, [{ line: '同一句台词' }]).map(slot => slot.code),
  ['V4'], '台词相同只扣首个剩余名额');

const ledgerRow = (bodyText: string, notes = {}) => ({
  bodyText, linesJson: JSON.stringify([{ text: bodyText }]), notesJson: JSON.stringify(notes),
});
const ledgerSlots: ViralVoiceSlot[] = [
  sameLineSlots[0]!, { ...sameLineSlots[1]!, line: '同一 句台词！' },
  { code: 'V5', line: '另一句', placement: 'any', folders: [] },
];
const remainingCodes = (rows: ReturnType<typeof ledgerRow>[]) =>
  deductVoiceSlots(ledgerSlots, voiceOccupationsOf(rows, ledgerSlots)).map(slot => slot.code);
const legacy = ledgerRow('同一句台词。');
const exact = ledgerRow('同一句台词。', { voiceOver: ledgerSlots[0] });
assert.deepEqual(remainingCodes([legacy]), ['V4', 'V5'], '正文和逐行重复、同台词有两个编号仍只扣一个');
assert.deepEqual(remainingCodes([legacy, exact]), ['V5'], '先留出有精确编号的稿，再给旧稿扣同词剩余编号');
assert.deepEqual(remainingCodes([exact, legacy]), ['V5'], '与稿件顺序无关');
assert.deepEqual(remainingCodes([ledgerRow('另一句', { voiceOver: ledgerSlots[0] })]), ['V3', 'V4'],
  '历史手改稿的记录已过时，按新正文扣减');
assert.deepEqual(remainingCodes([ledgerRow('同一句台词。另一句', { voiceOver: ledgerSlots[1] })]), ['V3'],
  '保留确切编号，同时扣减手工新增的另一句');
assert.deepEqual(remainingCodes([ledgerRow('另一句', { voiceOver: null })]), ['V3', 'V4'],
  '原纯配音稿手工加入口播后也计占用');

const shortVoice = { ...ledgerSlots[0]!, code: 'VO2', line: '看看靠背。' };
const longVoice = { ...shortVoice, code: 'VO1', line: '看看靠背。坐下试试。' };
const overlappingSlots = [shortVoice, longVoice];
function remainingAfterQuotation(sentences: string[], assigned?: ViralVoiceSlot, body = sentences.join('\n')) {
  const row = { bodyText: body, linesJson: JSON.stringify(sentences.map(text => ({ text }))),
    notesJson: JSON.stringify({ voiceOver: assigned }) };
  return deductVoiceSlots(overlappingSlots, voiceOccupationsOf([row], overlappingSlots)).map(slot => slot.code);
}
const splitQuotation = ['看看靠背！', '坐下试试。'];
assert.deepEqual(remainingAfterQuotation(splitQuotation, longVoice), ['VO2'], '长口播已占用的文字不再扣短口播');
assert.deepEqual(remainingAfterQuotation(splitQuotation, undefined, ''), ['VO2'], '只有逐行记录的旧稿也优先匹配完整长句');
assert.deepEqual(remainingAfterQuotation([...splitQuotation, shortVoice.line], longVoice), [],
  '长口播之外独立出现的短口播仍扣减');
assert.deepEqual(remainingAfterQuotation(splitQuotation, shortVoice), ['VO1'], '精确分配的短句优先于重叠的长句');

// ---------------------------------------------------------------------------
// 6. 预分配：非抖音按池顺序；抖音先中段卖点口播，再开头、结尾、位置不限。
// ---------------------------------------------------------------------------

const pool: ViralVoiceSlot[] = [
  { code: 'M1', line: '半青皮耐刮', placement: 'middle', folders: ['selling_process'] },
  { code: 'O1', line: '开头先说一句', placement: 'opening', folders: ['speech_opening'] },
  { code: 'E1', line: '结尾给个理由', placement: 'ending', folders: ['promo_ending'] },
  { code: 'A1', line: '位置不限的一句', placement: 'any', folders: [] },
];

assert.deepEqual(
  assignVoiceSlots(pool, [{ douyin: false }, { douyin: false }, { douyin: false }, { douyin: false }, { douyin: false }])
    .map(slot => slot?.code ?? null),
  ['M1', 'O1', 'E1', 'A1', null],
  '非抖音按名额池顺序取，用完返回 null',
);

const matched: ViralVoiceCandidate = { douyin: true, matchedVoiceLines: ['  半青皮耐刮。'] };
assert.deepEqual(assignVoiceSlots(pool, [matched, { douyin: true }]).map(slot => slot?.code ?? null),
  ['M1', 'O1'], '抖音先消费与主卖点匹配的中段口播，再消费开头口播');

// 只有中段口播、台词又没对上主卖点的脚本拿不到名额（纯配音）。
const middleOnly: ViralVoiceSlot[] = [pool[0]];
assert.deepEqual(
  assignVoiceSlots(middleOnly, [
    { douyin: true },
    { douyin: true, matchedVoiceLines: ['别的口播'] },
  ]).map(slot => slot?.code ?? null),
  [null, null],
  '中段口播不硬塞给没对上主卖点的脚本',
);

const endingAndAny: ViralVoiceSlot[] = [pool[2], pool[3]];
assert.deepEqual(assignVoiceSlots(endingAndAny, [{ douyin: true }, { douyin: true }]).map(slot => slot?.code ?? null),
  ['E1', 'A1'], '抖音中段口播没有时按结尾、位置不限的顺序消费');

assert.deepEqual(assignVoiceSlots(pool, []), [], '没有候选就不分配');
assert.deepEqual(assignVoiceSlots([], [{ douyin: false }, { douyin: true }]).map(slot => slot?.code ?? null),
  [null, null], '名额池为空时全部走纯配音');
// 每条最多 1 个名额：同一个编号不会分给两条脚本。
const twoCandidates = assignVoiceSlots([pool[1]], [{ douyin: false }, { douyin: false }]);
assert.deepEqual(twoCandidates.map(slot => slot?.code ?? null), ['O1', null], '一个名额只分给一条脚本');

console.log('viral-voice-quota: 位置分类、名额池、扣减与预分配通过');
