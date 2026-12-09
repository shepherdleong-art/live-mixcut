// 详情页与卖点库的阶段测试：真实 SQLite、真实文件与切片，外部模型一律用假回答。
// 覆盖：切片纯函数、导入与去重、卖点提取与限定、证据核验、版本、勾选、停止与继续、
// 跨页不同商品拦截、提取不到可用卖点、关闭应用后的运行状态。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type {
  ViralSellingPointVisionModel, ViralRawPageExtraction, ViralOrganizedPoint, ViralPointFact,
} from '../lib/live-mixcut/viral/selling-points.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-selling-points-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'workbench.db'));
try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','详情页');");
  await (async () => {
    const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
    const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
    const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
    const options = { db, ...schemaUpgradeRuntimePaths(root) };
    assert.equal((await checkBatchProductionReadiness(options)).available, true);
    seedLiveMixcutProjects(options, ['p']);
    const { readLiveMixcutAppliedVersions } = await import('../lib/live-mixcut/schema.ts');
    assert.deepEqual(readLiveMixcutAppliedVersions(db), [1], '卖点库原文列在唯一精简 v1 里');
  })();
  const { planDetailPageTiles } = await import('../lib/live-mixcut/viral/tiling.ts');

  // 1. 切片纯函数：1200×59589 约 42 片；宽 1024、约 1024 高、上下重叠 12%。
  const longPlan = planDetailPageTiles(1200, 59589);
  assert.equal(longPlan.tileWidth, 1024);
  assert.equal(longPlan.slices.length, 42, '1200×59589 切成 42 片');
  assert.equal(longPlan.degraded, true, '超过 50 片时自动加大切片高度');
  assert.equal(longPlan.tileHeight, 1382);
  assert.equal(longPlan.overlap, 166);
  assert(longPlan.overlap / longPlan.tileHeight >= 0.11, '上下重叠约 12%');
  // 每片都盖住前一刀切出的全部内容，最后一刀贴到下边界。
  for (let index = 1; index < longPlan.slices.length; index += 1) {
    const previous = longPlan.slices[index - 1];
    const current = longPlan.slices[index];
    // 最后一片贴着下边界，可能比固定步长提前一点；其余按步长推进。
    if (index < longPlan.slices.length - 1) assert.equal(current.top, previous.top + longPlan.step);
    assert(current.top <= previous.top + previous.height, '相邻切片必须重叠');
    assert(current.top > previous.top, '切片按从上到下顺序');
  }
  const last = longPlan.slices.at(-1)!;
  assert.equal(last.top + last.height, longPlan.scaledHeight, '最后一片贴到图片底部');
  assert(longPlan.slices.every(slice => slice.height === longPlan.tileHeight), '加大后每片等高');

  const normalPlan = planDetailPageTiles(1200, 4000);
  assert.equal(normalPlan.tileHeight, 1024);
  assert.equal(normalPlan.overlap, 123);
  assert.equal(normalPlan.step, 901);
  assert.equal(normalPlan.slices.length, 4);
  assert.deepEqual(normalPlan.slices.map(slice => slice.top), [0, 901, 1802, 2389]);
  assert.equal(normalPlan.degraded, false);

  // 窄图不放大：宽小于 1024 时按原宽切，避免糊图。
  const narrowPlan = planDetailPageTiles(800, 2400);
  assert.equal(narrowPlan.tileWidth, 800);
  assert.equal(narrowPlan.scaledHeight, 2400);
  assert.equal(narrowPlan.slices.length, 3);

  // 非法尺寸要报错，不返回空计划。
  assert.throws(() => planDetailPageTiles(0, 100), /尺寸无效/);
  assert.throws(() => planDetailPageTiles(100, -1), /尺寸无效/);

  // 1.5 提取预估（P2）：按详情页张数和切片数估调用区间和大概时间，开始前显示。
  {
    const { estimateViralSellingPointExtraction } = await import('../lib/live-mixcut/viral/extract-estimate.ts');
    const estimate = estimateViralSellingPointExtraction([{ width: 1200, height: 59589 }]);
    assert.equal(estimate.pageCount, 1);
    assert.equal(estimate.tileCount, 42, '按同一份切片计划数切片');
    assert.ok(estimate.callsMin >= 10 && estimate.callsMax <= 20,
      `一张长图约 10～20 次看图调用（实际 ${estimate.callsMin}～${estimate.callsMax}）`);
    assert.ok(estimate.callsMax > estimate.callsMin);
    assert.ok(estimate.secondsMax > estimate.secondsMin);
    assert.match(estimate.text, /看图调用 \d+～\d+ 次/);
    assert.match(estimate.text, /分钟/);

    const empty = estimateViralSellingPointExtraction([]);
    assert.deepEqual([empty.pageCount, empty.callsMin, empty.callsMax], [0, 0, 0]);
    assert.match(empty.text, /先导入详情页/);

    const withInvalid = estimateViralSellingPointExtraction([{ width: 0, height: 0 }, { width: 800, height: 2400 }]);
    assert.equal(withInvalid.pageCount, 1, '尺寸无效的页跳过，不影响其他页');
    assert.equal(withInvalid.tileCount, 3);
  }

  // 2. 导入详情页：按内容指纹存一份、记录宽高、按导入顺序读、换批次复用（任务级）。
  const sharp = (await import('sharp')).default;
  const {
    importDetailPageImage, listDetailPageImages, removeDetailPageImage,
    detailPageSourceFingerprint,
  } = await import('../lib/live-mixcut/viral/detail-page.ts');
  const imageBytes = async (width: number, height: number, color: string) =>
    sharp({ create: { width, height, channels: 3, background: color } }).jpeg({ quality: 80 }).toBuffer();
  const pageA = await imageBytes(1200, 2000, '#c33');
  const pageB = await imageBytes(1200, 1500, '#36c');
  const first = await importDetailPageImage(db, 'p', { sourceName: '详情-1.jpg', bytes: pageA });
  assert.equal(first.reused, false);
  assert.equal(first.image.width, 1200);
  assert.equal(first.image.height, 2000);
  assert.equal(first.image.sortOrder, 0);
  assert.match(first.image.contentFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(first.image.storagePath, `viral/p/detail/${first.image.contentFingerprint}.jpg`);
  assert.equal(fs.existsSync(path.join(root, 'storage', 'live-mixcut', first.image.storagePath)), true, '图片落在任务存储目录里');
  const second = await importDetailPageImage(db, 'p', { sourceName: '详情-2.jpg', bytes: pageB });
  assert.equal(second.image.sortOrder, 1);
  // 同一张图重复导入不新增记录、不改变顺序。
  const duplicate = await importDetailPageImage(db, 'p', { sourceName: '详情-1-重选.jpg', bytes: pageA });
  assert.equal(duplicate.reused, true);
  assert.equal(duplicate.image.id, first.image.id);
  let images = listDetailPageImages(db, 'p');
  assert.deepEqual(images.map(image => image.sourceName), ['详情-1.jpg', '详情-2.jpg'], '按导入顺序读');
  assert.equal(detailPageSourceFingerprint(db, 'p').length, 64);
  const fingerprintBefore = detailPageSourceFingerprint(db, 'p');
  // 删除中间一张后，后面的顺序自动前移，来源指纹变化。
  assert.equal(removeDetailPageImage(db, 'p', second.image.id), true);
  images = listDetailPageImages(db, 'p');
  assert.equal(images.length, 1);
  assert.notEqual(detailPageSourceFingerprint(db, 'p'), fingerprintBefore);
  assert.equal(fs.existsSync(path.join(root, 'storage', 'live-mixcut', second.image.storagePath)), false, '删除图片时清掉文件');
  assert.equal(removeDetailPageImage(db, 'p', second.image.id), false, '重复删除返回 false');
  // 非图片内容、未知任务都拒绝。
  await assert.rejects(() => importDetailPageImage(db, 'p', { sourceName: '假.jpg', bytes: Buffer.from('not an image') }), /仅支持 JPG、PNG、WebP/);
  await assert.rejects(() => importDetailPageImage(db, 'missing', { sourceName: 'x.jpg', bytes: pageA }), /任务不存在/);
  // 换批次复用：详情页只按任务存，另一个批次读到同一份。
  assert.deepEqual(listDetailPageImages(db, 'p').map(image => image.id), [first.image.id]);
  // 恢复第一张，后面的提取测试用两张图。
  const again = await importDetailPageImage(db, 'p', { sourceName: '详情-2.jpg', bytes: pageB });
  assert.equal(again.image.sortOrder, 1);

  // 3. 本地规则：限定归一化、去重、风险、证据门禁、跨页商品判断。
  const rules = await import('../lib/live-mixcut/viral/selling-point-rules.ts');
  assert.deepEqual(rules.normalizeSellingPointLimits([
    '数据来自内部检测，非国家标准',
    { kind: 'model', text: '仅 PS060 款参与 40 万+ 销量统计' },
    { kind: '规格', limit: '只适用于三人位 2.4 米规格' },
    { kind: 'unknown_kind', text: '脚注：以实物为准' },
    { kind: 'source', text: '数据来自内部检测，非国家标准' },
    '',
  ]), [
    { kind: 'source', text: '数据来自内部检测，非国家标准' },
    { kind: 'model', text: '仅 PS060 款参与 40 万+ 销量统计' },
    { kind: 'spec', text: '只适用于三人位 2.4 米规格' },
    { kind: 'footnote', text: '脚注：以实物为准' },
  ], '限定按类型归一，重复的限定只留一条');
  assert.deepEqual(rules.normalizeSellingPointLimits(undefined), []);
  assert.deepEqual(rules.sortSellingPointLimits([
    { kind: 'other', text: '其他' }, { kind: 'source', text: '来源' },
    { kind: 'model', text: '款式' }, { kind: 'footnote', text: '脚注' },
  ]).map(limit => limit.kind), ['footnote', 'model', 'source', 'other']);

  const textPoint = (title: string, fact: string) => ({ title, fact, detail: '', evidenceQuote: '原文', tileRefs: [], limits: [], confidence: 'medium', riskLevel: 'low' as const, pageIndex: 0 });
  // 同名同参数合并；参数、颜色、部位不同不合并。
  assert.equal(rules.isNearDuplicateSellingPoint(textPoint('加厚坐垫', '座垫厚 12 厘米'), textPoint('加厚座垫', '座垫厚 12 厘米，高回弹')), true);
  assert.equal(rules.isNearDuplicateSellingPoint(textPoint('加厚坐垫', '座垫厚 12 厘米'), textPoint('加厚坐垫', '座垫厚 15 厘米')), false);
  assert.equal(rules.isNearDuplicateSellingPoint(textPoint('加厚靠背', '靠背加厚'), textPoint('加厚扶手', '扶手加厚')), false);
  const deduped = rules.dedupeSellingPointCandidates([
    textPoint('加厚坐垫', '座垫厚 12 厘米'), textPoint('加厚座垫', '座垫厚 12 厘米，高回弹'), textPoint('加厚坐垫', '座垫厚 15 厘米'),
  ]);
  assert.equal(deduped.points.length, 2);
  assert.equal(deduped.removed, 1);

  // 有数字、材质、认证、功效的要复看证据；普通描述不复看。
  assert.equal(rules.classifySellingPointRisk(textPoint('加厚坐垫', '座垫厚 12 厘米')), 'high');
  assert.equal(rules.classifySellingPointRisk(textPoint('内芯升级', '采用小 Q 簧内芯')), 'low');
  assert.equal(rules.classifySellingPointRisk(textPoint('框架质保', '实木框架')), 'high');
  assert.equal(rules.classifySellingPointRisk(textPoint('面料', '耐磨防污')), 'high');
  // 促销和价格不进卖点库。
  assert.equal(rules.isPromotionSellingPoint(textPoint('限时特价', '到手价 2999 元')), true);
  assert.equal(rules.isPromotionSellingPoint(textPoint('头层牛皮', '接触面选用头层牛皮')), false);

  // 结构门禁：缺原文依据、切片引用越界、页码越界都不可用。
  assert.deepEqual(rules.checkSellingPointStructure({
    title: '加厚坐垫', fact: '座垫厚 12 厘米', evidenceQuote: '座垫厚度 12cm 高回弹', tileRefs: ['tile_2'], pageIndex: 0,
  }, { pageCount: 2, pageTileCounts: [3, 4] }), { ok: true, issues: [] });
  assert.deepEqual(rules.checkSellingPointStructure({
    title: '加厚坐垫', fact: '座垫厚 12 厘米', evidenceQuote: '', tileRefs: [], pageIndex: 0,
  }).issues, ['缺少详情页原文依据']);
  assert.deepEqual(rules.checkSellingPointStructure({
    title: '加厚坐垫', fact: '座垫厚 12 厘米', evidenceQuote: '原文', tileRefs: ['tile_9'], pageIndex: 0,
  }, { pageCount: 2, pageTileCounts: [3, 4] }).issues, ['切片引用超出范围']);
  assert.deepEqual(rules.checkSellingPointStructure({
    title: '加厚坐垫', fact: '座垫厚 12 厘米', evidenceQuote: '原文', tileRefs: [], pageIndex: 5,
  }, { pageCount: 2 }).issues, ['来源页超出范围']);
  // 复看结果要逐字包含主张（忽略空白标点），否则证据不通过。
  assert.equal(rules.claimVerifiedByQuote('座垫厚 12 厘米', '座垫 厚度：12 cm（±1cm）'), false);
  assert.equal(rules.claimVerifiedByQuote('座垫厚 12cm', '座垫厚 12cm（±1cm）'), true);
  assert.equal(rules.claimVerifiedByQuote('座垫厚 12cm', '座垫厚度：15cm'), false);

  // 跨页同一商品：明确型号不同、品类不同要拦；同一型号不同款式、名称缺失不拦。
  const page = (pageIndex: number, productName: string) => ({ pageIndex, productName, category: '沙发', brand: '云朵家居' });
  assert.equal(rules.compareViralPageIdentities(page(0, '云朵沙发 A100 标准款'), page(1, '云朵沙发 A100 豪华款')).verdict, 'same');
  assert.equal(rules.compareViralPageIdentities(page(0, '云朵沙发 A100'), page(1, '云朵沙发 A120')).verdict, 'conflict');
  assert.equal(rules.compareViralPageIdentities(page(0, '云朵沙发'), page(1, '实木餐桌')).verdict, 'conflict');
  assert.equal(rules.compareViralPageIdentities(page(0, '云朵沙发'), page(1, '')).verdict, 'unknown');
  const conflict = rules.findViralCrossProductConflict([page(0, '云朵沙发 A100'), page(1, '云朵沙发 A120'), page(2, '云朵沙发 A100')]);
  assert.deepEqual(conflict && [conflict.first.pageIndex, conflict.second.pageIndex], [0, 1]);
  assert.equal(rules.findViralCrossProductConflict([page(0, '云朵沙发'), page(1, '')]), null);
  // 证据复看只看提到的切片和相邻切片，最多 3 张。
  const tiles = [1, 2, 3, 4, 5].map(index => ({ index, mimeType: 'image/jpeg' as const, imageBase64: '', width: 10, height: 10, top: 0 }));
  assert.deepEqual((await import('../lib/live-mixcut/viral/tiling.ts')).selectViralEvidenceTiles(tiles, ['tile_3']).map(tile => tile.index), [2, 3, 4]);
  assert.deepEqual((await import('../lib/live-mixcut/viral/tiling.ts')).selectViralEvidenceTiles(tiles, []).map(tile => tile.index), [1]);

  // 4. 卖点提取流水线：按顺序看图 → 去重 → 可疑卖点复看 → 全局整理 → 新版本。
  const sp = await import('../lib/live-mixcut/viral/selling-points.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  async function waitFor(check: () => boolean, label: string, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (check()) return;
      await sleep(10);
    }
    throw new Error(`等待超时：${label}`);
  }
  function pageFor(pageIndex: number): ViralRawPageExtraction {
    return baselinePages[pageIndex] ?? { productName: '', category: '', brand: '', points: [] };
  }
  function makeModel(options: {
    id?: string;
    extract: (input: { pageIndex: number; startIndex: number; signal: AbortSignal }) => Promise<ViralRawPageExtraction>;
    recheckQuote?: (claim: string) => string | null;
    organize?: (facts: ViralPointFact[]) => ViralOrganizedPoint[];
  }): ViralSellingPointVisionModel {
    return {
      id: options.id ?? 'fake-selling-vision',
      name: '假卖点视觉',
      model: 'fake-selling/1',
      extract: input => options.extract(input),
      recheck: async ({ claim }) => ({ quote: options.recheckQuote ? options.recheckQuote(claim) : null }),
      organize: async ({ facts }) => options.organize ? options.organize(facts) : [{
        title: '加厚坐垫与小 Q 簧内芯',
        detail: '座垫厚 12cm，长时间坐也稳；内芯采用小 Q 簧。',
        factIds: facts.map(fact => fact.id),
      }],
    };
  }
  const baselinePages: Record<number, ViralRawPageExtraction> = {
    0: { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [
      { title: '加厚坐垫', fact: '座垫厚 12 厘米', evidenceQuote: '座垫厚 12cm', tileRefs: ['tile_1'],
        limits: [{ kind: 'source', text: '数据来自内部检测' }, { kind: 'other', text: '脚注：以实物为准' }], confidence: 'high' },
      { title: '限时特价', fact: '到手价 2999 元', evidenceQuote: '限时 2999 元', tileRefs: ['tile_2'], limits: [], confidence: 'high' },
    ] },
    1: { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [
      { title: '加厚座垫', fact: '座垫厚 12 厘米，高回弹', evidenceQuote: '座垫厚 12cm（高回弹）', tileRefs: ['tile_1'], limits: [], confidence: 'high' },
      { title: '小 Q 簧内芯', fact: '采用小 Q 簧内芯', evidenceQuote: '小Q簧内芯升级', tileRefs: ['tile_2'], limits: [], confidence: 'medium' },
    ] },
  };
  const pipelineCalls: Array<{ kind: string; pageIndex?: number; claim?: string }> = [];
  const baselineModel = makeModel({
    extract: async input => { pipelineCalls.push({ kind: 'extract', pageIndex: input.pageIndex }); return pageFor(input.pageIndex); },
    recheckQuote: claim => { pipelineCalls.push({ kind: 'recheck', claim }); return claim.includes('12cm') ? '座垫厚 12cm（内部检测）' : null; },
    organize: facts => { pipelineCalls.push({ kind: 'organize' }); return [{ title: '加厚坐垫与小 Q 簧内芯', detail: '座垫厚 12cm，长时间坐也稳；内芯采用小 Q 簧。', factIds: facts.map(fact => fact.id) }]; },
  });
  let spView = sp.readSellingPointsView(db, 'p');
  assert.equal(spView.revision, 0);
  assert.equal(spView.library, null);
  assert.equal(spView.points.length, 0);
  spView = await sp.organizeSellingPointExtraction(db, 'p', { expectedRevision: spView.revision }, baselineModel);
  assert.deepEqual(pipelineCalls.filter(call => call.kind === 'extract').map(call => call.pageIndex), [0, 1], '按图片顺序看图');
  assert.deepEqual(pipelineCalls.filter(call => call.kind === 'recheck').map(call => call.claim), ['座垫厚 12cm'], '只复看可疑卖点一次');
  assert.equal(pipelineCalls.filter(call => call.kind === 'organize').length, 1);
  assert.equal(spView.run?.state, 'completed');
  assert.equal(spView.revision, 1);
  assert.equal(spView.library?.status, 'ready');
  assert.equal(spView.library?.revision, 1);
  assert.equal(spView.points.length, 1, '整理成一条核心卖点');
  const point = spView.points[0];
  assert.equal(point.title, '加厚坐垫与小 Q 簧内芯');
  assert.match(point.factText, /座垫厚 12 厘米/, '卖点原文（中性事实句）单独存一列');
  assert.match(point.detail, /座垫厚 12cm/);
  assert.match(point.evidence, /座垫厚 12cm/);
  assert.deepEqual(point.limits.map(limit => limit.kind), ['footnote', 'source'], '限定带到卖点上');
  assert.deepEqual(point.pageIndexes, [0, 1]);
  assert.equal(point.checked, true, '默认勾选');
  assert.equal(point.riskLevel, 'high');
  const runAfterFirst = spView.run!;
  assert.equal(runAfterFirst.counts.rawPoints, 4);
  assert.equal(runAfterFirst.counts.dedupedPoints, 3);
  assert.equal(runAfterFirst.counts.suspiciousPoints, 1);
  assert.equal(runAfterFirst.counts.excludedPoints, 1, '价格促销不算卖点');
  assert.equal(runAfterFirst.counts.usablePoints, 2);
  assert.equal(runAfterFirst.callCount, 4, '2 次看图 + 1 次复看 + 1 次整理');
  assert.deepEqual(runAfterFirst.model, { id: 'fake-selling-vision', name: '假卖点视觉', model: 'fake-selling/1' });
  assert.equal(spView.library?.report.pages?.length, 2);
  assert.equal(spView.library?.report.pages?.[0]?.productName, '云朵沙发 A100');

  // 重新提取生成新版本，旧版本保留，旧版卖点和勾选还能读。
  const firstLibraryId = spView.library!.id;
  const firstPointId = point.id;
  // 证据预览：按 pageIndex + tileRef 从原图重切，不依赖存下来的切片文件。
  const evidence = await sp.readSellingPointEvidenceTiles(db, 'p', { libraryId: firstLibraryId, pointId: point.id });
  assert(evidence.tiles.length >= 2, '证据至少覆盖卖点提到的切片');
  assert(evidence.tiles.every(tile => tile.imageBase64.length > 100), '证据是重新切出的图片');
  assert(evidence.tiles.every(tile => tile.pageIndex === 0 || tile.pageIndex === 1));
  assert(evidence.tiles.every(tile => /^tile_\d+$/.test(tile.tileRef)));

  spView = await sp.organizeSellingPointExtraction(db, 'p', { expectedRevision: spView.revision }, baselineModel);
  assert.equal(spView.revision, 2);
  assert.equal(spView.libraries.length, 2);
  assert.equal(spView.points.length, 1);
  const oldView = sp.readSellingPointsView(db, 'p', firstLibraryId);
  assert.equal(oldView.library?.revision, 1);
  assert.equal(oldView.points[0]?.id, firstPointId);
  // 勾选保存到当前版本；旧版本的勾选不跟着变。
  const latestLibraryId = spView.library!.id;
  const checkedView = sp.updateSellingPointChecks(db, 'p', {
    libraryId: latestLibraryId, expectedRevision: spView.revision, checks: [{ pointId: spView.points[0].id, checked: false }],
  });
  assert.equal(checkedView.points[0].checked, false);
  assert.equal(sp.readSellingPointsView(db, 'p', latestLibraryId).points[0].checked, false);
  assert.equal(sp.readSellingPointsView(db, 'p', firstLibraryId).points[0].checked, true);
  assert.throws(() => sp.updateSellingPointChecks(db, 'p', {
    libraryId: latestLibraryId, expectedRevision: 1, checks: [{ pointId: spView.points[0].id, checked: true }],
  }), /已更新|刷新/);
  assert.throws(() => sp.updateSellingPointChecks(db, 'p', {
    libraryId: latestLibraryId, expectedRevision: 2, checks: [{ pointId: 'not-a-point', checked: true }],
  }), /不存在/);

  // 4.1 整理三次都写了事实里没有的数字时，保留分组、把详解换回事实句，别让整轮提取白跑。
  const repairOrganizeCalls: string[] = [];
  const repairModel = makeModel({
    id: 'fake-selling-repair',
    extract: async input => pageFor(input.pageIndex),
    recheckQuote: claim => claim.includes('12cm') ? '座垫厚 12cm（内部检测）' : null,
    organize: facts => {
      repairOrganizeCalls.push('organize');
      return [{ title: '加厚坐垫与小 Q 簧内芯', detail: '座垫厚 99cm，长时间坐也稳。', factIds: facts.map(fact => fact.id) }];
    },
  });
  spView = await sp.organizeSellingPointExtraction(db, 'p', { expectedRevision: spView.revision }, repairModel);
  assert.equal(spView.run?.state, 'completed');
  assert.equal(repairOrganizeCalls.length, 3, '模型整理不合格时最多试三次');
  assert.equal(spView.points.length, 1);
  assert.doesNotMatch(spView.points[0]!.detail, /99/, '没有依据的数字被换回事实句');
  assert.match(spView.points[0]!.detail, /座垫厚 12 厘米/);

  // 5. 停止与继续：停止中止在飞请求，已看完的页面保留；继续只补缺口。
  seedLiveMixcutProjects({ db }, ['c']);
  const c1 = await importDetailPageImage(db, 'c', { sourceName: 'C-1.jpg', bytes: pageA });
  const c2 = await importDetailPageImage(db, 'c', { sourceName: 'C-2.jpg', bytes: pageB });
  assert.equal(c2.image.sortOrder, 1);
  const slowCalls: number[] = [];
  const slowModel = makeModel({
    id: 'slow-selling', extract: async input => {
      slowCalls.push(input.pageIndex);
      if (input.pageIndex === 1) {
        // 模拟真实的在飞请求：停止时由中止信号打断。
        await new Promise((_, reject) => input.signal.addEventListener('abort',
          () => reject(new DOMException('已停止', 'AbortError')), { once: true }));
      }
      return pageFor(input.pageIndex);
    },
  });
  const cancelledPromise = sp.organizeSellingPointExtraction(db, 'c', { expectedRevision: sp.readSellingPointsView(db, 'c').revision }, slowModel);
  await waitFor(() => slowCalls.includes(1), '第二页请求发出');
  const runningView = sp.readSellingPointsView(db, 'c');
  assert.equal(runningView.run?.state, 'running');
  assert.equal(runningView.run?.phase, 'extract');
  assert.equal(runningView.revision, 0, '提取中还没有可用的版本');
  const stoppedView = sp.cancelSellingPointExtraction(db, 'c', { runId: runningView.run!.id, expectedRevision: runningView.revision });
  assert.equal(stoppedView.run?.state, 'cancelled');
  const cancelledResult = await cancelledPromise;
  assert.equal(cancelledResult.run?.state, 'cancelled');
  assert.match(cancelledResult.run!.message ?? '', /继续提取/);
  assert.equal(cancelledResult.revision, 0);
  assert.equal(cancelledResult.libraries.length, 0, '停掉的提取不留空版本');
  assert.deepEqual(slowCalls, [0, 1], '已看完的第一页不再重看');
  // 继续：同一模型、同一来源，第一页复用，只补第二页。
  const continueCalls: number[] = [];
  const continueModel = makeModel({
    id: 'slow-selling',
    extract: async input => { continueCalls.push(input.pageIndex); return pageFor(input.pageIndex); },
    recheckQuote: claim => claim.includes('12cm') ? '座垫厚 12cm（内部检测）' : null,
  });
  const resumed = await sp.organizeSellingPointExtraction(db, 'c', { expectedRevision: cancelledResult.revision }, continueModel);
  assert.deepEqual(continueCalls, [1], '继续只补没完成的页面');
  assert.equal(resumed.run?.state, 'completed', resumed.run?.message ?? '继续提取应完成');
  assert.equal(resumed.run?.progress.reusedPages, 1);
  assert.equal(resumed.revision, 1);
  assert.equal(resumed.points.length, 1);
  assert(c1.image.width === 1200 && c2.image.sortOrder === 1);

  // 6. 跨页同一商品检查：疑似不同商品直接拦下，写明是哪两页，不继续整理。
  seedLiveMixcutProjects({ db }, ['q']);
  await importDetailPageImage(db, 'q', { sourceName: 'Q-1.jpg', bytes: pageA });
  await importDetailPageImage(db, 'q', { sourceName: 'Q-2.jpg', bytes: pageB });
  const goodLowPoint: ViralRawPageExtraction['points'][number] = {
    title: '加厚坐垫', fact: '座垫厚 12 厘米', evidenceQuote: '座垫厚 12cm', tileRefs: ['tile_1'], limits: [], confidence: 'medium',
  };
  const conflictCalls: string[] = [];
  const conflictModel = makeModel({
    id: 'conflict-selling',
    extract: async input => {
      conflictCalls.push(`extract-${input.pageIndex}`);
      return input.pageIndex === 0
        ? { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] }
        : { productName: '实木餐桌 T200', category: '餐桌', brand: '云朵家居', points: [goodLowPoint] };
    },
    organize: facts => { conflictCalls.push('organize'); return [{ title: '混在一起', detail: '座垫厚 12cm。', factIds: facts.map(fact => fact.id) }]; },
  });
  const conflictView = await sp.organizeSellingPointExtraction(db, 'q', { expectedRevision: 0 }, conflictModel);
  assert.equal(conflictView.run?.state, 'failed');
  assert.match(conflictView.run!.message ?? '', /第 1 张详情页.*第 2 张详情页.*疑似不同商品/);
  assert.equal(conflictView.revision, 0, '拦下时不留版本');
  assert.equal(conflictView.libraries.length, 0);
  assert.equal(conflictCalls.includes('organize'), false, '疑似不同商品不再花钱整理');

  // 同组分页的第二页只展示部件时，仍应保留两页的卖点。
  const numberedProject = 'numbered-detail-pages';
  seedLiveMixcutProjects({ db }, [numberedProject]);
  await importDetailPageImage(db, numberedProject, { sourceName: 'XM1A-A组合-商品详情1200-十二件套-1.jpg', bytes: pageA });
  await importDetailPageImage(db, numberedProject, { sourceName: 'XM1A-A组合-商品详情1200-十二件套-2.jpg', bytes: pageB });
  const numberedModel = makeModel({
    id: 'numbered-detail-pages',
    extract: async ({ pageIndex }) => pageIndex === 0
      ? { productName: '序楸系列胡桃楸中古奶油风床', category: '床', brand: '林氏家居', points: [
        { ...goodLowPoint, title: '波浪造型', fact: '床头采用波浪造型', evidenceQuote: '床头采用波浪造型' },
      ] }
      : { productName: '榉木加密组框排骨架', category: '床', brand: 'ANSY', points: [
        { ...goodLowPoint, title: '中梁支撑', fact: '床底设有中梁支撑', evidenceQuote: '床底设有中梁支撑' },
      ] },
    organize: facts => [{ title: '床头与床底设计', detail: facts.map(fact => fact.fact).join('。'), factIds: facts.map(fact => fact.id) }],
  });
  const numberedView = await sp.organizeSellingPointExtraction(db, numberedProject, { expectedRevision: 0 }, numberedModel);
  assert.equal(numberedView.run?.state, 'completed', numberedView.run?.message ?? '同组分页应完成提取');
  assert.deepEqual(numberedView.library?.report.pointMeta?.[numberedView.points[0]!.id]?.pageIndexes, [0, 1]);

  // 7. 提取不到可用卖点要写明原因。
  seedLiveMixcutProjects({ db }, ['n']);
  await importDetailPageImage(db, 'n', { sourceName: 'N-1.jpg', bytes: pageA });
  const noPointsModel = makeModel({
    id: 'no-points-selling', extract: async () => ({ productName: '云朵沙发', category: '沙发', brand: '', points: [
      { title: '加厚坐垫', fact: '座垫厚 12 厘米', evidenceQuote: '', tileRefs: [], limits: [], confidence: 'low' },
    ] }),
  });
  const noPointsView = await sp.organizeSellingPointExtraction(db, 'n', { expectedRevision: 0 }, noPointsModel);
  assert.equal(noPointsView.run?.state, 'failed');
  assert.match(noPointsView.run!.message ?? '', /没有从详情页提取到可用卖点/);
  assert.match(noPointsView.run!.message ?? '', /缺少原文依据/);
  assert.equal(noPointsView.libraries.length, 0);
  assert.equal(noPointsView.points.length, 0);

  // 7.5 长图提速：页内看图与证据复看都最多 4 路并发，最终事实仍按页面原顺序整理。
  seedLiveMixcutProjects({ db }, ['parallel']);
  const parallelBytes = await imageBytes(1200, 20000, '#d9c7aa');
  await importDetailPageImage(db, 'parallel', { sourceName: '长图.jpg', bytes: parallelBytes });
  const active = { extract: 0, recheck: 0 };
  const maxActive = { extract: 0, recheck: 0 };
  const delayed = async <T>(kind: keyof typeof active, work: () => T): Promise<T> => {
    active[kind] += 1;
    maxActive[kind] = Math.max(maxActive[kind], active[kind]);
    await sleep(25);
    try { return work(); } finally { active[kind] -= 1; }
  };
  const parallelTitles = ['加厚坐垫', '实木框架', '头层牛皮', '高回弹海绵', '小 Q 簧内芯', '加宽扶手', '耐磨面料', '加固底座'];
  let parallelFacts: string[] = [];
  const parallelBase = makeModel({
    id: 'parallel-selling',
    extract: input => delayed('extract', () => {
      const offset = Math.floor((input.startIndex - 1) / 6) * 2;
      return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: parallelTitles.slice(offset, offset + 2).map((title, index) => ({
        title, fact: `座垫厚 ${12 + offset + index} 厘米`, evidenceQuote: `依据 ${offset + index}`, tileRefs: [`tile_${input.startIndex}`], limits: [], confidence: 'high',
      })) };
    }),
    organize: facts => {
      parallelFacts = facts.map(fact => fact.title);
      return [{ title: '加厚坐垫与内芯', detail: '座垫厚 12 厘米。', factIds: facts.map(fact => fact.id) }];
    },
  });
  const parallelModel: ViralSellingPointVisionModel = {
    ...parallelBase,
    recheck: ({ claim }) => delayed('recheck', () => ({ quote: claim })),
  };
  const parallelView = await sp.organizeSellingPointExtraction(db, 'parallel', { expectedRevision: 0 }, parallelModel);
  assert.equal(parallelView.run?.state, 'completed', parallelView.run?.message ?? '并行提取应完成');
  assert.equal(maxActive.extract, 4, '页内看图按 creative studio 的 4 路并发执行');
  assert.equal(maxActive.recheck, 4, '独立证据复看也最多 4 路并发');
  assert.deepEqual(parallelFacts, parallelTitles, '并发完成顺序不能改变卖点事实顺序');
  assert.equal(parallelView.run?.counts.rawPoints, 8);

  // 8. 关闭应用/进程被强杀后：运行标为已停止，重开后由用户决定是否继续。
  const { processLifecycle } = await import('../lib/process-lifecycle.ts');
  const staleAt = new Date(Date.now() - 10 * 60_000).toISOString();
  seedLiveMixcutProjects({ db }, ['s']);
  db.prepare(`INSERT INTO live_mixcut_viral_extract_runs
    (id,projectId,libraryId,state,phase,settingsJson,progressJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
    VALUES ('stale-run','s',NULL,'running','extract','{}','{}','{}','[]',0,NULL,?,?)`).run(staleAt, staleAt);
  const staleView = sp.readSellingPointsView(db, 's');
  assert.equal(staleView.run?.state, 'cancelled');
  assert.match(staleView.run!.message ?? '', /上次提取没有正常结束.*继续/);
  processLifecycle.shuttingDown = true;
  await assert.rejects(() => sp.organizeSellingPointExtraction(db, 'p', { expectedRevision: sp.readSellingPointsView(db, 'p').revision }, baselineModel),
    /正在退出/);
  processLifecycle.shuttingDown = false;

  console.log('viral-selling-points: 切片计划、详情页导入与顺序、本地规则、提取流水线、版本、勾选、停止继续、跨商品拦截、提不到卖点、退出状态通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
