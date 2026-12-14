import assert from 'node:assert/strict';
import { checkViralCopyLine } from '../lib/live-mixcut/viral/copy-check.ts';
import { checkViralCopyContinuity } from '../lib/live-mixcut/viral/copy-continuity.ts';
import type { ViralCopyLine, ViralPlannerFlag, ViralSellingPoint } from '../lib/live-mixcut/viral/planner-types.ts';

// 文案检查是纯函数：编造卖点，不连数据库、不调模型。
// 卖点原文 = 标题 + 详细说法；数字、说法都只认这里的原文。
const sellingPoints: ViralSellingPoint[] = [
  // factText 是卖点原文；没有 factText 时退回 detail。
  { id: 'sp1', title: '越级高靠背', factText: '总高97cm（常规88cm），撑头颈，分段靠背', checked: true, limits: [] },
  {
    id: 'sp2',
    title: '婴幼级半青皮',
    factText: '婴幼级半青皮，头层牛皮1.3mm，200万次耐折；A类、甲醛检测通过，透气性不错',
    checked: true,
    limits: [{ text: '200万次耐折是林氏检测室内部检测，数据仅供参考', words: ['200万', '耐折'] }],
  },
  { id: 'sp3', title: '加高象耳扶手', factText: '扶手高71cm（常规59cm，加高12cm），能枕能靠', checked: true, limits: [] },
  { id: 'sp4', title: '已勾掉的卖点', factText: '扶手高71cm，加高12cm', checked: false, limits: [] },
  {
    id: 'sp5',
    title: '中荔枝纹头层牛皮',
    factText: '中荔枝纹头层牛皮，家有萌娃萌宠省心耐用，柔沙色',
    checked: true,
    limits: [{ text: '只写在中荔枝纹款（柔沙色）上', words: ['荔枝纹', '萌宠', '萌娃', '柔沙色'] }],
  },
  {
    id: 'sp6',
    title: '系列销量与榜单',
    factText: '累计销量40万+，荣登榜单',
    checked: true,
    limits: [{ text: '40万+的脚注写的是别的型号的销量', words: ['40万'] }],
  },
  {
    id: 'sp7',
    title: '尺寸颜色',
    factText: '座深62cm，3.3m和2.95m两种户型，黑茶色、热巧棕',
    checked: true,
    limits: [],
  },
  {
    id: 'sp8',
    title: '带无限定关键词的卖点',
    factText: '某个规格才有的做法',
    checked: true,
    limits: [{ text: '只指大三人位规格', words: [] }],
  },
  {
    id: 'sp10',
    title: '带限定但只给了原文的卖点',
    factText: '头层牛皮耐折测试',
    checked: true,
    // 限定只给字符串：文案检查从原文里取「200万」这类关键词判断有没有用到。
    limits: ['200万次耐折是内部检测'],
  },
];

const flagsOf = (text: string, refs: string[] = [], voNote: string | null = null): readonly ViralPlannerFlag[] =>
  checkViralCopyLine({ text, sellingPointIds: refs, sellingPoints, voNote }).flags;

const has = (flags: readonly ViralPlannerFlag[], level: ViralPlannerFlag['level'], text: string): boolean =>
  flags.some(flag => flag.level === level && flag.text.includes(text));

// 1. 数字只认这一行引用的卖点原文：97 在 sp1 里，通过。
assert.deepEqual(flagsOf('总高97厘米，头颈稳稳托住。', ['sp1']), [], '引用卖点里的数字能找到');

// 2. 引用卖点时不能拿别的卖点原文里的数字充数。
const fromOtherPoint = flagsOf('座深62厘米，坐着更舒腿。', ['sp1']);
assert.equal(fromOtherPoint.length, 1, '62 只在 sp7 里，引用 sp1 时找不到');
assert.deepEqual([fromOtherPoint[0].level, fromOtherPoint[0].kind], ['red', 'basis']);
assert.ok(has(fromOtherPoint, 'red', '数字「62」'), '写明找不到的数字');
// 没引用卖点时认全部勾选卖点：62 在 sp7 里，通过。
assert.deepEqual(flagsOf('座深62厘米，坐着更舒腿。'), [], '没引用卖点时认全部勾选卖点');

// 3. 推算出来的数字算找不到：详情页只写了 97 和 88，没有 9。
const derived = flagsOf('靠背比常规高9厘米。', ['sp1']);
assert.ok(has(derived, 'red', '数字「9」'), '推算数字要标红');

// 4. 小数也按原样认：1.3mm 在 sp2 原文里。
assert.deepEqual(flagsOf('皮厚1.3毫米，摸着细腻。', ['sp2']), [], '小数能找到');

// 5. 说法必须能在勾选卖点原文找到，否则标红「详情页没写」。
const claim = flagsOf('猫爪挠两下，皮面没留印。');
assert.ok(has(claim, 'red', '详情页没写「耐刮/不留痕」'), '功效说法没有详情页依据要标红');
assert.equal(claim[0].kind, 'basis');

// 6. 说法有依据就不标：A 类、甲醛检测写在 sp2 原文里。
assert.deepEqual(flagsOf('婴幼级半青皮，A类检测过。', ['sp2']), [], '认证说法有依据就不标');
// 材质说法同样要依据：sp2/sp5 原文有头层牛皮。
assert.deepEqual(flagsOf('头层牛皮，摸着细腻。', ['sp2']), [], '材质说法有依据就不标');

// 7. 极限词：勾选卖点原文里没有，标红。
const absolute = flagsOf('这绝对是最好用的一张沙发。');
assert.ok(has(absolute, 'red', '详情页没写「极限词」'), '极限词必须能在勾选卖点里找到');

// 8. 引用的卖点被勾掉：标红「要重写」，不再逐个报数字。
const unchecked = flagsOf('扶手加高到71厘米，还有99处细节。', ['sp4']);
assert.equal(unchecked.length, 1, '只有一条「要重写」，不再报数字');
assert.equal(unchecked[0].level, 'red');
assert.ok(unchecked[0].text.includes('要重写'), '写明要重写');
assert.ok(unchecked[0].text.includes('已勾掉的卖点'), '写明是哪条卖点被勾掉');

// 9. 引用卖点库里没有的编号：也要重写，不再逐个报数字。
const missingPoint = flagsOf('靠背到97厘米，还有99处。', ['sp-不存在']);
assert.equal(missingPoint.length, 1);
assert.ok(missingPoint[0].text.includes('要重写'), '找不到的引用卖点也要重写');

// 10. 用到带限定的那条事实时，标黄并显示限定；数字本身有依据不标红。
const limited = flagsOf('头层牛皮做过200万次耐折。', ['sp2']);
assert.ok(has(limited, 'yellow', '限定：'), '用到限定事实要标黄');
assert.ok(has(limited, 'yellow', '内部检测'), '显示限定原文');
assert.equal(limited.filter(flag => flag.level === 'red').length, 0, '200 在原文里，不报数字');

// 11. 限定的关键词没写到，就不提醒（这条限定的关键词是「40万」）。
const limitNotUsed = flagsOf('这个系列卖得很好，荣登榜单。', ['sp6']);
assert.equal(limitNotUsed.filter(flag => flag.kind === 'limit').length, 0, '没写限定关键词就不提醒');
assert.ok(has(flagsOf('这个系列累计销量40万+。', ['sp6']), 'yellow', '限定：'), '写了限定关键词才提醒');

// 12. 没有关键词的限定：只有这一行引用了那条卖点时才提醒。
assert.ok(has(flagsOf('这个做法只在某款上有。', ['sp8']), 'yellow', '限定：'), '引用了才提醒');
assert.equal(flagsOf('这个做法只在某款上有。', []).filter(flag => flag.kind === 'limit').length, 0, '没引用不提醒');

// 13. 口播台词行的「要你定」说明：标黄带上原文。
const voNote = flagsOf('养猫三年，我终于敢买真皮沙发了。', [], '台词暗示不怕猫抓，详情页没写，你来定用不用');
assert.ok(has(voNote, 'yellow', '台词暗示不怕猫抓'), '口播要你定说明要标黄');
assert.equal(voNote.find(flag => flag.text.includes('台词暗示'))!.kind, 'decide');

// 14. 全部卖点都没勾时，数字没有认的原文，标红。
const noChecked = checkViralCopyLine({
  text: '总高97厘米。',
  sellingPoints: [{ id: 'sp9', title: '示例', detail: '总高97cm', checked: false }],
}).flags;
assert.ok(has(noChecked, 'red', '数字「97」'), '没有勾选卖点时数字找不到');

// 15. 空文案不报标记。
assert.deepEqual(flagsOf(''), [], '空文案不报');

// 16. 限定只给原文（字符串）时，从原文里取数字关键词判断有没有用到。
const stringLimit = checkViralCopyLine({
  text: '做过200万次耐折。',
  sellingPointIds: ['sp10'],
  sellingPoints: sellingPoints.map(point => (point.id === 'sp10' ? { ...point, factText: '200万次耐折测试' } : point)),
}).flags;
assert.ok(stringLimit.some(flag => flag.level === 'yellow' && flag.text.includes('内部检测')), '字符串限定按数字关键词判断');
assert.equal(stringLimit.filter(flag => flag.level === 'red').length, 0, '200 万在原文里，数字不标红');

// 17. 没有 factText 时退回 detail。
const fallbackDetail = checkViralCopyLine({
  text: '总高97厘米。',
  sellingPointIds: ['old'],
  sellingPoints: [{ id: 'old', title: '旧数据', detail: '总高97cm', checked: true }],
}).flags;
assert.deepEqual(fallbackDetail, [], '没有 factText 时用 detail 当卖点原文');

// 18. 连贯验稿：提问后的后文要回答它，陈述后的后文要解释或演示。
const copyLine = (index: number, text: string, paragraph = 'hook', isVoiceOver = false): ViralCopyLine => ({
  index, text, paragraph, sellingPointIds: [], isVoiceOver, voIndex: isVoiceOver ? 0 : null,
});
const continuityOf = (...lines: ViralCopyLine[]) => checkViralCopyContinuity(lines);

// 18.1 提问后给出同一话题的回答：通过。
assert.deepEqual(continuityOf(
  copyLine(1, '同样的户型，为什么我们家更显大？', 'hook', true),
  copyLine(2, '落地矮脚把视线压低，空间一下就显大了。'),
), [], '问答在同一话题上，判为连贯');

// 18.2 提问后给出明确回答词（因为/所以）也算回答。
assert.deepEqual(continuityOf(
  copyLine(1, '同样的户型，为什么我们家更显大？', 'hook', true),
  copyLine(2, '因为底座做矮了，坐下之后视线比常规款低。'),
), [], '有明确回答词，判为连贯');

// 18.3 M72 式话题断裂：提问后紧接着问另一个问题，判为断裂并带行号。
const topicJump = continuityOf(
  copyLine(1, '同样的户型，为什么我们家更显大？', 'hook', true),
  copyLine(2, '这是什么皮？'),
);
assert.equal(topicJump.length, 1, '显大接皮料问题要判断裂');
assert.equal(topicJump[0].kind, 'question_unanswered');
assert.equal(topicJump[0].lineIndex, 1);
assert.equal(topicJump[0].nextLineIndex, 2);
assert.match(topicJump[0].message, /第 1 行/);
assert.match(topicJump[0].message, /回答/, '原因里写明提问没有得到回答');

// 18.4 口播陈述后没有解释或演示：判为断裂。
const unexplained = continuityOf(
  copyLine(1, '这张沙发用的是半青皮。', 'selling_point', true),
  copyLine(2, '今天天气不错适合出门走走。'),
);
assert.equal(unexplained.length, 1, '陈述口播后换了不相干的话题要判断裂');
assert.equal(unexplained[0].kind, 'statement_unexplained');
assert.match(unexplained[0].message, /解释|演示/);

// 18.5 陈述口播后有承接词或同一话题：通过。
assert.deepEqual(continuityOf(
  copyLine(1, '这张沙发用的是半青皮。', 'selling_point', true),
  copyLine(2, '所以猫爪划一下也不心疼。'),
), [], '有承接词判为连贯');
assert.deepEqual(continuityOf(
  copyLine(1, '这张沙发用的是半青皮。', 'selling_point', true),
  copyLine(2, '半青皮的纹理细，凑近能看清毛孔。'),
), [], '同一话题判为连贯');

// 18.6 行动引导属于收尾，不按断裂算。
assert.deepEqual(continuityOf(
  copyLine(1, '这张沙发用的是半青皮。', 'selling_point', true),
  copyLine(2, '喜欢就点下方链接。', 'cta'),
), [], '口播后接行动引导不判断裂');

// 18.7 不是口播的普通陈述不做陈述检查，提问仍然要有人回答。
assert.deepEqual(continuityOf(
  copyLine(1, '挑沙发先看皮面。', 'selling_point', false),
  copyLine(2, '今天天气不错适合出门走走。', 'selling_point', false),
), [], '普通陈述不套用口播的承接检查');
const pureQuestion = continuityOf(
  copyLine(1, '客厅到底怎么选？', 'hook', false),
  copyLine(2, '这张沙发的皮面很细。', 'selling_point', false),
);
assert.equal(pureQuestion.length, 1, '提问必须有后文回答，不管这一行是不是口播');

// 18.8 单行、空行不报；末句提问没有后文也不硬判。
assert.deepEqual(continuityOf(copyLine(1, '只写一句真皮沙发。', 'hook', true)), [], '单行没有相邻句可查');
assert.deepEqual(continuityOf(copyLine(1, '你还在等什么？', 'hook', true)), [], '末句反问没有后文，不判断裂');
assert.deepEqual(continuityOf(copyLine(1, '  ', 'hook', true), copyLine(2, '真皮沙发。')), [], '空行跳过');

console.log('viral-copy-check: 数字范围、推算数字、说法依据、勾掉卖点、限定、要你定、后文连贯通过');
