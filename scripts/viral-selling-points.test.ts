// 详情页与卖点库的阶段测试：真实 SQLite、真实文件与切片，外部模型一律用假回答。
// 覆盖：切片纯函数、导入与去重、卖点提取与限定、证据核验、版本、勾选、停止与继续、
// 跨页不同商品拦截、提取不到可用卖点、关闭应用后的运行状态。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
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
  const manyPointExtraction = (count: number): ViralRawPageExtraction => ({
    productName: '云朵沙发 PS838', category: '沙发', brand: '云朵家居',
    points: Array.from({ length: count }, (_, index) => {
      const marker = `${String.fromCharCode(65 + (index % 26))}${String.fromCharCode(65 + Math.floor(index / 26))}`;
      const fact = index === 2 ? '坐垫厚度 12 厘米' : `第${marker}条详情说明`;
      return {
        title: `卖点${marker}`, fact, evidenceQuote: fact,
        tileRefs: ['tile_1'], limits: [{ kind: 'other' as const, text: `限定${marker}` }],
        confidence: 'medium',
      };
    }),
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
  const slowIdentity = { id: 'slow-selling', name: '假卖点视觉', model: 'fake-selling/1' };
  const stoppedView = sp.cancelSellingPointExtraction(db, 'c', {
    runId: runningView.run!.id,
    expectedRevision: runningView.revision,
    modelIdentity: slowIdentity,
  });
  assert.equal(stoppedView.run?.state, 'cancelled');
  assert.equal(stoppedView.resume.available, true,
    '停止后返回视图仍应按当前模型给出可继续断点');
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
        title, fact: `座垫厚 ${12 + offset + index} 厘米`, evidenceQuote: `座垫厚 ${12 + offset + index}cm`, tileRefs: [`tile_${input.startIndex}`], limits: [], confidence: 'high',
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

  // 复现两页读完后仍有 84 条事实待整理。首组压到最后返回，第二组需要带反馈重写。
  {
    const project = 'parallel-organize-84';
    seedLiveMixcutProjects({ db }, [project]);
    await importDetailPageImage(db, project, { sourceName: '详情一.jpg', bytes: pageA });
    await importDetailPageImage(db, project, { sourceName: '详情二.jpg', bytes: pageB });
    const source = manyPointExtraction(84);
    const current = () => sp.readSellingPointProgress(db, project).run!;
    const starts: string[] = [];
    let releaseFirst!: () => void;
    const firstGroup = new Promise<void>(resolve => { releaseFirst = resolve; });
    let active = 0;
    let peak = 0;
    const model: ViralSellingPointVisionModel = {
      ...makeModel({
        extract: async ({ pageIndex }) => ({ ...source, points: source.points.slice(pageIndex * 42, pageIndex * 42 + 42) }),
        recheckQuote: claim => claim,
      }),
      async organize({ facts, feedback }) {
        const first = facts[0]!.id;
        starts.push(first);
        peak = Math.max(peak, ++active);
        try {
          if (first === 'F1') await firstGroup;
          else await Promise.resolve();
          if (first === 'F18' && !feedback) return [];
          return facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] }));
        } finally { active -= 1; }
      },
    };
    const pending = sp.organizeSellingPointExtraction(db, project, { expectedRevision: 0 }, model);
    await waitFor(() => starts.length > 0, '进入整理');
    const snapshot = current();
    releaseFirst();
    const result = await pending;
    assert.equal(peak, 4, '整理应复用四路并发上限，不能逐组串行或一次发出全部请求');
    assert.equal(snapshot.phase, 'organize');
    assert.equal(snapshot.progress.phase, 'organize');
    assert.equal(snapshot.progress.pages.completed, 2);
    assert.deepEqual(snapshot.progress.verification, { completed: 1, total: 1 });
    assert.deepEqual(snapshot.progress.organization, { completed: 4, total: 5, retries: 1 });
    assert.equal(snapshot.progress.batches, undefined, '进度接口不返回切片原文');
    assert.equal(result.run?.state, 'completed');
    assert.deepEqual(result.run.progress.organization, { completed: 5, total: 5, retries: 1 });
    assert.equal(result.run.callCount, 9, '两次读图、一次复核、五组整理和一次重写');
    assert.deepEqual(result.points.map(point => point.factText), source.points.map(point => point.fact));

    // 第二版整理途中停止。已发布的旧版不变，四个在飞请求收到停止信号，第五组不再派发。
    const signals: AbortSignal[] = [];
    const cancelling = sp.organizeSellingPointExtraction(db, project,
      { expectedRevision: result.revision, intent: { mode: 'fresh' } }, {
        ...model,
        async organize({ signal }) {
          signals.push(signal);
          await delay(5000, undefined, { signal });
          return [];
        },
      });
    await waitFor(() => signals.length === 4, '四组同时整理');
    const pendingRun = current();
    const cancelled = sp.cancelSellingPointExtraction(db, project, {
      runId: pendingRun.id, expectedRevision: result.revision, modelIdentity: pendingRun.model,
    });
    assert.equal((await cancelling).run?.state, 'cancelled');
    assert.equal(signals.length, 4);
    assert(signals.every(signal => signal.aborted));
    assert.equal(cancelled.library?.id, result.library?.id);
    assert.equal(cancelled.resume.available, true);
  }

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

  // 9. 公司网关瞬时拒绝：减并发后带抖动退避重试；退避延迟可注入，不等待真实时间。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['retry']);
    await importDetailPageImage(db, 'retry', { sourceName: 'retry.jpg', bytes: pageA });
    let attempts = 0;
    const delays: number[] = [];
    const retryModel = makeModel({
      id: 'retry-selling',
      extract: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new ProviderDiagnosticError('company_gateway_rejected',
            '上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）', 400);
        }
        return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] };
      },
      recheckQuote: claim => claim,
      organize: facts => [{ title: '坐垫舒适', detail: '坐垫舒适。', factIds: facts.map(fact => fact.id) }],
    });
    const retryView = await sp.organizeSellingPointExtraction(db, 'retry', {
      expectedRevision: 0,
      retry: {
        throttleDelaysMs: [37, 73, 109],
        jitter: () => 1,
        sleep: async (ms: number) => { delays.push(ms); },
      },
      concurrency: { initial: 2, max: 2, successStreak: 1 },
    }, retryModel);
    assert.equal(retryView.run?.state, 'completed', retryView.run?.message ?? '瞬时网关拒绝应重试成功');
    assert.equal(attempts, 2, '瞬时网关拒绝只重试一次');
    assert.deepEqual(delays, [37], '重试前按注入的阶梯等待');
    assert.equal(retryView.run?.counts.modelCalls, 4, '两次看图 + 一次复看 + 一次整理都按真实请求计数');
  }

  // 10. 证据复看走同一套类别重试；网关瞬时拒绝不应把可疑卖点直接丢掉。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['recheck-retry']);
    await importDetailPageImage(db, 'recheck-retry', { sourceName: 'recheck-retry.jpg', bytes: pageA });
    const base = makeModel({
      id: 'recheck-retry-selling',
      extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] }),
      organize: facts => [{ title: '坐垫舒适', detail: '坐垫舒适。', factIds: facts.map(fact => fact.id) }],
    });
    let recheckAttempts = 0;
    const delays: number[] = [];
    const recheckModel: ViralSellingPointVisionModel = {
      ...base,
      recheck: async ({ claim }) => {
        recheckAttempts += 1;
        if (recheckAttempts === 1) {
          throw new ProviderDiagnosticError('company_gateway_rejected',
            '上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）', 400);
        }
        return { quote: claim };
      },
    };
    const recheckView = await sp.organizeSellingPointExtraction(db, 'recheck-retry', {
      expectedRevision: 0,
      retry: {
        throttleDelaysMs: [41, 83, 127],
        jitter: () => 1,
        sleep: async (ms: number) => { delays.push(ms); },
      },
      concurrency: { initial: 2, max: 2, successStreak: 1 },
    }, recheckModel);
    assert.equal(recheckView.run?.state, 'completed', recheckView.run?.message ?? '复看瞬时拒绝应重试成功');
    assert.equal(recheckAttempts, 2, '复看只重试一次');
    assert.deepEqual(recheckView.run.progress.verification, { completed: 1, total: 1 });
    assert.deepEqual(delays, [41], '复看重试前按同一退避阶梯等待');
    assert.equal(recheckView.run?.counts.modelCalls, 4, '提取 1 + 复看 2 + 整理 1');
  }

  // 公司接口没有指出具体原因的 400 只重试当前核验一次，明确参数错误仍立即停止。
  {
    const { createProviderHttpError } = await import('../lib/script-providers/error-diagnostics.ts');
    for (const scenario of ['once', 'persistent', 'parameter'] as const) {
      const project = 'verify-400-' + scenario;
      seedLiveMixcutProjects({ db }, [project]);
      await importDetailPageImage(db, project, { sourceName: 'verify.jpg', bytes: pageA });
      let attempts = 0;
      const delays: number[] = [];
      const view = await sp.organizeSellingPointExtraction(db, project, {
        expectedRevision: 0, retry: { throttleDelaysMs: [17], jitter: () => 1, sleep: async ms => { delays.push(ms); } },
      }, {
        ...makeModel({
          extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] }),
          organize: facts => [{ title: '坐垫舒适', detail: '坐垫舒适。', factIds: facts.map(fact => fact.id) }],
        }),
        async recheck({ claim }) {
          if (++attempts === 1 || scenario !== 'once') throw createProviderHttpError({
            status: 400, executionScope: 'company', providerName: '公司 DeepSeek',
            body: scenario === 'parameter' ? '{"error":{"param":"temperature"}}' : '{}',
          });
          return { quote: claim };
        },
      });
      assert.equal(view.run?.state, scenario === 'once' ? 'completed' : 'failed', view.run?.message ?? scenario);
      assert.equal(attempts, scenario === 'parameter' ? 1 : 2);
      assert.deepEqual(delays, scenario === 'parameter' ? [] : [17]);
      if (scenario === 'once') assert.equal(view.run.counts.modelCalls, 4);
    }
  }

  // 11. 整理阶段遇到鉴权失败：已有一版可修补分组也必须停，不能拿旧分组修补发布。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['organize-terminal']);
    await importDetailPageImage(db, 'organize-terminal', { sourceName: 'organize-terminal.jpg', bytes: pageA });
    let organizeCalls = 0;
    const terminalModel = makeModel({
      id: 'organize-terminal-selling',
      extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] }),
      recheckQuote: claim => claim,
      organize: facts => {
        organizeCalls += 1;
        if (organizeCalls === 1) {
          return [{ title: '加厚坐垫', detail: '座垫厚 99cm。', factIds: facts.map(fact => fact.id) }];
        }
        throw new ProviderDiagnosticError('auth_failed', '上游鉴权失败', 401);
      },
    });
    const terminalView = await sp.organizeSellingPointExtraction(db, 'organize-terminal',
      { expectedRevision: 0 }, terminalModel);
    assert.equal(terminalView.run?.state, 'failed');
    assert.match(terminalView.run?.message ?? '', /上游鉴权失败/);
    assert.equal(organizeCalls, 2, '第二次整理遇到终止错误后不再调用第三次');
    assert.equal(terminalView.revision, 0, '不可恢复错误不发布半成品');
    assert.equal(terminalView.libraries.length, 0);
  }

  // 11.1 五十多条事实自动分批；合并后每条事实恰好归属一次，数字和限定仍按原文核对。
  {
    seedLiveMixcutProjects({ db }, ['organize-batches-56']);
    await importDetailPageImage(db, 'organize-batches-56', { sourceName: '五十六批.jpg', bytes: pageA });
    const organizeBatches: string[][] = [];
    let recheckCalls = 0;
    const batchModel = makeModel({
      id: 'organize-batches-56-selling',
      extract: async () => manyPointExtraction(56),
      recheckQuote: claim => { recheckCalls += 1; return claim; },
      organize: facts => {
        organizeBatches.push(facts.map(fact => fact.id));
        return facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] }));
      },
    });
    const batched = await sp.organizeSellingPointExtraction(db, 'organize-batches-56',
      { expectedRevision: 0 }, batchModel);
    assert.equal(batched.run?.state, 'completed', batched.run?.message ?? '大批量事实应分批完成');
    assert.equal(organizeBatches.length, 3, '56 条事实按每批不超过 20 条拆成三批');
    assert(organizeBatches.every(batch => batch.length >= 15 && batch.length <= 20),
      `每批应为 15～20 条，实际 ${organizeBatches.map(batch => batch.length).join('/')}`);
    const assigned = organizeBatches.flat();
    assert.deepEqual(assigned, Array.from({ length: 56 }, (_, index) => `F${index + 1}`),
      '全量事实按原顺序恰好交给整理一次');
    assert.equal(new Set(assigned).size, 56, '全量事实无重复归属');
    assert.equal(batched.points.length, 56);
    assert.equal(recheckCalls, 1, '只有带数字的卖点需要复看');
    const numeric = batched.points.find(point => point.factText.includes('12'));
    assert(numeric, '数字事实应完整合并进卖点库');
    assert.match(numeric.detail, /12/);
    assert(batched.points.every(point => point.limits.length === 1), '限定条件随每条事实保留');
  }

  // 真实适配器遇到分组缺字段时带反馈；合组写库后每条事实与原文仍逐字完整。
  {
    register('./typescript-extension-loader.mjs', import.meta.url);
    const { getDb, closeDb } = await import('../lib/db.ts');
    const { resolveSellingPointModel } = await import('../lib/live-mixcut/viral/extract-model.ts');
    const project = 'organized-evidence';
    seedLiveMixcutProjects({ db }, [project]);
    await importDetailPageImage(db, project, { sourceName: '依据.jpg', bytes: pageA });
    const points = Array.from({ length: 5 }, (_, index) => ({
      ...goodLowPoint, title: `部件${index}`, fact: `部件${index}：${'支撑'.repeat(220)}`,
      evidenceQuote: `原文${index}：${'坐垫'.repeat(220)}`,
    }));
    let extractCalls = 0;
    const feedback: Array<string | undefined> = [];
    const originalFetch = globalThis.fetch;
    try {
      getDb().prepare(`INSERT INTO script_providers
        (id,name,baseUrl,apiKey,model,supportsVision,isBuiltin) VALUES (?,?,?,?,?,1,0)`)
        .run(project, '整理测试', 'https://fixture.invalid/v1', 'fixture', 'fixture');
      globalThis.fetch = async (_url, init) => {
        const content = JSON.parse(String(init?.body)).messages[1].content;
        const prompt = JSON.parse(typeof content === 'string' ? content : content[0].text);
        let reply: unknown;
        if (prompt.task === 'extract_detail_page_selling_points') {
          reply = ++extractCalls === 1 ? {} : { sellingPoints: points };
        } else if (prompt.task === 'visual_evidence_closed_question') {
          reply = Array.isArray(prompt.items)
            ? { items: prompt.items.map((item: { itemId: string; claim: string }) => ({ itemId: item.itemId, evidenceQuote: item.claim })) }
            : { quote: prompt.claim };
        } else {
          assert.equal(prompt.task, 'organize_product_selling_points');
          feedback.push(prompt.feedback);
          const valid = { title: '坐垫结构', detail: '支撑坐垫', factIds: points.map((_, i) => `F${i + 1}`) };
          const malformed = { title: '缺少事实引用', detail: '不应进入提示的模型原文' };
          const responses = [[malformed], [valid, malformed], [valid]];
          reply = { sellingPoints: responses[feedback.length - 1] };
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] });
      };
      const model = await resolveSellingPointModel(project);
      const backoffs: number[] = [];
      const view = await sp.organizeSellingPointExtraction(db, project, { expectedRevision: 0,
        retry: { sleep: async ms => { backoffs.push(ms); } },
      }, model);
      assert.equal(view.run?.state, 'completed', view.run?.message ?? '');
      assert.equal(extractCalls, 2);
      assert.equal(backoffs.length, 1, '只有缺少卖点数组的提取响应触发退避');
      assert.equal(feedback.length, 3);
      assert.equal(feedback[0], undefined);
      for (const message of feedback.slice(1)) {
        assert.match(message!, /factIds/);
        assert.doesNotMatch(message!, /不应进入提示的模型原文/);
      }
      assert.equal(view.points.length, 1);
      assert.equal(view.points[0]!.factText, points.map(point => point.fact).join('\n'));
      assert.equal(view.points[0]!.evidence, points.map(point => point.evidenceQuote).join('\n'));
    } finally {
      globalThis.fetch = originalFetch;
      closeDb();
    }
  }

  // 11.2 整体整理只返回推理内容或被截断时，不再拿同一份事实原样重试，而是立即改成分批。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    for (const kind of ['reasoning_only', 'output_truncated'] as const) {
      const project = `organize-${kind}-fallback`;
      seedLiveMixcutProjects({ db }, [project]);
      await importDetailPageImage(db, project, { sourceName: `${kind}.jpg`, bytes: pageA });
      const batchSizes: number[] = [];
      const model = makeModel({
        id: `${project}-selling`,
        extract: async () => manyPointExtraction(24),
        recheckQuote: claim => claim,
        organize: facts => {
          batchSizes.push(facts.length);
          if (batchSizes.length === 1) {
            throw new ProviderDiagnosticError(kind, kind === 'reasoning_only'
              ? '只返回了推理内容，正文为空'
              : '模型输出达到最大 Token 上限被截断', null);
          }
          return facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] }));
        },
      });
      const view = await sp.organizeSellingPointExtraction(db, project, { expectedRevision: 0 }, model);
      assert.equal(view.run?.state, 'completed', view.run?.message ?? `${kind} 应降级分批完成`);
      assert.deepEqual(batchSizes.slice(0, 1), [24], '先尝试整体整理');
      assert.equal(batchSizes.filter(size => size === 24).length, 1, '受限后不得原样重试同一份完整事实');
      assert.equal(batchSizes.slice(1).reduce((sum, size) => sum + size, 0), 24,
        '降级后的批次覆盖全部事实');
      assert.equal(view.points.length, 24);
      assert.deepEqual(view.run.progress.organization, { completed: 2, total: 2, retries: 0 });
    }
  }

  // 11.3 分批后仍输出受限：清晰失败，不修补、不发布，上一版继续可读。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['organize-batch-limited']);
    await importDetailPageImage(db, 'organize-batch-limited', { sourceName: '分批受限.jpg', bytes: pageA });
    const initialModel = makeModel({
      id: 'organize-batch-limited-selling',
      extract: async () => manyPointExtraction(1),
      recheckQuote: claim => claim,
      organize: facts => facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] })),
    });
    const initial = await sp.organizeSellingPointExtraction(db, 'organize-batch-limited',
      { expectedRevision: 0 }, initialModel);
    assert.equal(initial.run?.state, 'completed');
    assert.equal(initial.revision, 1);
    const batchSizes: number[] = [];
    const limitedModel = makeModel({
      id: 'organize-batch-limited-selling',
      extract: async () => manyPointExtraction(56),
      recheckQuote: claim => claim,
      organize: facts => {
        batchSizes.push(facts.length);
        if (batchSizes.length === 2) {
          throw new ProviderDiagnosticError('reasoning_only', '只返回了推理内容，正文为空', null);
        }
        return facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] }));
      },
    });
    const failed = await sp.organizeSellingPointExtraction(db, 'organize-batch-limited',
      { expectedRevision: initial.revision, concurrency: { initial: 2, max: 2 } }, limitedModel);
    assert.equal(failed.run?.state, 'failed');
    assert.deepEqual(batchSizes.slice(0, 2), [19, 19], '第二批复用受限后立即停止，不再发第三批');
    assert.equal(batchSizes.length, 2);
    assert.match(failed.run?.message ?? '', /分批后仍输出受限/);
    assert.match(failed.run?.message ?? '', /未发布卖点库/);
    assert.equal(failed.revision, initial.revision, '失败运行不新增版本');
    assert.equal(failed.library?.id, initial.library?.id, '上一版卖点库仍可读');
    assert.equal(failed.points.length, 1);
    assert.equal(failed.publishedLibraryId ?? null, null);
    const checkedAfterFailure = sp.updateSellingPointChecks(db, 'organize-batch-limited', {
      libraryId: failed.library!.id,
      expectedRevision: failed.revision,
      checks: [{ pointId: failed.points[0]!.id, checked: false }],
      modelIdentity: { id: 'organize-batch-limited-selling', name: '假卖点视觉', model: 'fake-selling/1' },
    });
    assert.equal(checkedAfterFailure.resume.available, true,
      '失败提取后勾选卖点仍应按当前模型保留可继续断点');
  }

  // 11.4 分批中间批遇到鉴权、额度或 451：失败请求只发一次，停止后续批，不修补也不发布。
  {
    const {
      ProviderDiagnosticError, createProviderErrorFromBody, createProviderHttpError,
    } = await import('../lib/script-providers/error-diagnostics.ts');
    const comparisonCount = () => Number((db.prepare(
      'SELECT count(*) AS value FROM live_mixcut_viral_comparisons',
    ).get() as { value: number }).value);
    const terminalCases = [
      {
        name: 'auth',
        error: new ProviderDiagnosticError('auth_failed', '上游鉴权失败', 401),
        expected: /上游鉴权失败/,
      },
      {
        name: 'quota',
        error: createProviderErrorFromBody({
          body: JSON.stringify({ error: { code: 'insufficient_quota', message: 'sk-quota-secret' } }),
          status: 429,
        }),
        expected: /上游额度不足/,
      },
      {
        name: 'content-451',
        error: createProviderHttpError({
          body: JSON.stringify({ error: { message: 'https://signed.example/prompt?token=451' } }),
          status: 451,
        }),
        expected: /上游内容审核拒绝/,
      },
    ] as const;
    for (const terminalCase of terminalCases) {
      const project = `organize-batch-terminal-${terminalCase.name}`;
      seedLiveMixcutProjects({ db }, [project]);
      await importDetailPageImage(db, project, { sourceName: `${terminalCase.name}.jpg`, bytes: pageA });
      const initial = await sp.organizeSellingPointExtraction(db, project, { expectedRevision: 0 }, makeModel({
        id: `${project}-selling`,
        extract: async () => manyPointExtraction(1),
        recheckQuote: claim => claim,
        organize: facts => facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] })),
      }));
      assert.equal(initial.run?.state, 'completed');
      const comparisonsBefore = comparisonCount();
      const batchSizes: number[] = [];
      let failedRequests = 0;
      const terminalModel = makeModel({
        id: `${project}-selling`,
        extract: async () => manyPointExtraction(56),
        recheckQuote: claim => claim,
        organize: facts => {
          batchSizes.push(facts.length);
          if (batchSizes.length === 2) {
            failedRequests += 1;
            throw terminalCase.error;
          }
          return facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] }));
        },
      });
      const failed = await sp.organizeSellingPointExtraction(db, project,
        { expectedRevision: initial.revision, concurrency: { initial: 2, max: 2 }, retry: { sleep: async () => {} } }, terminalModel);
      assert.equal(failed.run?.state, 'failed', `${terminalCase.name} 应失败收尾`);
      assert.match(failed.run?.message ?? '', terminalCase.expected);
      assert.deepEqual(batchSizes, [19, 19], `${terminalCase.name} 在第二批判定终止后不再发第三批`);
      assert.equal(failedRequests, 1, `${terminalCase.name} 的终止请求只发生一次`);
      assert.equal(failed.revision, initial.revision, `${terminalCase.name} 不新增卖点库版本`);
      assert.equal(failed.library?.id, initial.library?.id, `${terminalCase.name} 保留上一版可读`);
      assert.equal(failed.points.length, 1);
      assert.equal(failed.publishedLibraryId ?? null, null, `${terminalCase.name} 不发布半成品`);
      assert.equal(comparisonCount(), comparisonsBefore, `${terminalCase.name} 不触发新的自动对照`);
      const serialized = JSON.stringify({ message: failed.run?.message, errors: failed.run?.errors });
      assert.doesNotMatch(serialized, /sk-quota-secret|signed\.example|token=451/,
        `${terminalCase.name} 不泄露上游正文或签名链接`);
    }
  }

  // 11.5 分批中的瞬时错误沿用 02 的抖动退避；失败的真实整理请求也计入运行调用数。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['organize-batch-retry']);
    await importDetailPageImage(db, 'organize-batch-retry', { sourceName: '分批重试.jpg', bytes: pageA });
    let extractCalls = 0;
    let recheckCalls = 0;
    let organizeCalls = 0;
    const delays: number[] = [];
    const retryModel = makeModel({
      id: 'organize-batch-retry-selling',
      extract: async () => {
        extractCalls += 1;
        return manyPointExtraction(56);
      },
      recheckQuote: claim => {
        recheckCalls += 1;
        return claim;
      },
      organize: facts => {
        organizeCalls += 1;
        if (organizeCalls === 3) {
          throw new ProviderDiagnosticError('invalid_json', '返回了无效 JSON，请让模型只输出一个完整 JSON 对象后重试。');
        }
        return facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] }));
      },
    });
    const retried = await sp.organizeSellingPointExtraction(db, 'organize-batch-retry', {
      expectedRevision: 0,
      retry: {
        transientDelaysMs: [29],
        maxTransientRetries: 1,
        jitter: () => 1,
        sleep: async (ms: number) => { delays.push(ms); },
      },
    }, retryModel);
    assert.equal(retried.run?.state, 'completed', retried.run?.message ?? '分批瞬时错误应退避重试');
    assert.deepEqual(delays, [29], '按 02 的瞬时错误阶梯带抖动等待');
    assert.equal(organizeCalls, 4, '第二批失败一次后重试，其他两批只处理一次');
    assert.deepEqual(retried.run.progress.organization, { completed: 3, total: 3, retries: 1 });
    assert.equal(retried.run?.counts.modelCalls, extractCalls + recheckCalls + organizeCalls,
      '每次真实模型调用（含失败请求）都准确计入运行调用数');
    assert.equal(retried.points.length, 56);
  }

  // 12. 单页批次断点：首批成功、次批终止；显式续提只补缺批并按原切片顺序合并。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['batch-resume']);
    const longBytes = await imageBytes(1200, 7000, '#7a8f63');
    await importDetailPageImage(db, 'batch-resume', { sourceName: '批次断点.jpg', bytes: longBytes });
    const firstPoint: ViralRawPageExtraction['points'][number] = {
      title: '坐垫结构', fact: '坐垫采用舒适结构', evidenceQuote: '坐垫采用舒适结构',
      tileRefs: ['tile_1'], limits: [], confidence: 'medium',
    };
    const secondPoint: ViralRawPageExtraction['points'][number] = {
      title: '靠背结构', fact: '靠背采用支撑结构', evidenceQuote: '靠背采用支撑结构',
      tileRefs: ['tile_7'], limits: [], confidence: 'medium',
    };
    const firstAttempts: Array<{ start: number; calls: number }> = [];
    const firstModel = makeModel({
      id: 'batch-resume-selling',
      extract: async input => {
        firstAttempts.push({ start: input.startIndex, calls: firstAttempts.length + 1 });
        if (input.startIndex === 1) {
          return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [firstPoint] };
        }
        throw new ProviderDiagnosticError('server_error', '上游服务暂时不可用', 503);
      },
      organize: () => [{ title: '不应整理', detail: '不应整理。', factIds: ['F1'] }],
    });
    const failed = await sp.organizeSellingPointExtraction(db, 'batch-resume', {
      expectedRevision: 0,
      concurrency: { initial: 1, max: 1 },
      retry: { transientDelaysMs: [13], maxTransientRetries: 1, jitter: () => 1, sleep: async () => {} },
    }, firstModel);
    assert.equal(failed.run?.state, 'failed');
    assert.deepEqual(firstAttempts.map(item => item.start), [1, 7, 7], '首批成功后次批短退避耗尽');
    assert.equal(failed.revision, 0);
    const persisted = db.prepare('SELECT settingsJson,progressJson FROM live_mixcut_viral_extract_runs WHERE id=?')
      .get(failed.run!.id) as { settingsJson: string; progressJson: string };
    const persistedSettings = JSON.parse(persisted.settingsJson) as {
      checkpointVersion?: number; tiling?: { batchSize?: number };
      pages?: Array<{ tilePlanFingerprint?: string }>;
    };
    const persistedProgress = JSON.parse(persisted.progressJson) as {
      checkpointVersion?: number;
      batches?: Record<string, { tileCount?: number; result?: { points?: Array<{ title?: string }> } }>;
    };
    assert.equal(persistedSettings.checkpointVersion, 1);
    assert.equal(persistedSettings.tiling?.batchSize, 6);
    assert.match(persistedSettings.pages?.[0]?.tilePlanFingerprint ?? '', /^[0-9a-f]{64}$/);
    assert.equal(persistedProgress.checkpointVersion, 1);
    assert.equal(persistedProgress.batches?.['0:1']?.tileCount, 6);
    assert.equal(persistedProgress.batches?.['0:1']?.result?.points?.[0]?.title, '坐垫结构');

    const resumedCalls: number[] = [];
    let organizedTitles: string[] = [];
    const resumedModel = makeModel({
      id: 'batch-resume-selling',
      extract: async input => {
        resumedCalls.push(input.startIndex);
        return { productName: '', category: '', brand: '', points: [secondPoint] };
      },
      organize: facts => {
        organizedTitles = facts.map(fact => fact.title);
        return [{ title: '坐垫与靠背结构', detail: '详情页已列明。', factIds: facts.map(fact => fact.id) }];
      },
    });
    const resumed = await sp.organizeSellingPointExtraction(db, 'batch-resume', {
      expectedRevision: failed.revision,
      intent: { mode: 'resume', runId: failed.run!.id },
      concurrency: { initial: 1, max: 1 },
      retry: { sleep: async () => {} },
    }, resumedModel);
    assert.equal(resumed.run?.state, 'completed', resumed.run?.message ?? '批次续提应完成');
    assert.deepEqual(resumedCalls, [7], '续提不重看已成功的首批');
    assert.deepEqual(organizedTitles, ['坐垫结构', '靠背结构'], '按页内切片原序合并');
    assert.equal(resumed.revision, 1);
  }

  // 无卖点的切片是有效断点；缺少数组的模型回答和历史断点都必须补读。
  {
    const project = 'malformed-checkpoint';
    seedLiveMixcutProjects({ db }, [project]);
    await importDetailPageImage(db, project, { sourceName: '两批.jpg', bytes: await imageBytes(1200, 7000, '#aae') });
    const starts: number[] = [];
    const model = makeModel({
      extract: async ({ startIndex }) => {
        starts.push(startIndex);
        return (startIndex === 1 ? { sellingPoints: [] } : {}) as ViralRawPageExtraction;
      },
    });
    const options = { expectedRevision: 0, concurrency: { initial: 1, max: 1 },
      retry: { maxTransientRetries: 1, sleep: async () => {} } };
    const failed = await sp.organizeSellingPointExtraction(db, project, options, model);
    assert.equal(failed.run?.state, 'failed');
    assert.match(failed.run!.message!, /无效 JSON/);
    assert.deepEqual(starts, [1, 7, 7]);
    const runId = failed.run!.id;
    const row = db.prepare('SELECT progressJson FROM live_mixcut_viral_extract_runs WHERE id=?').get(runId) as { progressJson: string };
    const progress = JSON.parse(row.progressJson);
    assert.deepEqual(Object.keys(progress.batches), ['0:1']);
    assert.deepEqual(progress.batches['0:1'].result.points, []);
    assert.deepEqual(progress.pageResults, {});
    progress.pageResults['0'] = {};
    progress.batches['0:7'] = { pageIndex: 0, startIndex: 7, tileCount: progress.tiles.total - 6, result: {} };
    db.prepare('UPDATE live_mixcut_viral_extract_runs SET progressJson=? WHERE id=?').run(JSON.stringify(progress), runId);
    starts.length = 0;
    const resumed = await sp.organizeSellingPointExtraction(db, project, {
      ...options, intent: { mode: 'resume', runId },
    }, makeModel({
      extract: async ({ startIndex }) => { starts.push(startIndex); return manyPointExtraction(1); },
      organize: facts => facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] })),
    }));
    assert.equal(resumed.run?.state, 'completed', resumed.run?.message ?? '');
    assert.deepEqual(starts, [7]);
  }

  // 12.1 显式 fresh 忽略兼容断点，仍从第一批重看全部切片。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['fresh-checkpoint']);
    const freshBytes = await imageBytes(1200, 7000, '#8a7aa0');
    await importDetailPageImage(db, 'fresh-checkpoint', { sourceName: '主动重提.jpg', bytes: freshBytes });
    const freshPoint: ViralRawPageExtraction['points'][number] = {
      title: '坐垫结构', fact: '坐垫采用舒适结构', evidenceQuote: '坐垫采用舒适结构',
      tileRefs: ['tile_1'], limits: [], confidence: 'medium',
    };
    const failed = await sp.organizeSellingPointExtraction(db, 'fresh-checkpoint', {
      expectedRevision: 0,
      concurrency: { initial: 1, max: 1 },
      retry: { sleep: async () => {} },
    }, makeModel({
      id: 'fresh-checkpoint-selling',
      extract: async input => {
        if (input.startIndex === 1) {
          return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [freshPoint] };
        }
        throw new ProviderDiagnosticError('content_rejected', '上游内容审核拒绝', 451);
      },
    }));
    assert.equal(failed.run?.state, 'failed');

    const freshStarts: number[] = [];
    const fresh = await sp.organizeSellingPointExtraction(db, 'fresh-checkpoint', {
      expectedRevision: 0,
      intent: { mode: 'fresh' },
      concurrency: { initial: 1, max: 1 },
      retry: { sleep: async () => {} },
    }, makeModel({
      id: 'fresh-checkpoint-selling',
      extract: async input => {
        freshStarts.push(input.startIndex);
        return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [freshPoint] };
      },
      organize: facts => [{ title: '坐垫舒适', detail: '详情页已列明。', factIds: facts.map(fact => fact.id) }],
    }));
    assert.equal(fresh.run?.state, 'completed');
    assert.deepEqual(freshStarts, [1, 7], '显式重新提取不跳过任何兼容批次');
  }

  // 13. 62 条原始卖点无损回读；显式续提跳过提取，旧 pageResults-only 记录仍兼容。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    const pointsForBatch = (startIndex: number): ViralRawPageExtraction => ({
      productName: startIndex === 1 ? '云朵沙发 A100' : '',
      category: startIndex === 1 ? '沙发' : '',
      brand: startIndex === 1 ? '云朵家居' : '',
      points: Array.from({ length: 31 }, (_, offset) => {
        const ordinalValue = (startIndex - 1) * 31 + offset + 1;
        const id = ordinalValue.toString(36).toUpperCase();
        return {
          title: `卖点${id}`,
          fact: `${ordinalValue}号详情页说明${id}`,
          evidenceQuote: `${ordinalValue}号详情页说明${id}`,
          tileRefs: [`tile_${(ordinalValue % 7) + 1}`],
          limits: [{ kind: 'other', text: `限定${id}` }],
          confidence: 'medium',
        };
      }),
    });
    seedLiveMixcutProjects({ db }, ['checkpoint-62']);
    const longBytes = await imageBytes(1200, 7000, '#6d7fa2');
    await importDetailPageImage(db, 'checkpoint-62', { sourceName: '62条.jpg', bytes: longBytes });
    const terminalModel = makeModel({
      id: 'checkpoint-62-selling',
      extract: async input => pointsForBatch(input.startIndex),
      recheckQuote: claim => claim,
      organize: () => { throw new ProviderDiagnosticError('auth_failed', '上游鉴权失败', 401); },
    });
    const failed = await sp.organizeSellingPointExtraction(db, 'checkpoint-62', {
      expectedRevision: 0,
      concurrency: { initial: 1, max: 1 },
      retry: { sleep: async () => {} },
    }, terminalModel);
    assert.equal(failed.run?.state, 'failed');
    assert.equal(failed.run?.counts.rawPoints, 62, '两批合计 62 条原始卖点');
    assert.equal(failed.revision, 0);
    const resumeMeta = sp.readSellingPointsView(db, 'checkpoint-62', undefined,
      { id: 'checkpoint-62-selling', name: '假卖点视觉', model: 'fake-selling/1' }).resume;
    assert.equal(resumeMeta.available, true);
    assert.equal(resumeMeta.runId, failed.run!.id);
    assert.equal(resumeMeta.sourceMatches, true);
    assert.equal(resumeMeta.modelMatches, true);

    const checkpoint = db.prepare('SELECT settingsJson,progressJson FROM live_mixcut_viral_extract_runs WHERE id=?')
      .get(failed.run!.id) as { settingsJson: string; progressJson: string };
    const updateCheckpoint = db.prepare('UPDATE live_mixcut_viral_extract_runs SET settingsJson=?,progressJson=? WHERE id=?');
    for (const [settingsVersion, progressVersion] of [[2, 2], [1, 2]]) {
      updateCheckpoint.run(JSON.stringify({ ...JSON.parse(checkpoint.settingsJson), checkpointVersion: settingsVersion }),
        JSON.stringify({ ...JSON.parse(checkpoint.progressJson), checkpointVersion: progressVersion }), failed.run!.id);
      assert.equal(sp.readSellingPointsView(db, 'checkpoint-62', undefined, terminalModel).resume.available, false);
      await assert.rejects(() => sp.organizeSellingPointExtraction(db, 'checkpoint-62', {
        expectedRevision: 0, intent: { mode: 'resume', runId: failed.run!.id },
      }, terminalModel), /断点版本不兼容/);
    }
    updateCheckpoint.run(checkpoint.settingsJson, checkpoint.progressJson, failed.run!.id);

    let wrongCalls = 0;
    const wrongModel = makeModel({
      id: 'checkpoint-62-other-model',
      extract: async () => {
        wrongCalls += 1;
        return pointsForBatch(1);
      },
    });
    await assert.rejects(() => sp.organizeSellingPointExtraction(db, 'checkpoint-62', {
      expectedRevision: 0,
      intent: { mode: 'resume', runId: failed.run!.id },
    }, wrongModel), /不能继续提取.*模型/);
    assert.equal(wrongCalls, 0, '模型不兼容时任何模型调用都不发');

    let resumedExtractCalls = 0;
    const resumedFactIds: string[] = [];
    const resumedModel = makeModel({
      id: 'checkpoint-62-selling',
      extract: async () => {
        resumedExtractCalls += 1;
        return pointsForBatch(1);
      },
      recheckQuote: claim => claim,
      organize: facts => {
        resumedFactIds.push(...facts.map(fact => fact.id));
        return [{ title: '事实集', detail: '详情页已列明。', factIds: facts.map(fact => fact.id) }];
      },
    });
    const resumed = await sp.organizeSellingPointExtraction(db, 'checkpoint-62', {
      expectedRevision: 0,
      intent: { mode: 'resume', runId: failed.run!.id },
      concurrency: { initial: 1, max: 1 },
      retry: { sleep: async () => {} },
    }, resumedModel);
    assert.equal(resumed.run?.state, 'completed', resumed.run?.message ?? '62 条续提应完成');
    assert.equal(resumedExtractCalls, 0, '整页已保存时续提不再看图');
    assert.deepEqual(resumedFactIds, Array.from({ length: 62 }, (_, index) => `F${index + 1}`),
      '62 条全部进入同一套证据门禁');
    assert.equal(resumed.run?.counts.rawPoints, 62);
    assert.equal(sp.readSellingPointsView(db, 'checkpoint-62', undefined,
      { id: 'checkpoint-62-selling', name: '假卖点视觉', model: 'fake-selling/1' }).resume.available, false,
    '成功后不再提供继续按钮');
    assert.match(resumed.points[0]!.factText, /详情页说明/, '目标卖点事实被保存');
    assert.match(resumed.points[0]!.factText, /详情页说明/, '事实正文保留');

    const staleCallsBefore = wrongCalls;
    await assert.rejects(() => sp.organizeSellingPointExtraction(db, 'checkpoint-62', {
      expectedRevision: resumed.revision,
      intent: { mode: 'resume', runId: failed.run!.id },
    }, resumedModel), /不能继续提取/);
    assert.equal(wrongCalls, staleCallsBefore, '最新成功后旧续提请求不发模型调用');

    let freshExtractCalls = 0;
    const freshModel = makeModel({
      id: 'checkpoint-62-selling',
      extract: async input => {
        freshExtractCalls += 1;
        return pointsForBatch(input.startIndex);
      },
      recheckQuote: claim => claim,
      organize: facts => [{ title: '事实集', detail: '详情页已列明。', factIds: facts.map(fact => fact.id) }],
    });
    const fresh = await sp.organizeSellingPointExtraction(db, 'checkpoint-62', {
      expectedRevision: resumed.revision,
      retry: { sleep: async () => {} },
    }, freshModel);
    assert.equal(fresh.run?.state, 'completed');
    assert.equal(freshExtractCalls, 2, '旧客户端在最新成功之后必须从头提取，不能回溯旧失败');

    // 旧记录只有 pageResults，没有批次/切片版本字段，也要能无损续提。
    seedLiveMixcutProjects({ db }, ['legacy-62']);
    const legacyImage = await importDetailPageImage(db, 'legacy-62', { sourceName: '旧格式62条.jpg', bytes: longBytes });
    const sourceFingerprint = detailPageSourceFingerprint(db, 'legacy-62');
    const legacyPage = {
      productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居',
      points: Array.from({ length: 62 }, (_, index) => {
        const ordinalValue = index + 1;
        const id = ordinalValue.toString(36).toUpperCase();
        return {
          title: `卖点${id}`, fact: `${ordinalValue}号详情页说明${id}`,
          evidenceQuote: `${ordinalValue}号详情页说明${id}`,
          tileRefs: [`tile_${(ordinalValue % 7) + 1}`], limits: [{ kind: 'other', text: `限定${id}` }],
          confidence: 'medium',
        };
      }),
    };
    const legacyAt = new Date(Date.now() - 60_000).toISOString();
    db.prepare(`INSERT INTO live_mixcut_viral_extract_runs
      (id,projectId,libraryId,state,phase,settingsJson,progressJson,countsJson,errorsJson,callCount,message,startedAt,updatedAt)
      VALUES ('legacy-62-run','legacy-62',NULL,'failed','organize',? ,? ,'{}','[]',0,'旧记录',?,?)`)
      .run(JSON.stringify({
        sourceFingerprint,
        model: { id: 'checkpoint-62-selling', name: '假卖点视觉', model: 'fake-selling/1' },
        pages: [{ pageIndex: 0, contentFingerprint: legacyImage.image.contentFingerprint, filename: '旧格式62条.jpg' }],
      }), JSON.stringify({
        phase: 'organize', pages: { completed: 1, total: 1 }, tiles: { completed: 8, total: 8 },
        reusedPages: 0, pageResults: { 0: legacyPage },
      }), legacyAt, legacyAt);
    let legacyExtractCalls = 0;
    const legacyFactIds: string[] = [];
    const legacyModel = makeModel({
      id: 'checkpoint-62-selling',
      extract: async () => {
        legacyExtractCalls += 1;
        return { productName: '', category: '', brand: '', points: [] };
      },
      recheckQuote: claim => claim,
      organize: facts => {
        legacyFactIds.push(...facts.map(fact => fact.id));
        return [{ title: '事实集', detail: '详情页已列明。', factIds: facts.map(fact => fact.id) }];
      },
    });
    const legacyView = await sp.organizeSellingPointExtraction(db, 'legacy-62', {
      expectedRevision: 0,
      intent: { mode: 'resume', runId: 'legacy-62-run' },
      retry: { sleep: async () => {} },
    }, legacyModel);
    assert.equal(legacyView.run?.state, 'completed', legacyView.run?.message ?? '旧 pageResults 应可续提');
    assert.equal(legacyExtractCalls, 0, '旧整页结果不需要重新看图');
    assert.deepEqual(legacyFactIds, Array.from({ length: 62 }, (_, index) => `F${index + 1}`),
      '旧 pageResults 回读不再被 40 条截断，分批后仍覆盖全部 62 条');
  }

  // 14. 详情页顺序变化后断点失效；显式续提在模型调用前拒绝。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    seedLiveMixcutProjects({ db }, ['stale-source']);
    const pageOne = await importDetailPageImage(db, 'stale-source', { sourceName: '顺序-1.jpg', bytes: pageA });
    const pageTwo = await importDetailPageImage(db, 'stale-source', { sourceName: '顺序-2.jpg', bytes: pageB });
    const firstRunBase = makeModel({
      id: 'stale-source-selling',
      extract: async input => {
        if (input.pageIndex === 0) {
          return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [
            { ...goodLowPoint, title: '坐垫结构', fact: '坐垫采用舒适结构', evidenceQuote: '坐垫采用舒适结构' },
          ] };
        }
        throw new ProviderDiagnosticError('content_rejected', '上游内容审核拒绝', 451);
      },
    });
    const firstRunModel: ViralSellingPointVisionModel = { ...firstRunBase, executionScope: 'company' };
    const failed = await sp.organizeSellingPointExtraction(db, 'stale-source', {
      expectedRevision: 0,
      concurrency: { initial: 1, max: 1 },
      retry: { sleep: async () => {} },
    }, firstRunModel);
    assert.equal(failed.run?.state, 'failed');
    assert.equal(failed.run?.progress.reusedPages, 0);
    let scopeCalls = 0;
    const scopeModel: ViralSellingPointVisionModel = { ...makeModel({
      id: 'stale-source-selling',
      extract: async () => {
        scopeCalls += 1;
        return { productName: '', category: '', brand: '', points: [] };
      },
    }), executionScope: 'external' };
    await assert.rejects(() => sp.organizeSellingPointExtraction(db, 'stale-source', {
      expectedRevision: failed.revision,
      intent: { mode: 'resume', runId: failed.run!.id },
      retry: { sleep: async () => {} },
    }, scopeModel), /不能继续提取.*运行方式/);
    assert.equal(scopeCalls, 0, 'executionScope 变化后不发起看图请求');
    db.transaction(() => {
      db.prepare('UPDATE live_mixcut_viral_detail_images SET sortOrder=1 WHERE id=?').run(pageOne.image.id);
      db.prepare('UPDATE live_mixcut_viral_detail_images SET sortOrder=0 WHERE id=?').run(pageTwo.image.id);
    }).immediate();
    let staleCalls = 0;
    const staleModel = makeModel({
      id: 'stale-source-selling',
      extract: async () => {
        staleCalls += 1;
        return { productName: '', category: '', brand: '', points: [] };
      },
    });
    await assert.rejects(() => sp.organizeSellingPointExtraction(db, 'stale-source', {
      expectedRevision: failed.revision,
      intent: { mode: 'resume', runId: failed.run!.id },
      retry: { sleep: async () => {} },
    }, staleModel), /不能继续提取.*详情页/);
    assert.equal(staleCalls, 0, '页面顺序变化后不再发起任何看图请求');
  }

  // 15. 终态保护：运行已被标为停止后，在飞批次不得复活运行或发布新版。
  {
    seedLiveMixcutProjects({ db }, ['cas-terminal']);
    const longBytes = await imageBytes(1200, 7000, '#a86a6a');
    await importDetailPageImage(db, 'cas-terminal', { sourceName: '终态.jpg', bytes: longBytes });
    const releases: Array<() => void> = [];
    let calls = 0;
    const heldModel = makeModel({
      id: 'cas-terminal-selling',
      extract: async input => {
        calls += 1;
        await new Promise<void>(resolve => { releases.push(resolve); });
        return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [
          { ...goodLowPoint, title: `坐垫结构${input.startIndex}`, fact: `坐垫采用舒适结构${input.startIndex}`,
            evidenceQuote: `坐垫采用舒适结构${input.startIndex}`, tileRefs: [`tile_${input.startIndex}`] },
        ] };
      },
      organize: facts => [{ title: '坐垫结构', detail: '详情页已列明。', factIds: facts.map(fact => fact.id) }],
    });
    const runningPromise = sp.organizeSellingPointExtraction(db, 'cas-terminal', {
      expectedRevision: 0,
      concurrency: { initial: 2, max: 2 },
      retry: { sleep: async () => {} },
    }, heldModel);
    await waitFor(() => calls === 2, '两个批次都在飞');
    const running = sp.readSellingPointsView(db, 'cas-terminal').run!;
    db.prepare("UPDATE live_mixcut_viral_extract_runs SET state='cancelled',message=?,updatedAt=? WHERE id=? AND state='running'")
      .run('外部已停止', new Date().toISOString(), running.id);
    for (const release of releases) release();
    const settled = await runningPromise;
    assert.equal(settled.run?.state, 'cancelled', '在飞结果不得把已停止运行改回完成');
    assert.equal(settled.revision, 0);
    assert.equal(settled.publishedLibraryId ?? null, null);
  }

  // 鉴权失败打断另一批的退避，已发出的第三批仍可成功落盘，第四批不派发。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    const project = 'terminal-during-backoff';
    seedLiveMixcutProjects({ db }, [project]);
    await importDetailPageImage(db, project, { sourceName: '四批.jpg', bytes: parallelBytes });
    const sleeping = Promise.withResolvers<void>();
    const releaseLateBatch = Promise.withResolvers<void>();
    const starts: number[] = [];
    let interrupted = false;
    const model = makeModel({
      extract: async ({ startIndex, signal }) => {
        starts.push(startIndex);
        if (startIndex === 1) throw new ProviderDiagnosticError('rate_limited', '上游限流');
        if (startIndex === 7) {
          await sleeping.promise;
          throw new ProviderDiagnosticError('auth_failed', '上游鉴权失败');
        }
        await releaseLateBatch.promise;
        signal.throwIfAborted();
        return manyPointExtraction(1);
      },
    });
    const failed = await sp.organizeSellingPointExtraction(db, project, {
      expectedRevision: 0, concurrency: { initial: 3, max: 3 },
      retry: { sleep: async (_ms, signal) => {
        sleeping.resolve();
        try { await delay(1_000, undefined, { signal }); }
        finally { interrupted = signal.aborted; releaseLateBatch.resolve(); }
      } },
    }, model);
    assert.equal(interrupted, true, '终止错误应立即中断退避');
    assert.equal(failed.run?.state, 'failed');
    assert.match(failed.run!.message!, /鉴权失败/);
    assert.deepEqual(starts, [1, 7, 13]);
    starts.length = 0;
    const resumed = await sp.organizeSellingPointExtraction(db, project, {
      expectedRevision: 0, intent: { mode: 'resume', runId: failed.run!.id }, concurrency: { initial: 1, max: 1 },
    }, makeModel({
      extract: async ({ startIndex }) => { starts.push(startIndex); return manyPointExtraction(0); },
      organize: facts => facts.map(fact => ({ title: fact.title, detail: fact.fact, factIds: [fact.id] })),
    }));
    assert.equal(resumed.run?.state, 'completed', resumed.run?.message ?? '');
    assert.deepEqual(starts, [1, 7, 19]);
    assert.equal(resumed.points.length, 1, '终止后由在飞响应写入的卖点随续提发布');
  }

  // 16. 复看 quote=null 只排除单条；鉴权失败必须终止整轮并保留上一版。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    const lowPoint: ViralRawPageExtraction['points'][number] = {
      title: '坐垫舒适', fact: '坐垫采用舒适结构', evidenceQuote: '坐垫采用舒适结构',
      tileRefs: ['tile_1'], limits: [], confidence: 'medium',
    };
    seedLiveMixcutProjects({ db }, ['recheck-outcomes']);
    await importDetailPageImage(db, 'recheck-outcomes', { sourceName: '复看结果.jpg', bytes: pageA });
    const initialModel = makeModel({
      id: 'recheck-outcomes-selling',
      extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] }),
      recheckQuote: claim => claim,
      organize: facts => [{ title: '加厚坐垫', detail: '座垫厚 12 厘米。', factIds: facts.map(fact => fact.id) }],
    });
    const initial = await sp.organizeSellingPointExtraction(db, 'recheck-outcomes', { expectedRevision: 0 }, initialModel);
    assert.equal(initial.run?.state, 'completed');
    assert.equal(initial.revision, 1);

    let organizeCalls = 0;
    let recheckCalls = 0;
    const quoteNullModel = makeModel({
      id: 'recheck-outcomes-selling',
      extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居',
        points: [goodLowPoint, lowPoint] }),
      organize: facts => {
        organizeCalls += 1;
        return [{ title: '坐垫舒适', detail: '坐垫采用舒适结构。', factIds: facts.map(fact => fact.id) }];
      },
    });
    const quoteNullView: ViralSellingPointVisionModel = {
      ...quoteNullModel,
      recheck: async () => { recheckCalls += 1; return { quote: null }; },
    };
    const quoted = await sp.organizeSellingPointExtraction(db, 'recheck-outcomes',
      { expectedRevision: initial.revision }, quoteNullView);
    assert.equal(quoted.run?.state, 'completed', quoted.run?.message ?? '单条无原文只排除该条');
    assert.equal(quoted.points.length, 1);
    assert.deepEqual(quoted.run.progress.verification, { completed: 1, total: 1 }, '排除无原文的一条也算核验完毕');
    assert.equal(quoted.points[0]!.title, '坐垫舒适');
    assert.equal(recheckCalls, 1);
    assert.equal(organizeCalls, 1);

    let terminalOrganizeCalls = 0;
    let terminalRecheckCalls = 0;
    const terminalModel: ViralSellingPointVisionModel = {
      ...makeModel({
        id: 'recheck-outcomes-selling',
        extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居',
          points: [goodLowPoint, lowPoint] }),
        organize: facts => {
          terminalOrganizeCalls += 1;
          return [{ title: '不应发布', detail: '不应发布。', factIds: facts.map(fact => fact.id) }];
        },
      }),
      recheck: async () => {
        terminalRecheckCalls += 1;
        throw new ProviderDiagnosticError('auth_failed', '上游鉴权失败', 401);
      },
    };
    const terminal = await sp.organizeSellingPointExtraction(db, 'recheck-outcomes',
      { expectedRevision: quoted.revision }, terminalModel);
    assert.equal(terminal.run?.state, 'failed');
    assert.match(terminal.run?.message ?? '', /上游鉴权失败/);
    assert.equal(terminal.revision, quoted.revision, '失败运行保留上一版可读');
    assert.equal(terminal.library?.id, quoted.library?.id);
    assert.equal(terminal.points.length, 1);
    assert.equal(terminalRecheckCalls, 1, '终止类复看错误只发一次');
    assert.equal(terminalOrganizeCalls, 0, '复看终止后不再进入整理');
  }

  // 17. 未知模型异常在提取、复看、整理都只落本地安全提示，不回显提示词/密钥/签名 URL。
  {
    const rawSecret = '一句普通中文台词 提示词 sk-test-secret https://signed.example/a?token=abc';
    const assertSafe = (view: typeof spView, stage: string) => {
      const serialized = JSON.stringify({ message: view.run?.message, errors: view.run?.errors });
      assert.doesNotMatch(serialized, /普通中文台词|sk-test-secret|signed\.example|token=abc/, `${stage} 不得泄露原始异常`);
      assert.match(view.run?.message ?? '', /上游未提供可安全识别的原因/, `${stage} 使用统一安全提示`);
    };
    seedLiveMixcutProjects({ db }, ['safe-extract']);
    await importDetailPageImage(db, 'safe-extract', { sourceName: '安全提取.jpg', bytes: pageA });
    const extractSafe = await sp.organizeSellingPointExtraction(db, 'safe-extract', { expectedRevision: 0 },
      makeModel({ id: 'safe-extract-selling', extract: async () => { throw new Error(rawSecret); } }));
    assert.equal(extractSafe.run?.state, 'failed');
    assertSafe(extractSafe, '提取');

    seedLiveMixcutProjects({ db }, ['safe-recheck']);
    await importDetailPageImage(db, 'safe-recheck', { sourceName: '安全复看.jpg', bytes: pageA });
    const recheckModel = makeModel({
      id: 'safe-recheck-selling',
      extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] }),
      organize: () => [{ title: '不应整理', detail: '不应整理。', factIds: ['F1'] }],
    });
    const recheckSafe = await sp.organizeSellingPointExtraction(db, 'safe-recheck', { expectedRevision: 0 },
      { ...recheckModel, recheck: async () => { throw new Error(rawSecret); } });
    assert.equal(recheckSafe.run?.state, 'failed');
    assertSafe(recheckSafe, '复看');

    seedLiveMixcutProjects({ db }, ['safe-organize']);
    await importDetailPageImage(db, 'safe-organize', { sourceName: '安全整理.jpg', bytes: pageA });
    const organizeSafe = await sp.organizeSellingPointExtraction(db, 'safe-organize', { expectedRevision: 0 },
      makeModel({
        id: 'safe-organize-selling',
        extract: async () => ({ productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [goodLowPoint] }),
        recheckQuote: claim => claim,
        organize: () => { throw new Error(rawSecret); },
      }));
    assert.equal(organizeSafe.run?.state, 'failed');
    assertSafe(organizeSafe, '整理');
  }

  // 18. 自适应并发：首批 400001 后在飞排空，新请求并发减半；连续成功恢复到上限。
  {
    const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
    const concurrencyBytes = await imageBytes(1200, 30000, '#6f8a9e');
    const runConcurrencyProject = async (project: string, initial: number, successStreak: number) => {
      seedLiveMixcutProjects({ db }, [project]);
      await importDetailPageImage(db, project, { sourceName: `${project}.jpg`, bytes: concurrencyBytes });
      let active = 0;
      let failed = false;
      let firstAttempt = true;
      let maxAfterFailure = 0;
      let startsAfterFailure = 0;
      const retryDelays: number[] = [];
      const concurrencyPoint: ViralRawPageExtraction['points'][number] = {
        title: '坐垫舒适', fact: '坐垫采用舒适结构', evidenceQuote: '坐垫采用舒适结构',
        tileRefs: ['tile_1'], limits: [], confidence: 'medium',
      };
      const model: ViralSellingPointVisionModel = {
        id: `${project}-selling`,
        name: '并发假模型',
        model: 'fake-concurrency/1',
        extract: async input => {
          active += 1;
          if (failed) {
            maxAfterFailure = Math.max(maxAfterFailure, active);
            startsAfterFailure += 1;
          }
          await sleep(20);
          try {
            if (input.startIndex === 1 && firstAttempt) {
              firstAttempt = false;
              failed = true;
              throw new ProviderDiagnosticError('company_gateway_rejected',
                '上游网关拒绝请求，可能为通道瞬时异常或参数不被接受（400001）', 400);
            }
            return { productName: '云朵沙发 A100', category: '沙发', brand: '云朵家居', points: [concurrencyPoint] };
          } finally {
            active -= 1;
          }
        },
        recheck: async ({ claim }) => ({ quote: claim }),
        organize: async ({ facts }) => [{ title: '事实集', detail: '详情页已列明。', factIds: facts.map(fact => fact.id) }],
      };
      const view = await sp.organizeSellingPointExtraction(db, project, {
        expectedRevision: 0,
        concurrency: { initial, max: initial, successStreak, throttleDedupeMs: 0 },
        retry: {
          throttleDelaysMs: [19],
          jitter: () => 1,
          sleep: async (ms: number) => { retryDelays.push(ms); },
        },
      }, model);
      assert.equal(view.run?.state, 'completed', `${project} 应完成：${view.run?.message ?? '无消息'}`);
      return { maxAfterFailure, startsAfterFailure, retryDelays };
    };

    const throttled = await runConcurrencyProject('retry-concurrency-half', 4, 100);
    assert(throttled.startsAfterFailure >= 1, '重试和后续批次在失败后仍会继续派发');
    assert(throttled.maxAfterFailure <= 2, `在飞排空后并发降至半速，实际 ${throttled.maxAfterFailure}`);
    assert.deepEqual(throttled.retryDelays, [19]);

    const recovered = await runConcurrencyProject('retry-concurrency-recover', 2, 1);
    assert.equal(recovered.maxAfterFailure, 2, '连续成功后恢复回原并发上限');
  }

  console.log('viral-selling-points: 切片计划、详情页导入与顺序、本地规则、提取流水线、版本、勾选、停止继续、跨商品拦截、提不到卖点、退出状态通过');
} finally {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
