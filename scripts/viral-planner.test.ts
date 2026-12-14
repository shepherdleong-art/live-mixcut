import assert from 'node:assert/strict';
import { planViralBatch } from '../lib/live-mixcut/viral/planner.ts';
import { parseMaterialFilename } from '../lib/live-mixcut/formula/parse.ts';
import type {
  ViralCopyLine,
  ViralMaterialItem,
  ViralPlannedFilm,
  ViralPlannerFlag,
  ViralPlatform,
  ViralScriptDraft,
  ViralScriptRanking,
  ViralSellingPoint,
} from '../lib/live-mixcut/viral/planner-types.ts';

// 配镜是纯函数：编造文案、素材和 AI 排序，不连数据库、不调模型。

// ---------- 编造数据的工具 ----------

function material(code: string, extra: Partial<ViralMaterialItem> = {}): ViralMaterialItem {
  const base: ViralMaterialItem = {
    assetId: `asset-${code}`,
    contentFingerprint: `fp-${code}`,
    logicalCode: code,
    category: code.replace(/\d+$/, ''),
    group: `组-${code}`,
    platforms: [],
    fileName: `${code}_产品卖点展示_组_全平台_无人出镜.mp4`,
    description: `画面 ${code}`,
    sellingPoints: [],
    actions: [],
    usableInUs: 0,
    usableOutUs: 6_000_000,
    voiceOver: false,
    voLine: null,
    speechText: null,
    missing: [],
  };
  return { ...base, ...extra };
}

function voMaterial(code: string, voLine: string, platforms: ViralPlatform[] = []): ViralMaterialItem {
  return material(code, {
    category: 'VO',
    platforms,
    fileName: `${code}_口播_真人_“${voLine}”.mp4`,
    voiceOver: true,
    voLine,
    usableInUs: null,
    usableOutUs: null,
    description: '口播镜头',
  });
}

function line(index: number, text: string, extra: Partial<ViralCopyLine> = {}): ViralCopyLine {
  return {
    index,
    text,
    paragraph: extra.paragraph ?? 'selling_point',
    sellingPointIds: extra.sellingPointIds ?? [],
    isVoiceOver: extra.isVoiceOver ?? false,
    voIndex: extra.voIndex ?? null,
  };
}

function script(
  id: string,
  platform: ViralScriptDraft['platform'],
  lines: ViralCopyLine[],
  copies = 1,
  templateName: string | null = null,
): ViralScriptDraft {
  return { id, platform, lines, copies, templateName };
}

function ranking(scriptId: string, lines: Array<[lineIndex: number, candidates: Array<[string, number]>]>): ViralScriptRanking {
  return {
    scriptId,
    lines: lines.map(([lineIndex, candidates]) => ({
      lineIndex,
      candidates: candidates.map(([code, score]) => ({ code, score })),
    })),
  };
}

const sellingPoints: ViralSellingPoint[] = [
  { id: 'sp1', title: '越级高靠背', factText: '总高97cm（常规88cm），撑头颈', checked: true, limits: [] },
  { id: 'sp2', title: '加高象耳扶手', factText: '扶手高71cm（常规59cm，加高12cm）', checked: true, limits: [] },
  {
    id: 'sp3',
    title: '婴幼级半青皮',
    factText: '婴幼级半青皮，头层牛皮1.3mm，200万次耐折；A类、甲醛检测通过',
    checked: true,
    limits: [{ text: '200万次耐折是内部检测，数据仅供参考', words: ['200万', '耐折'] }],
  },
  { id: 'sp4', title: '已勾掉的卖点', factText: '扶手高71cm，加高12cm', checked: false, limits: [] },
];

type PlannerInputWithoutSellingPoints = Omit<Parameters<typeof planViralBatch>[0], 'sellingPoints'>;
const planned = (input: PlannerInputWithoutSellingPoints) => planViralBatch({ sellingPoints, ...input });
const filmOf = (films: readonly ViralPlannedFilm[], id: string): ViralPlannedFilm => {
  const film = films.find(item => item.id === id);
  assert.ok(film, `应生成成片 ${id}`);
  return film;
};
const codes = (film: ViralPlannedFilm) => film.slots.map(slot => slot.code);
const flags = (film: ViralPlannedFilm): ViralPlannerFlag[] => film.slots.flatMap(slot => slot.flags);

// PS838 的原始文件名没有景别字段，不能靠编号或“真皮沙发”几个字猜画面。
{
  const wide = material('M1', { fileName: 'IMG_1003.MP4',
    description: '米色三人皮沙发与茶几、地毯、挂画组成家居场景，镜头缓慢推近展示整体外观。' });
  const texture = material('M24', { fileName: 'IMG_1026.MP4',
    description: '奶油色皮质靠垫特写，镜头缓慢移动展示皮面纹理与圆润边缘。' });
  const armrest = material('M10', { fileName: 'IMG_1012.MP4',
    description: '展示米色皮质三人沙发，可见分格靠背、坐垫与扶手细节。' });
  const seam = material('M15', { fileName: 'IMG_1017.MP4',
    description: '真皮沙发扶手与坐垫转角的近景，镜头平移展示皮革纹理与走线，配黑色边几和地毯。' });
  const view = material('M9', { fileName: 'IMG_1011.MP4',
    description: '固定机位拍摄米白色皮质多人位沙发，地毯旁有黑色边几与暖光灯。' });
  for (const text of ['这皮面谁懂啊', '面料用头层牛皮，页面称婴幼级，', '皮纹近看清晰。']) {
    const scripts = [script('A', '淘宝信息流', [line(1, text)])];
    const rankings = [ranking('A', [[1, [['M1', 10], ['M9', 9], ['M24', 8]]]])];
    assert.deepEqual(codes(planned({ materials: [wide, view, texture], scripts, rankings }).films[0]), ['M24'], text);
    assert.deepEqual(codes(planned({ materials: [wide, texture], scripts, rankings: [] }).films[0]), ['M24']);
    const missing = planned({ materials: [wide, view, armrest, seam], scripts, rankings });
    assert.equal(missing.films.length, 0);
    assert.ok(missing.skipped[0].reason.includes(text));
    const manual = planned({ materials: [wide, texture], scripts, rankings,
      overrides: [{ scriptId: 'A', copy: 1, lineIndex: 1, code: 'M1' }] });
    assert.deepEqual(codes(manual.films[0]), ['M1']);
  }
  const touch = material('M61', { description: '米色皮质沙发坐垫特写，一只手按压、抚摸坐垫，展示皮面柔软与回弹质感。' });
  const tactile = planned({ materials: [wide, texture, touch],
    scripts: [script('C', '淘宝信息流', [line(1, '这张先摸皮面。')])],
    rankings: [ranking('C', [[1, [['M24', 10], ['M61', 8]]]])] });
  assert.deepEqual(codes(tactile.films[0]), ['M61']);
  const action = material('M39', { description: '模特坐下后仰，头和肩膀靠上靠包' });
  const selected = planned({ materials: [wide, action], priorityFilmIds: ['D-1'],
    scripts: [script('D', '淘宝信息流', [line(1, '颈和腰都能靠住')])],
    rankings: [ranking('D', [[1, [['M39', 10], ['M1', 6]]]])] });
  assert.deepEqual(codes(selected.films[0]), ['M39']);
  assert.deepEqual(selected.films[0].slots[0].candidates.map(item => item.code), ['M39']);
  const scene = planned({ materials: [wide, texture],
    scripts: [script('B', '淘宝信息流', [line(1, '同样的户型为什么更显大')])],
    rankings: [ranking('B', [[1, [['M1', 10]]]])] });
  assert.deepEqual(codes(scene.films[0]), ['M1']);
}

// 勾选生成时，不同稿的相同卖点允许在同样贴切的候选里用到较短的近景。
{
  const materials = [
    material('M1'), material('M2'),
    material('M24', { description: '靠垫皮面纹理特写' }),
    material('M25', { description: '坐垫皮面颗粒纹理特写', usableOutUs: 1_280_000 }),
    material('M58', { description: '镜头贴近皮沙发靠包，双手反复按压揉捏' }),
  ];
  const scripts = ['A', 'B'].map(id => script(id, '淘宝信息流', [line(1, '客厅'), line(2, '皮纹近看清晰')]));
  const result = planned({ scripts, materials, priorityFilmIds: ['A-1', 'B-1'],
    rankings: scripts.map((s, i) => ranking(s.id, [[1, [['M' + (i+1), 9]]],
      [2, [['M58', 10], ['M24', 9], ['M25', 9]]]])) });
  assert.deepEqual(result.films.map(f => f.slots[1].code), ['M24','M25']);
}

// XM1A 的特写也能被分进氛围开头。景别字段独立于用途，用老快照重新配镜也能识别。
{
  const close = material('M35', { fileName: '116_产品展示_特写_床头木纹.MP4',
    folders: ['atmosphere_opening', 'atmosphere_ending'] });
  const wideA = material('M48', { fileName: '3_空间展示_全_卧室.MP4' });
  const wideB = material('M182', { fileName: '8_空间体验_全景_整床.MP4' });
  assert.equal(parseMaterialFilename(wideA.fileName).wide, true);
  assert.equal(parseMaterialFilename('116_产品展示_特写_全实木.MP4').wide, false);
  const scripts = [script('床', '淘宝信息流', [line(0, '开头'), line(1, '木纹'), line(2, '结尾')])];
  const rankings = [ranking('床', [[0, [['M35', 10]]], [1, [['M35', 9]]], [2, [['M35', 10]]]])];
  const result = planned({ materials: [close, wideA, wideB], scripts, rankings });
  assert.deepEqual(codes(result.films[0]), ['M48', 'M35', 'M182']);
  const missing = planned({ materials: [close], scripts, rankings });
  assert.equal(missing.films.length, 0);
  assert.match(missing.skipped[0].reason, /缺少.*全景/);
}

// ---------- 1. 一批各出 1 份：全部满足，没有标记 ----------

{
  const materials = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'].map(code => material(code));
  const scripts = [
    script('A', '抖音', [line(0, '看这张沙发的靠背。', { paragraph: 'hook', sellingPointIds: ['sp1'] }), line(1, '点下方看看。', { paragraph: 'cta' })], 1, '模板甲'),
    script('B', '淘宝信息流', [line(0, '看扶手这一块。', { sellingPointIds: ['sp2'] }), line(1, '点下方看看。', { paragraph: 'cta' })], 1, '模板乙'),
  ];
  const rankings = [
    ranking('A', [[0, [['G1', 9], ['G2', 8], ['G3', 7]]], [1, [['G3', 9], ['G4', 8]]]]),
    ranking('B', [[0, [['G5', 9], ['G6', 8]]], [1, [['G6', 9], ['G4', 8]]]]),
  ];
  const result = planned({ materials, scripts, rankings });
  assert.equal(result.films.length, 2, '两条文案各出 1 份');
  assert.deepEqual(result.skipped, [], '没有少出');
  assert.equal(filmOf(result.films, 'A-1').formula, 'G1 G3', '编号公式按行顺序拼');
  assert.equal(filmOf(result.films, 'B-1').formula, 'G5 G6');
  assert.deepEqual(flags(filmOf(result.films, 'A-1')), [], '全部满足时没有红黄灰标记');
  assert.deepEqual(flags(filmOf(result.films, 'B-1')), []);
  assert.deepEqual(result.report.flagCounts, { red: 0, yellow: 0, gray: 0 });
  assert.equal(result.report.filmCount, 2);
  assert.equal(result.report.openingKinds, 2, '开场镜头两种');
  assert.equal(result.report.maxShotUses, 1, '每个镜头最多用 1 次');
  assert.equal(result.report.maxSharedNonVo, 0, '两条不同文案没有共用非口播镜头');
  assert.deepEqual(result.report.sharedNonVoDistribution.map(bucket => [bucket.shared, bucket.count]), [[0, 1], [1, 0], [2, 0], [3, 0]]);
  assert.equal(result.report.overlapWarnings.length, 0);
  assert.ok(result.report.overlapNotes.some(note => note.includes('配乐') && note.includes('封面') && note.includes('按 0')), '报告写明配乐和封面按 0 算');
  assert.ok(result.report.overlapNotes.some(note => note.includes('不等于平台查重结果')));
}

// ---------- 2. 同一文案出 3 份：贴合下降、超出前 K 个、放宽查重 ----------

{
  const materials = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'].map(code => material(code));
  const lines = ['看这个靠背的分段。', '坐上去软弹刚好。', '这一块用料扎实。', '扶手可以当枕头。', '点下方看看。'];
  const texts = lines.map((text, index) => line(index, text));
  const rankedCodes: Array<[string, number]> = [
    ['S1', 10], ['S2', 9], ['S3', 8], ['S4', 7], ['S5', 6], ['S6', 5.5], ['S7', 5.2],
  ];
  const rankings = [
    ranking('A', [
      [0, rankedCodes],
      [1, rankedCodes],
      [2, rankedCodes],
      [3, rankedCodes],
      [4, [['S1', 10], ['S2', 9], ['S3', 8], ['S4', 7], ['S5', 6]]],
    ]),
  ];
  const result = planned({ materials, scripts: [script('A', '抖音', texts, 3)], rankings });
  assert.equal(result.films.length, 3, '同一文案出 3 份');
  assert.deepEqual(result.skipped, []);
  const [first, second, third] = result.films;
  assert.deepEqual(codes(first), ['S1', 'S2', 'S3', 'S4', 'S5'], '第 1 份挑最贴的镜头');
  assert.deepEqual(codes(second), ['S2', 'S1', 'S6', 'S7', 'S3'], '第 2 份先换镜头，贴的用完了才往后找');
  assert.deepEqual(codes(third), ['S4', 'S5', 'S6', 'S7', 'S1'], '第 3 份继续轮转');
  assert.ok(first.avgFit! > second.avgFit!, '第 2 份平均贴合分比第 1 份低');
  assert.ok(second.avgFit! > third.avgFit!, '第 3 份平均贴合分比第 2 份低');
  for (const film of result.films) assert.equal(new Set(codes(film)).size, codes(film).length, '一条成片里同一个镜头不出现两次');

  const beyond = result.films.flatMap(film => film.slots).filter(slot => slot.pick === 'beyond');
  assert.ok(beyond.length >= 2, '出现「超出前 5 个」');
  assert.ok(beyond.every(slot => slot.flags.some(flag => flag.level === 'yellow' && flag.text.includes('超出前 5 个'))));
  const relaxed = result.films.flatMap(film => film.slots).filter(slot => slot.pick === 'relaxed');
  assert.ok(relaxed.length >= 1, '出现「放宽查重」');
  assert.ok(relaxed.every(slot => slot.flags.some(flag => flag.level === 'red' && flag.text.includes('放宽查重'))));
  const opening = result.films.map(film => film.slots[0].code);
  assert.equal(new Set(opening).size, opening.length, '开场镜头全批不重复');
  assert.ok(result.report.sameScriptViolations >= 1, '放宽查重时同文案的份会超过一半，报告里能看见');
}

// ---------- 3. 查重上限 0、1、2 ----------

{
  const materials = ['X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'X7'].map(code => material(code));
  const scripts = [
    script('A', '抖音', [line(0, '看这个靠背。'), line(1, '看这个座包。')]),
    script('B', '抖音', [line(0, '看这个扶手。'), line(1, '看这个框架。'), line(2, '点下方看看。', { paragraph: 'cta' })]),
  ];
  const rankings = [
    ranking('A', [[0, [['X1', 10], ['X3', 9]]], [1, [['X2', 10], ['X3', 9]]]]),
    ranking('B', [
      [0, [['X4', 10], ['X5', 9]]],
      [1, [['X1', 10], ['X2', 9], ['X6', 1]]],
      [2, [['X2', 10], ['X7', 1]]],
    ]),
  ];
  const at = (cap: number) => planned({ materials, scripts, rankings, options: { cap } });

  const zero = at(0);
  assert.deepEqual(codes(filmOf(zero.films, 'A-1')), ['X1', 'X2']);
  assert.deepEqual(codes(filmOf(zero.films, 'B-1')), ['X4', 'X6', 'X7'], '上限 0：不同文案完全不共用');
  assert.equal(zero.report.maxSharedNonVo, 0);
  assert.deepEqual(zero.report.sharedNonVoDistribution.map(bucket => bucket.count), [1, 0, 0, 0]);
  assert.equal(zero.report.capViolations, 0);

  const one = at(1);
  assert.deepEqual(codes(filmOf(one.films, 'B-1')), ['X4', 'X1', 'X7'], '上限 1：可以共用 1 个');
  assert.equal(one.report.maxSharedNonVo, 1);
  assert.deepEqual(one.report.sharedNonVoDistribution.map(bucket => bucket.count), [0, 1, 0, 0]);
  assert.equal(one.report.capViolations, 0);

  const two = at(2);
  assert.deepEqual(codes(filmOf(two.films, 'B-1')), ['X4', 'X1', 'X2'], '上限 2：可以共用 2 个');
  assert.equal(two.report.maxSharedNonVo, 2);
  assert.deepEqual(two.report.sharedNonVoDistribution.map(bucket => bucket.count), [0, 0, 1, 0]);
  assert.equal(two.report.capViolations, 0);
  assert.equal(filmOf(two.films, 'B-1').slots[2].pick, 'top');
  assert.equal(filmOf(one.films, 'B-1').slots[2].pick, 'weak', '上限 1 时只能退到不够贴的镜头');
}

// ---------- 4. 贴合度门槛 0%、50%、70% ----------

{
  const materials = ['T1', 'T2', 'T3'].map(code => material(code));
  const scripts = [script('A', '抖音', [line(0, '看这个靠背。')], 3)];
  const rankings = [ranking('A', [[0, [['T1', 10], ['T2', 6], ['T3', 4]]]])];
  const at = (minFitPct: number) => planned({ materials, scripts, rankings, options: { minFitPct } });

  const zero = at(0);
  assert.deepEqual(zero.films.map(codes), [['T1'], ['T2'], ['T3']], '门槛 0：前 3 个都算够贴');
  assert.equal(zero.films.flatMap(film => film.slots).filter(slot => slot.pick === 'weak').length, 0);

  const fifty = at(50);
  assert.deepEqual(fifty.films.map(codes), [['T1'], ['T2'], ['T3']]);
  assert.deepEqual(fifty.films[2].slots[0].flags.map(flag => [flag.level, flag.kind]), [['yellow', 'fit']], '门槛 50：4 分不够贴，标黄');
  assert.ok(fifty.films[2].slots[0].flags[0].text.includes('不够贴'));

  const seventy = at(70);
  assert.deepEqual(seventy.films.map(codes), [['T1'], ['T2'], ['T3']]);
  assert.equal(seventy.films[1].slots[0].pick, 'weak', '门槛 70：6 分不够贴');
  assert.equal(seventy.films[2].slots[0].pick, 'weak');
}

// ---------- 5. 平台标注过滤，题材只在别的平台 ----------

{
  const materials = [
    material('P1'),
    material('P2', { platforms: ['小红书'] }),
    material('P3', { platforms: ['抖音'] }),
  ];
  const scripts = [
    script('A', '抖音', [line(0, '看这个靠背。')]),
    script('B', '抖音', [line(0, '看这个宠物钩子。')]),
    script('C', '小红书', [line(0, '看这个宠物钩子。')]),
  ];
  const rankings = [
    ranking('A', [[0, [['P2', 10], ['P3', 9], ['P1', 8]]]]),
    ranking('B', [[0, [['P2', 10]]]]),
    ranking('C', [[0, [['P2', 10]]]]),
  ];
  const result = planned({ materials, scripts, rankings });
  assert.equal(filmOf(result.films, 'A-1').slots[0].code, 'P3', '只标了小红书的镜头不能在抖音用');
  assert.deepEqual(flags(filmOf(result.films, 'A-1')), [], '有能用的相关镜头就不报题材缺镜头');
  const blocked = filmOf(result.films, 'B-1').slots[0];
  assert.equal(blocked.code, 'P1', '题材只在别的平台时，用别的镜头顶上并标黄');
  assert.ok(blocked.flags.some(flag => flag.level === 'yellow' && flag.text.includes('只标了别的平台') && flag.text.includes('小红书')));
  assert.ok(blocked.flags.some(flag => flag.level === 'yellow' && flag.text.includes('AI 没排出')));
  assert.equal(filmOf(result.films, 'C-1').slots[0].code, 'P2', '小红书的文案可以用小红书镜头');
  for (const film of result.films) {
    for (const slot of film.slots) {
      assert.ok(slot.material.platforms.length === 0 || slot.material.platforms.includes(film.platform), '选中素材必须平台可用');
    }
  }
}

// ---------- 6. 口播版本选择、平台过滤、少出份数 ----------

{
  const voText = '养猫三年，我终于敢买真皮沙发了。';
  const materials = [
    voMaterial('VO1', voText, ['抖音']),
    voMaterial('VO2', voText, ['抖音']),
    voMaterial('VO3', voText, ['小红书']),
    voMaterial('VO4', voText, ['抖音']),
  ];
  const scripts = [script('A', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })], 3)];
  const rankings = [ranking('A', [[0, []]])];
  const result = planned({ materials, scripts, rankings });
  assert.deepEqual(result.films.map(codes), [['VO1'], ['VO2'], ['VO4']], '同一句台词按用得最少挑，且只用抖音能用的版本');
  assert.equal(filmOf(result.films, 'A-3').slots[0].pick, 'vo');
  assert.equal(filmOf(result.films, 'A-3').slots[0].score, null);
  assert.deepEqual(result.films.map(film => film.slots[0].code), ['VO1', 'VO2', 'VO4'], '开场口播文件不重复');

  // 抖音只有两个版本：第 3 份降级成普通配音行；连非口播镜头都没有时才少出。
  const limited = planned({
    materials: [voMaterial('VO1', voText, ['抖音']), voMaterial('VO2', voText, ['抖音']), voMaterial('VO3', voText, ['小红书'])],
    scripts,
    rankings,
  });
  assert.equal(limited.films.length, 2, '口播版本不够且没有非口播镜头可换，仍少出');
  assert.equal(limited.skipped.length, 1);
  assert.equal(limited.skipped[0].copy, 3);
  assert.ok(!limited.skipped[0].reason.includes('口播'), '降级后真正的缺口是非口播镜头，不能报误导性的口播错误');
}

{
  const phrase = '看看这张沙发。';
  const result = planned({
    materials: [material('P1'), voMaterial('VO1', phrase, ['小红书'])],
    scripts: [script('A', '淘宝信息流', [line(0, phrase)]), script('B', '小红书', [line(0, phrase)])],
    rankings: [ranking('A', [[0, [['P1', 10]]]]), ranking('B', [[0, []]])],
  });
  assert.deepEqual(result.films.map(codes), [['P1'], ['VO1']], '配音文案和其他平台台词相同时仍用本平台画面');
}

// ---------- 6.1 口播名额按「平台 × 素材编号」独立计数：跨平台各用 1 次，不误报开场重复 ----------

{
  const voText = '这句口播标了全平台，两个平台各能用一次。';
  const materials = [voMaterial('VO1', voText), material('G1'), material('G2')];
  const scripts = [
    script('A', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
    script('B', '小红书', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
  ];
  const rankings = [ranking('A', [[0, [['G1', 10]]]]), ranking('B', [[0, [['G2', 10]]]])];
  const result = planned({ materials, scripts, rankings });
  assert.deepEqual(result.films.map(codes), [['VO1'], ['VO1']],
    '同一个全平台口播编号在抖音和小红书各用 1 次，不互相占名额');
  assert.deepEqual(result.films.map(film => film.platform), ['抖音', '小红书']);
  assert.ok(result.films.every(film => film.slots[0]!.kind === 'vo'));
  assert.deepEqual(result.skipped, [], '跨平台复用同一个全平台口播不算超额');
  for (const film of result.films) assert.deepEqual(flags(film), [], '跨平台同时当首行不报开场重复');
  assert.deepEqual(result.report.flagCounts, { red: 0, yellow: 0, gray: 0 });
}

// ---------- 6.1b 手动指定/固定位置的口播占用与开场重复也按平台判断 ----------

{
  const voText = '手动指定也要按平台判断占用。';
  const materials = [voMaterial('VO1', voText), material('G1')];
  const rankings = [ranking('A', [[0, []]]), ranking('B', [[0, []]]), ranking('C', [[0, []]])];
  const crossPlatform = planned({
    materials,
    scripts: [
      script('A', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
      script('B', '小红书', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
    ],
    rankings,
    fixedPicks: [{ scriptId: 'B', copy: 1, lineIndex: 0, code: 'VO1' }],
  });
  assert.deepEqual(codes(filmOf(crossPlatform.films, 'B-1')), ['VO1'], '跨平台固定沿用同一个全平台口播是合法的');
  assert.deepEqual(flags(filmOf(crossPlatform.films, 'B-1')), [], '跨平台不误报口播占用和开场重复');

  const samePlatform = planned({
    materials,
    scripts: [
      script('A', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
      script('C', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
    ],
    rankings,
    fixedPicks: [{ scriptId: 'C', copy: 1, lineIndex: 0, code: 'VO1' }],
  });
  const fixedSamePlatform = filmOf(samePlatform.films, 'C-1').slots[0]!;
  assert.ok(fixedSamePlatform.flags.some(flag => flag.level === 'red' && flag.kind === 'dup'
    && flag.text.includes('这个平台的别的成片')), '同平台重复占用同一个口播文件要标红');
  assert.ok(fixedSamePlatform.flags.some(flag => flag.level === 'red' && flag.kind === 'dup'
    && flag.text.includes('开场镜头和这个平台的别的成片重复')), '同平台口播开场重复要标红');
}

// ---------- 6.2 同平台名额用完后，后续同台词行降级成普通非口播行，不少出也不报错 ----------

{
  const voText = '这句口播在同平台只能用一次。';
  const materials = [voMaterial('VO1', voText, ['抖音']), material('G1'), material('G2')];
  const scripts = [
    script('A', '抖音', [line(0, '看这个靠背。'), line(1, voText, { paragraph: 'hook', isVoiceOver: true })]),
    script('B', '抖音', [line(0, '看这个座包。'), line(1, voText, { paragraph: 'hook', isVoiceOver: true })]),
  ];
  const rankings = [
    ranking('A', [[0, [['G1', 10]]], [1, []]]),
    ranking('B', [[0, [['G2', 10]]], [1, []]]),
  ];
  const result = planned({ materials, scripts, rankings });
  assert.deepEqual(result.skipped, [], '同平台口播名额用完不再少出，整批照常排出来');
  const [first, second] = result.films;
  assert.deepEqual(codes(first!), ['G1', 'VO1'], '第 1 条用掉这个平台的口播名额');
  assert.deepEqual(codes(second!), ['G2', 'G1'], '第 2 条降级成普通非口播镜头');
  assert.equal(second!.slots[1]!.kind, 'shot', '降级行的槽位类型是普通镜头');
  assert.equal(second!.formula, 'G2 G1');
  assert.ok(!second!.formula.includes('VO1'), '降级的编号公式里不能出现该口播编号');
  const degrade = second!.slots[1]!.flags.find(flag => flag.level === 'yellow' && flag.text.includes('口播台词'));
  assert.ok(degrade, '降级要推一条黄标');
  assert.equal(degrade!.kind, 'rule');
  assert.equal(degrade!.text,
    '第 2 行口播台词「这句口播在同平台只能用一次。」：这个平台的口播名额已用完，已改为普通配音与非口播镜头');
  assert.equal(result.report.flagCounts.red, 0, '降级只标黄，不产生红标');
}

// ---------- 6.3 同编号多份文件只算 1 个名额 ----------

{
  const voText = '同编号两份文件也只算一个名额。';
  const duplicated = voMaterial('VO1', voText, ['抖音']);
  const materials = [
    { ...duplicated, assetId: 'asset-VO1-b', contentFingerprint: 'fp-VO1-b' },
    duplicated,
    material('G1'),
  ];
  const scripts = [
    script('A', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
    script('B', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
  ];
  const rankings = [ranking('A', [[0, []]]), ranking('B', [[0, [['G1', 10]]]])];
  const result = planned({ materials, scripts, rankings });
  assert.deepEqual(result.films.map(codes), [['VO1'], ['G1']], '同编号两份文件合并成 1 个名额，第 2 条降级');
  assert.deepEqual(result.skipped, []);
}

// ---------- 6.4 本平台根本没有这句台词的口播镜头：同样降级，黄标写「没有能用的口播镜头」 ----------

{
  const voText = '这句口播只有小红书拍过。';
  const materials = [voMaterial('VO1', voText, ['小红书']), material('G1')];
  const scripts = [script('A', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })])];
  const rankings = [ranking('A', [[0, [['G1', 10]]]])];
  const result = planned({ materials, scripts, rankings });
  assert.deepEqual(result.skipped, [], '没有口播镜头也不阻断');
  assert.equal(result.films[0]!.slots[0]!.kind, 'shot');
  assert.equal(result.films[0]!.formula, 'G1');
  assert.ok(result.films[0]!.slots[0]!.flags.some(flag => flag.level === 'yellow' && flag.kind === 'rule'
    && flag.text === `第 1 行口播台词「${voText}」：这个平台没有能用的口播镜头，已改为普通配音与非口播镜头`),
  '黄标要写明本平台没有能用的口播镜头');
}

// ---------- 6.5 降级后连非口播镜头都没有，才按缺非口播镜头少出 ----------

{
  const voA = '第一句口播有镜头。';
  const voB = '第二句口播这个平台没有镜头。';
  const materials = [voMaterial('VO1', voA, ['抖音'])];
  const scripts = [script('A', '抖音', [line(0, voA, { isVoiceOver: true }), line(1, voB, { isVoiceOver: true })])];
  const rankings = [ranking('A', [[0, []], [1, []]])];
  const result = planned({ materials, scripts, rankings });
  assert.equal(result.films.length, 0, '降级后没有非口播镜头可用，才少出');
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0]!.reason, /第 2 行没有能用的镜头/);
  assert.ok(!result.skipped[0]!.reason.includes('口播'), '真正缺的是非口播镜头，不能报误导性的口播错误');
}

// 两份都降级后各有两个非口播镜头，可以共用其中一个。
{
  const voText = '这是一句拍好的口播。';
  const result = planned({
    materials: [voMaterial('VO1', voText), material('G1'), material('G2'), material('G3')],
    scripts: [script('first', '抖音', [line(0, voText)]),
      script('copies', '抖音', [line(0, voText), line(1, '结尾')], 2)],
    rankings: [ranking('copies', [[0, [['G1', 9], ['G2', 9]]], [1, [['G3', 10]]]])],
  });
  assert.equal(result.films.length, 3);
  assert.deepEqual(codes(result.films[2]!), ['G2', 'G3']);
  assert.ok(!flags(result.films[2]!).some(flag => flag.kind === 'dup'), '降级行要计入非口播镜头的共用上限');
}

// 同编号的两个文件分别限平台，只有另一平台的文件说了目标台词。
{
  const result = planned({
    materials: [voMaterial('VO1', '抖音台词', ['抖音']),
      { ...voMaterial('VO1', '淘宝台词', ['淘宝信息流']), assetId: 'other-file' }, material('G1')],
    scripts: [script('legacy', '抖音', [line(0, '淘宝台词', { isVoiceOver: true })])], rankings: [],
  });
  assert.equal(result.films[0]!.formula, 'G1');
  assert.match(flags(result.films[0]!).map(flag => flag.text).join(), /这个平台没有能用的口播镜头/);
}

// ---------- 6.6 勾选优先：priorityFilmIds 先处理，输出仍按原文案序号稳定排序 ----------

{
  const voText = '勾选的脚本先拿这句口播。';
  const materials = [voMaterial('VO1', voText, ['抖音']), material('G1'), material('G2')];
  const scripts = [
    script('copy-1', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
    script('copy-2', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
  ];
  const rankings = [ranking('copy-1', [[0, []]]), ranking('copy-2', [[0, []]])];
  const result = planned({ materials, scripts, rankings, priorityFilmIds: ['copy-2-1'] });
  assert.deepEqual(result.films.map(film => film.id), ['copy-1-1', 'copy-2-1'], '输出仍按原文案序号与份次稳定排序');
  assert.equal(result.films[1]!.slots[0]!.kind, 'vo');
  assert.equal(result.films[1]!.slots[0]!.code, 'VO1', '勾选的脚本优先拿到口播名额');
  assert.equal(result.films[1]!.formula, 'VO1');
  assert.equal(result.films[0]!.slots[0]!.kind, 'shot', '没勾选的脚本降级成普通镜头');
  assert.ok(!result.films[0]!.formula.includes('VO1'));

  const noPriority = planned({ materials, scripts, rankings });
  assert.equal(noPriority.films[0]!.slots[0]!.code, 'VO1', '不传优先级时仍按原文案序号先到先得');
}

// ---------- 7. 开场镜头全批不重复；开场用完就少出一份 ----------

{
  const materials = ['O1', 'O2'].map(code => material(code));
  const scripts = [script('A', '抖音', [line(0, '看这个靠背。')]), script('B', '抖音', [line(0, '看这个座包。')])];
  const rankings = [ranking('A', [[0, [['O1', 10], ['O2', 9]]]]), ranking('B', [[0, [['O1', 10], ['O2', 9]]]])];
  const result = planned({ materials, scripts, rankings });
  assert.deepEqual(result.films.map(codes), [['O1'], ['O2']], '开场被占时挑没当开场的那一个');
  assert.equal(new Set(result.films.map(film => film.slots[0].code)).size, 2, '开场镜头不重复');

  const onlyOne = planned({
    materials: [material('O1')],
    scripts: [script('C', '抖音', [line(0, '看这个靠背。')], 2)],
    rankings: [ranking('C', [[0, [['O1', 10]]]])],
  });
  assert.equal(onlyOne.films.length, 1, '开场镜头不够，第 2 份少出');
  assert.equal(onlyOne.skipped.length, 1);
  assert.equal(onlyOne.skipped[0].copy, 2);
  assert.ok(onlyOne.skipped[0].reason.includes('开场'), '写明是开场镜头用完');
}

// ---------- 8. 一条成片里同一个镜头不出现两次 ----------

{
  const materials = ['R1', 'R2', 'R3', 'R4'].map(code => material(code));
  const scripts = [
    script('A', '抖音', [line(0, '看这个靠背。'), line(1, '再看这个座包。')]),
    script('B', '抖音', [line(0, '看这个扶手。'), line(1, '再看这个框架。')]),
  ];
  const rankings = [
    ranking('A', [[0, [['R1', 10]]], [1, [['R1', 10], ['R2', 9]]]]),
    ranking('B', [[0, [['R3', 10]]], [1, [['R3', 10], ['R4', 9]]]]),
  ];
  const result = planned({ materials, scripts, rankings });
  assert.deepEqual(codes(filmOf(result.films, 'A-1')), ['R1', 'R2'], '同一镜头在一条里用过了就换下一个候选');
  assert.deepEqual(codes(filmOf(result.films, 'B-1')), ['R3', 'R4']);
  for (const film of result.films) assert.equal(new Set(codes(film)).size, codes(film).length);
}

// ---------- 9. 最后一行优先全景展示、全景体验 ----------

{
  const materials = [
    material('N1'),
    material('N2'),
    material('N3'),
    material('W1', { wide: true }),
    material('P9', { wideExperience: true }),
  ];
  const scripts = [
    script('A', '抖音', [line(0, '看这个靠背。'), line(1, '点下方看看。', { paragraph: 'cta' })]),
    script('B', '抖音', [line(0, '看这个座包。'), line(1, '点下方看看。', { paragraph: 'cta' })]),
    script('C', '抖音', [line(0, '看这个框架。'), line(1, '点下方看看。', { paragraph: 'cta' })]),
  ];
  const rankings = [
    ranking('A', [[0, [['N1', 10], ['N2', 9]]], [1, [['N1', 10], ['W1', 9]]]]),
    ranking('B', [[0, [['N2', 10], ['N1', 9]]], [1, [['N1', 10], ['P9', 9]]]]),
    ranking('C', [[0, [['N3', 10]]], [1, [['N2', 10], ['N1', 9]]]]),
  ];
  const result = planned({ materials, scripts, rankings });
  assert.equal(filmOf(result.films, 'A-1').slots[1].code, 'W1', '最后一行优先全景展示');
  assert.equal(filmOf(result.films, 'B-1').slots[1].code, 'P9', '最后一行优先全景体验');
  assert.equal(filmOf(result.films, 'C-1').slots[0].code, 'N3');
  assert.equal(filmOf(result.films, 'C-1').slots[1].code, 'N2', '没有全景镜头就按普通规矩挑');
}

// ---------- 9.1 首镜优先开头用途，最后一行优先结尾用途；用途只是够贴候选之间的偏好 ----------
{
  const materials = [
    material('N1'),
    material('O1', { folders: ['atmosphere_opening'] }),
    material('E1', { folders: ['promo_ending'] }),
    material('D1', { folders: ['hook_opening', 'atmosphere_ending'] }),
  ];
  const scripts = [script('A', '抖音', [line(0, '看这个开场。'), line(1, '点下方看看。', { paragraph: 'cta' })])];
  const rankings = [ranking('A', [
    [0, [['N1', 10], ['E1', 9.5], ['O1', 9], ['D1', 8]]],
    [1, [['N1', 10], ['E1', 9.5], ['O1', 9], ['D1', 8]]],
  ])];
  const result = planned({ materials, scripts, rankings });
  const film = filmOf(result.films, 'A-1');
  assert.deepEqual(codes(film), ['O1', 'E1'], '首镜优先开头用途，最后一行优先结尾用途，不只看贴合分');
  assert.deepEqual(film.slots[0].candidates.map(candidate => candidate.code), ['N1', 'E1', 'O1', 'D1'],
    '用途不改变 AI 候选，只改变纯计算选择');
  for (const slot of film.slots) {
    assert.equal(new Set(slot.candidates.map(candidate => candidate.code)).size, slot.candidates.length,
      '多用途素材不会在候选里重复出现');
  }

  // 没有位置匹配时仍按原来的贴合分与使用次数挑；仅结尾用途的不是开头偏好。
  const noOpening = planned({
    materials: [material('N2'), material('E2', { folders: ['atmosphere_ending'] })],
    scripts: [script('B', '抖音', [line(0, '看这个开场。')])],
    rankings: [ranking('B', [[0, [['E2', 10], ['N2', 9]]]])],
  });
  assert.deepEqual(codes(filmOf(noOpening.films, 'B-1')), ['E2'], '没有开头用途时沿用原来的贴合排序');

  // 够贴的门槛不能被用途偏好绕过：不够贴的开头用途素材仍然不选。
  const notFitting = planned({
    materials: [material('N3'), material('O3', { folders: ['atmosphere_opening'] })],
    scripts: [script('C', '抖音', [line(0, '看这个开场。')])],
    rankings: [ranking('C', [[0, [['N3', 10], ['O3', 4]]]])],
  });
  assert.deepEqual(codes(filmOf(notFitting.films, 'C-1')), ['N3'], '匹配候选不够贴时沿用现有 chain');

  // 连相关候选都没有时，兜底也按同一位置语义优先，但不强配。
  const fallback = planned({
    materials: [material('N4'), material('O4', { folders: ['atmosphere_opening'] }),
      material('E4', { folders: ['atmosphere_ending'] }), material('W4', { wide: true })],
    scripts: [script('D', '抖音', [line(0, '看这个开场。'), line(1, '点下方看看。', { paragraph: 'cta' })])],
    rankings: [ranking('D', [[0, []], [1, []]])],
  });
  const fallbackFilm = filmOf(fallback.films, 'D-1');
  assert.equal(fallbackFilm.slots[0].code, 'O4', '兜底时首镜优先开头用途');
  assert.equal(fallbackFilm.slots[1].code, 'E4', '兜底时最后一行优先结尾用途，不先挑全景');
  assert.equal(fallbackFilm.slots[0].pick, 'fallback');
}

// ---------- 9.2 双用途素材：两边都能参与，但只形成一条候选，不增加权重，也不在同一成片重复 ----------
{
  const materials = [
    material('D1', { folders: ['atmosphere_opening', 'atmosphere_ending'] }),
    material('N1'),
    material('N2'),
  ];
  const dualAtOpening = planned({
    materials,
    scripts: [script('A', '抖音', [line(0, '看这个开场。')])],
    rankings: [ranking('A', [[0, [['D1', 10], ['N1', 9]]]])],
  });
  assert.deepEqual(codes(filmOf(dualAtOpening.films, 'A-1')), ['D1'], '双用途素材可以当首镜');
  assert.deepEqual(filmOf(dualAtOpening.films, 'A-1').slots[0].candidates.map(candidate => candidate.code), ['D1', 'N1'],
    '双用途只形成一条候选');
  assert.deepEqual(dualAtOpening.report.shotUsage.find(item => item.code === 'D1'), { code: 'D1', uses: 1 },
    '多用途不增加使用计数或权重');

  const dualAtEnding = planned({
    materials,
    scripts: [script('B', '抖音', [line(0, '看这个靠背。'), line(1, '点下方看看。', { paragraph: 'cta' })])],
    rankings: [ranking('B', [[0, [['N1', 10]]], [1, [['N2', 10], ['D1', 9]]]])],
  });
  assert.deepEqual(codes(filmOf(dualAtEnding.films, 'B-1')), ['N1', 'D1'], '双用途素材可以当结尾镜头');

  const sameFilm = planned({
    materials,
    scripts: [script('C', '抖音', [line(0, '看这个靠背。'), line(1, '点下方看看。', { paragraph: 'cta' })])],
    rankings: [ranking('C', [[0, [['D1', 10], ['N1', 9]]], [1, [['D1', 10], ['N2', 9]]]])],
  });
  assert.deepEqual(codes(filmOf(sameFilm.films, 'C-1')), ['D1', 'N2'], '同一成片不因两个用途重复使用同一素材');
}

// ---------- 9.3 仅全景仍是结尾适配事实，但不能越过结尾用途偏好 ----------
{
  const wideOnly = planned({
    materials: [material('N1'), material('W1', { wide: true })],
    scripts: [script('A', '抖音', [line(0, '看这个靠背。'), line(1, '点下方看看。', { paragraph: 'cta' })])],
    rankings: [ranking('A', [[0, [['N1', 10]]], [1, [['N1', 10], ['W1', 9]]]])],
  });
  assert.deepEqual(codes(filmOf(wideOnly.films, 'A-1')), ['N1', 'W1'], '没有结尾用途时仍优先全景展示');

  const endingBeatsWide = planned({
    materials: [
      material('N2'),
      material('W2', { wide: true }),
      material('E2', { folders: ['atmosphere_ending'] }),
      material('X1'),
    ],
    scripts: [script('B', '抖音', [line(0, '看这个靠背。'), line(1, '点下方看看。', { paragraph: 'cta' })])],
    rankings: [ranking('B', [[0, [['X1', 10], ['N2', 9]]], [1, [['W2', 10], ['E2', 8]]]])],
  });
  assert.deepEqual(codes(filmOf(endingBeatsWide.films, 'B-1')), ['X1', 'E2'], '仅因是全景不能越过结尾用途偏好');
}

// ---------- 9.4 平台标注和开场不重复仍是硬条件，用途偏好不能覆盖 ----------
{
  const platform = planned({
    materials: [
      material('N1'),
      material('N2'),
      material('O1', { platforms: ['小红书'], folders: ['atmosphere_opening'] }),
      material('E1', { platforms: ['小红书'], folders: ['promo_ending'] }),
    ],
    scripts: [script('A', '抖音', [line(0, '看这个开场。'), line(1, '点下方看看。', { paragraph: 'cta' })])],
    rankings: [ranking('A', [[0, [['O1', 10], ['N1', 9]]], [1, [['E1', 10], ['N2', 9]]]])],
  });
  const film = filmOf(platform.films, 'A-1');
  assert.deepEqual(codes(film), ['N1', 'N2'], '平台不符的用途偏好不能用');
  for (const slot of film.slots) {
    assert.ok(slot.material.platforms.length === 0 || slot.material.platforms.includes(film.platform));
  }

  const openings = planned({
    materials: [material('O1', { folders: ['atmosphere_opening'] }), material('N1'), material('N2')],
    scripts: [script('B', '抖音', [line(0, '看这个开场。')]), script('C', '抖音', [line(0, '看这个开场。')])],
    rankings: [
      ranking('B', [[0, [['N1', 10], ['O1', 9]]]]),
      ranking('C', [[0, [['N2', 10], ['O1', 9]]]]),
    ],
  });
  assert.deepEqual(openings.films.map(film => film.slots[0].code), ['O1', 'N2'], '开场用途优先，但开场全批不重复仍然生效');

  const dedupe = planned({
    materials: [
      material('E1', { folders: ['atmosphere_ending'] }),
      material('A1'), material('A2'), material('B1'), material('B2'),
    ],
    scripts: [
      script('D', '抖音', [line(0, '看这个靠背。'), line(1, '点下方看看。', { paragraph: 'cta' })]),
      script('E', '抖音', [line(0, '看这个座包。'), line(1, '点下方看看。', { paragraph: 'cta' })]),
    ],
    rankings: [
      ranking('D', [[0, [['A1', 10]]], [1, [['E1', 10], ['A2', 9]]]]),
      ranking('E', [[0, [['B1', 10]]], [1, [['E1', 10], ['B2', 9]]]]),
    ],
    options: { cap: 0 },
  });
  assert.deepEqual(codes(filmOf(dedupe.films, 'D-1')), ['A1', 'E1']);
  assert.deepEqual(codes(filmOf(dedupe.films, 'E-1')), ['B1', 'B2'], '结尾用途候选违反查重时沿用原兜底，不硬配');
  assert.equal(dedupe.report.shotUsage.find(item => item.code === 'E1')?.uses, 1);
}

// ---------- 9.5 口播首行完全不变：真实口播资料优先，用途不制造口播 ----------
{
  const voText = '真实口播这一句。';
  const materials = [
    voMaterial('VO1', voText, ['抖音']),
    material('G1', { folders: ['hook_opening', 'atmosphere_opening'] }),
  ];
  const result = planned({
    materials,
    scripts: [script('A', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })])],
    rankings: [ranking('A', [[0, [['G1', 10]]]])],
  });
  assert.deepEqual(codes(filmOf(result.films, 'A-1')), ['VO1'], '口播首行仍按真实口播资料选');
  assert.equal(filmOf(result.films, 'A-1').slots[0].pick, 'vo');
}

// ---------- 10. 会插补镜：配音估算比有效片段长 0.5 秒以上 ----------

{
  const text = '这一句文案刚好二十个字用来估配音';
  const materials = [
    material('F1', { usableInUs: 0, usableOutUs: 2_000_000 }),
    material('F2', { usableInUs: 0, usableOutUs: 10_000_000 }),
  ];
  const scripts = [script('A', '抖音', [line(0, text)]), script('B', '抖音', [line(0, text)])];
  const rankings = [ranking('A', [[0, [['F1', 10]]]]), ranking('B', [[0, [['F2', 10]]]])];
  const result = planned({ materials, scripts, rankings });
  const short = filmOf(result.films, 'A-1').slots[0];
  assert.equal(short.estimatedSeconds, 3.9, '每秒 4.1 字估算配音');
  assert.ok(short.flags.some(flag => flag.level === 'gray' && flag.kind === 'filler' && flag.text.includes('会插补镜')));
  assert.deepEqual(flags(filmOf(result.films, 'B-1')), [], '配音比片段短就不标');
}

// ---------- 11. 手动换镜头：标出违规，但不连累后面的行 ----------

{
  const materials = ['X1', 'X2', 'X3', 'X4', 'X5', 'X6'].map(code => material(code));
  const scripts = [
    script('A', '抖音', [line(0, '看这个靠背。'), line(1, '看这个座包。'), line(2, '点下方看看。', { paragraph: 'cta' })]),
    script('B', '抖音', [line(0, '看这个扶手。'), line(1, '看这个框架。'), line(2, '点下方看看。', { paragraph: 'cta' })]),
  ];
  const rankings = [
    ranking('A', [[0, [['X1', 10], ['X2', 9]]], [1, [['X2', 9], ['X3', 8]]], [2, [['X3', 8], ['X1', 7]]]]),
    ranking('B', [[0, [['X4', 10], ['X5', 9]]], [1, [['X5', 9], ['X6', 8]]], [2, [['X2', 10], ['X5', 9]]]]),
  ];
  const overrides = [{ scriptId: 'B', copy: 1, lineIndex: 1, code: 'X1' }];
  const result = planned({ materials, scripts, rankings, overrides, options: { cap: 0 } });
  assert.deepEqual(codes(filmOf(result.films, 'A-1')), ['X1', 'X2', 'X3'], '没被改的文案不受影响');
  const b = filmOf(result.films, 'B-1');
  assert.deepEqual(codes(b), ['X4', 'X1', 'X5'], '手动换的镜头照用');
  const manual = b.slots[1];
  assert.equal(manual.pick, 'manual');
  assert.ok(manual.flags.some(flag => flag.level === 'gray' && flag.text.includes('手动指定')));
  assert.ok(manual.flags.some(flag => flag.level === 'red' && flag.text.includes('共用超过上限')), '手动换镜头造成违规要标红');
  assert.equal(b.slots[2].pick, 'top', '前面已经超了，不连累后面的行');
  assert.ok(!b.slots[2].flags.some(flag => flag.level === 'red'), '后面的行没有红色标记');
  assert.equal(result.report.capViolations, 1, '报告里能看见这一对超过上限');

  // 手动换成只标了别的平台的镜头：照用，但标红写明违反平台标注。
  const platformOverride = planned({
    materials: [...materials, material('X7', { platforms: ['小红书'] })],
    scripts,
    rankings,
    overrides: [{ scriptId: 'B', copy: 1, lineIndex: 2, code: 'X7' }],
    options: { cap: 0 },
  });
  const slot = filmOf(platformOverride.films, 'B-1').slots[2];
  assert.equal(slot.code, 'X7');
  assert.equal(slot.score, null, '手动换的镜头不在 AI 排序里，分数留空');
  assert.equal(slot.rank, null);
  assert.ok(slot.flags.some(flag => flag.level === 'red' && flag.text.includes('平台标注') && flag.text.includes('小红书')));
}

// ---------- 11.5 固定位置（fixedPicks）：重配一行时其他行照用原镜头，但不当手动换镜头 ----------

{
  const materials = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7'].map(code => material(code));
  const scripts = [
    script('A', '抖音', [line(0, '看这个靠背。'), line(1, '看这个座包。')]),
    script('B', '抖音', [line(0, '看这个扶手。'), line(1, '点下方看看。', { paragraph: 'cta' })]),
  ];
  const rankings = [
    ranking('A', [[0, [['F1', 10], ['F2', 9]]], [1, [['F2', 9], ['F3', 8]]]]),
    ranking('B', [[0, [['F3', 10], ['F4', 9]]], [1, [['F4', 9], ['F5', 8]]]]),
  ];
  const first = planned({ materials, scripts, rankings });
  assert.deepEqual(first.films.map(codes), [['F1', 'F2'], ['F3', 'F4']]);
  // 模拟「只重配 A 第 2 行」：其他位置固定沿用原镜头。
  const fixedPicks = first.films.flatMap(film => film.slots
    .filter(slot => !(film.scriptId === 'A' && slot.index === 1))
    .map(slot => ({ scriptId: film.scriptId, copy: film.copy, lineIndex: slot.index, code: slot.code })));
  const rerankedRankings = [
    ranking('A', [[0, [['F1', 10], ['F2', 9]]], [1, [['F6', 10], ['F7', 9]]]]),
    rankings[1]!,
  ];
  const second = planned({ materials, scripts, rankings: rerankedRankings, fixedPicks });
  assert.deepEqual(second.films.map(codes), [['F1', 'F6'], ['F3', 'F4']], '只有重配的那一行换镜头，其他行固定不动');
  const fixedSlots = second.films.flatMap(film => film.slots).filter(slot => slot.pick === 'fixed');
  assert.deepEqual(fixedSlots.map(slot => slot.code), ['F1', 'F3', 'F4'], '固定位置用 fixed 原因，不叫手动');
  assert.equal(second.films.flatMap(film => film.slots).filter(slot => slot.pick === 'manual').length, 0);
  assert.equal(second.films.flatMap(film => film.slots)
    .filter(slot => slot.flags.some(flag => flag.text.includes('手动指定'))).length, 0, '固定位置不加「手动指定」灰标');
  assert.deepEqual(second.report.flagCounts, { red: 0, yellow: 0, gray: 0 }, '重配一行不污染三档标记');
  // 对照：真正的手动换镜头仍然有灰标和「手动指定」。
  const manual = planned({ materials, scripts, rankings,
    overrides: [{ scriptId: 'A', copy: 1, lineIndex: 1, code: 'F5' }] });
  assert.equal(manual.films[0]!.slots[1]!.pick, 'manual');
  assert.ok(manual.films[0]!.slots[1]!.flags.some(flag => flag.level === 'gray' && flag.text === '手动指定'));
}

// ---------- 12. 文案检查接入配镜：数字、要你定、勾掉的卖点 ----------

{
  const voText = '真皮沙发难打理？那是十年前的事了。';
  const materials = [material('I1'), material('I2'), voMaterial('VO5', voText, ['抖音'])];
  const scripts = [
    script('A', '抖音', [line(0, '靠背比常规高9厘米。', { sellingPointIds: ['sp1'] })]),
    script('B', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
    script('C', '抖音', [line(0, '扶手加高到71厘米。', { sellingPointIds: ['sp4'] })]),
  ];
  const rankings = [ranking('A', [[0, [['I1', 10]]]]), ranking('B', [[0, []]]), ranking('C', [[0, [['I2', 10]]]])];
  const voNotes = [{ line: voText, text: '台词暗示好打理，详情页没写，你来定用不用' }];
  const result = planned({ materials, scripts, rankings, voNotes });
  const a = filmOf(result.films, 'A-1').slots[0];
  assert.ok(a.flags.some(flag => flag.level === 'red' && flag.kind === 'basis' && flag.text.includes('数字「9」')), '找不到的数字标红');
  const b = filmOf(result.films, 'B-1').slots[0];
  assert.ok(b.flags.some(flag => flag.level === 'yellow' && flag.kind === 'decide' && flag.text.includes('台词暗示好打理')), '口播要你定标黄');
  const c = filmOf(result.films, 'C-1').slots[0];
  assert.ok(c.flags.some(flag => flag.level === 'red' && flag.text.includes('要重写')), '引用的卖点被勾掉要标红');
  assert.ok(!c.flags.some(flag => flag.text.includes('数字「71」')), '要重写时不再逐个报数字');
}

// ---------- 13. 重合度报告：70% 以上提醒，配乐和封面按 0 算 ----------

{
  const voText = '买沙发之前先看这一条。';
  const materials = [
    voMaterial('VO1', voText, ['抖音']),
    voMaterial('VO2', voText, ['抖音']),
    ...['X1', 'X2', 'X3', 'X4'].map(code => material(code)),
  ];
  const voLine = line(0, voText, { paragraph: 'hook', isVoiceOver: true });
  const shotLines = ['看这个靠背。', '看这个座包。', '看这个扶手。', '点下方看看。'].map((text, index) => line(index + 1, text));
  const scripts = [script('A', '抖音', [voLine, ...shotLines]), script('B', '抖音', [voLine, ...shotLines])];
  const sharedRanking: Array<[string, number]> = [['X1', 10], ['X2', 9], ['X3', 8], ['X4', 7]];
  const rankings = [
    ranking('A', [[1, sharedRanking], [2, sharedRanking], [3, sharedRanking], [4, sharedRanking]]),
    ranking('B', [[1, sharedRanking], [2, sharedRanking], [3, sharedRanking], [4, sharedRanking]]),
  ];
  const result = planned({ materials, scripts, rankings, options: { cap: 0 } });
  assert.deepEqual(result.films.map(codes), [
    ['VO1', 'X1', 'X2', 'X3', 'X4'],
    ['VO2', 'X1', 'X2', 'X3', 'X4'],
  ], '两条成片只有口播版本不同，其余镜头相同');
  assert.equal(result.report.maxSharedNonVo, 4, '报告能看见最多共用 4 个非口播镜头');
  assert.deepEqual(result.report.sharedNonVoDistribution.map(bucket => [bucket.shared, bucket.count]), [[0, 0], [1, 0], [2, 0], [3, 1]]);
  assert.equal(result.report.capViolations, 1, '上限 0 却共用了 4 个，报告里要能看见');
  assert.equal(result.report.closestPairs[0]!.overlapPct, 72, '重合度 = 素材重合 70% + 顺序 20%');
  assert.equal(result.report.closestPairs[0]!.sameScript, false);
  assert.equal(result.report.overlapWarnings.length, 1, '70% 以上要提醒');
  assert.ok(result.report.overlapWarnings[0]!.includes('70%'));
  assert.ok(result.report.overlapWarnings[0]!.includes('不等于平台查重结果'));
  assert.ok(result.report.overlapNotes.some(note => note.includes('配乐') && note.includes('封面') && note.includes('按 0 算')));
}

// ---------- 14. 随机一批：逐条检查五条硬规矩 ----------

{
  // 固定种子的随机数（mulberry32），每次跑出来的数据一样。
  let seed = 20261109;
  const random = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const shuffled = <T>(list: readonly T[]): T[] => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [copy[i], copy[j]] = [copy[j]!, copy[i]!];
    }
    return copy;
  };

  const materials: ViralMaterialItem[] = Array.from({ length: 40 }, (_, index) => {
    const code = `M${index + 1}`;
    // 每 7 个里有 1 个只标了小红书，用来验证平台过滤。
    return material(code, index % 7 === 0 ? { platforms: ['小红书'] } : {});
  });
  const allCodes = materials.map(item => item.logicalCode);
  const scripts: ViralScriptDraft[] = [];
  const rankings: ViralScriptRanking[] = [];
  const copiesList = [2, 1, 2];
  copiesList.forEach((copies, scriptIndex) => {
    const id = String.fromCharCode(65 + scriptIndex);
    const lineCount = 2 + Math.floor(random() * 2);
    const scriptLines = Array.from({ length: lineCount }, (_, lineIndex) => line(lineIndex, pick(['看这个靠背。', '看这个座包。', '这一块用料扎实。', '点下方看看。'])));
    scripts.push(script(id, '抖音', scriptLines, copies));
    const lineRankings: Array<[number, Array<[string, number]>]> = [];
    for (let lineIndex = 0; lineIndex < scriptLines.length; lineIndex += 1) {
      const candidates = shuffled(allCodes).slice(0, 8);
      lineRankings.push([lineIndex, candidates.map((code, rankIndex): [string, number] => [code, 10 - rankIndex])]);
    }
    rankings.push(ranking(id, lineRankings));
  });
  const result = planned({ materials, scripts, rankings, options: { cap: 1 } });
  assert.equal(result.skipped.length, 0, `随机一批不该少出：${result.skipped.map(item => item.reason).join('；')}`);

  const nonVoOf = (film: ViralPlannedFilm) => new Set(film.slots.filter(slot => slot.kind === 'shot').map(slot => slot.code));
  for (const film of result.films) {
    // 规矩 5：一条成片里同一个镜头不出现两次。
    assert.equal(new Set(codes(film)).size, codes(film).length, `${film.id} 有重复镜头`);
    // 规矩 4：平台标注。
    for (const slot of film.slots) {
      assert.ok(slot.material.platforms.length === 0 || slot.material.platforms.includes(film.platform), `${film.id} 用了别的平台的镜头`);
    }
    assert.equal(film.formula, codes(film).join(' '), '编号公式和每行选择一致');
  }
  // 规矩 3：开场镜头全批不重复。
  const openings = result.films.map(film => film.slots[0].code);
  assert.equal(new Set(openings).size, openings.length, '开场镜头重复');
  // 规矩 1、2：查重上限，同文案最多共用一半。
  for (let a = 0; a < result.films.length; a += 1) {
    for (let b = a + 1; b < result.films.length; b += 1) {
      const left = result.films[a]!;
      const right = result.films[b]!;
      const shared = [...nonVoOf(left)].filter(code => nonVoOf(right).has(code)).length;
      if (left.scriptId === right.scriptId) {
        const nonVoLines = left.slots.filter(slot => slot.kind === 'shot').length;
        assert.ok(shared <= Math.floor(nonVoLines / 2), `${left.id} 和 ${right.id} 同文案共用超过一半`);
      } else {
        assert.ok(shared <= 1, `${left.id} 和 ${right.id} 不同文案共用超过 1 个`);
      }
    }
  }
  assert.equal(result.report.capViolations, 0);
  assert.equal(result.report.sameScriptViolations, 0);
  assert.equal(result.report.flagCounts.red, 0, '随机数据充足时不应该出现放宽查重等红色标记');
}

// ---------- 6.7 勾选脚本的全部份次先处理：未勾选旧稿抢不走第 2 份的名额 ----------

{
  const voText = '勾选的脚本两份都要用这句口播。';
  // 同一句台词有两个可用素材编号，同平台各算 1 个名额。
  const materials = [
    voMaterial('VO1', voText, ['抖音']),
    voMaterial('VO2', voText, ['抖音']),
    material('G1'),
  ];
  const scripts = [
    script('old', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })]),
    script('picked', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })], 2),
  ];
  const rankings = [ranking('old', [[0, [['G1', 10]]]]), ranking('picked', [[0, []]])];
  const result = planned({ materials, scripts, rankings, priorityFilmIds: ['picked-1', 'picked-2'] });
  assert.deepEqual(result.films.map(film => film.id), ['old-1', 'picked-1', 'picked-2'],
    '输出仍按原文案序号与份次稳定排序');
  const [oldFilm, pickedFirst, pickedSecond] = result.films;
  assert.deepEqual(codes(pickedFirst!), ['VO1'], '勾选脚本第 1 份拿到口播');
  assert.deepEqual(codes(pickedSecond!), ['VO2'], '勾选脚本第 2 份在未勾选旧稿之前拿到剩下的口播');
  assert.equal(pickedSecond!.slots[0]!.kind, 'vo');
  assert.equal(oldFilm!.slots[0]!.kind, 'shot', '未勾选的旧稿降级成普通镜头');
  assert.equal(oldFilm!.formula, 'G1', '降级后的编号公式里没有口播编号');
  assert.ok(oldFilm!.slots[0]!.flags.some(flag => flag.level === 'yellow'
    && flag.text.includes('口播名额已用完')), '降级要写明口播名额已用完');
}

// 未勾选旧稿自己出 2 份时，也不能拿到勾选脚本需要的那两个口播编号。
{
  const voText = '勾选脚本要独占这句口播。';
  const materials = [
    voMaterial('VO1', voText, ['抖音']),
    voMaterial('VO2', voText, ['抖音']),
    material('G1'),
    material('G2'),
  ];
  const scripts = [
    script('old', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })], 2),
    script('picked', '抖音', [line(0, voText, { paragraph: 'hook', isVoiceOver: true })], 2),
  ];
  const rankings = [
    ranking('old', [[0, [['G1', 10], ['G2', 9]]]]),
    ranking('picked', [[0, []]]),
  ];
  const result = planned({ materials, scripts, rankings, priorityFilmIds: ['picked-1', 'picked-2'] });
  const byId = new Map(result.films.map(film => [film.id, film]));
  assert.equal(byId.get('picked-1')!.slots[0]!.code, 'VO1', '勾选脚本第 1 份拿 VO1');
  assert.equal(byId.get('picked-2')!.slots[0]!.code, 'VO2', '勾选脚本第 2 份拿 VO2');
  for (const id of ['old-1', 'old-2']) {
    const film = byId.get(id)!;
    assert.equal(film.slots[0]!.kind, 'shot', `${id} 只能拿到非口播镜头`);
    assert.ok(!film.formula.includes('VO'), `${id} 不能拿到勾选脚本需要的那两个口播编号`);
  }
}

console.log('viral-planner: 一批一份、三份轮转、查重上限、贴合门槛、平台、口播名额、降级、开场、同片不重复、结尾、插补镜、少出、手动换镜头、勾选优先、文案检查、随机硬规矩通过');
