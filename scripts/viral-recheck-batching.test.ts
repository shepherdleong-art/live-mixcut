/**
 * 03 工单生产链验收：真实 SQLite/切片 + 假模型。
 * 覆盖同证据复核合批、逐条放行/排除、缺项只重试缺项、款式隔离、预算耗尽与续跑复用。
 * 不访问真实供应商，不写真实库。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import sharp from 'sharp';
import type {
  ViralOrganizedPoint, ViralPointFact, ViralRawPageExtraction,
  ViralSellingPointVisionModel,
} from '../lib/live-mixcut/viral/selling-points.ts';
import type { ViralSellingPointLimit } from '../lib/live-mixcut/viral/selling-point-rules.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'viral-recheck-batching-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'workbench.db'));
db.pragma('foreign_keys=ON');
db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('batch','批处理');");

try {
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { seedLiveMixcutProjects } = await import('./live-mixcut-test-helpers.ts');
  const readiness = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(readiness)).available, true);
  seedLiveMixcutProjects(readiness, ['batch']);
  const sp = await import('../lib/live-mixcut/viral/selling-points.ts');
  const { importDetailPageImage } = await import('../lib/live-mixcut/viral/detail-page.ts');
  const page = await sharp({ create: { width: 1200, height: 2000, channels: 3, background: '#d8c3a5' } })
    .jpeg({ quality: 80 }).toBuffer();

  const emptyPage = (): ViralRawPageExtraction => ({ productName: '', category: '', brand: '', points: [] });
  const rawPoint = (title: string, fact: string, limits: ViralSellingPointLimit[]) => ({
    title, fact, evidenceQuote: fact, tileRefs: ['tile_1'], limits, confidence: 'high',
  });
  function extractionModel(input: {
    projectId: string; points: ReturnType<typeof rawPoint>[]; productName?: string;
    batch: (input: any) => Promise<unknown>;
    organize?: (input: { facts: ViralPointFact[]; feedback?: string }) => ViralOrganizedPoint[];
  }): ViralSellingPointVisionModel {
    return {
      id: `${input.projectId}-vision`, name: '合成卖点视觉', model: 'fixture-vision/1', executionScope: 'external',
      extract: async tileInput => tileInput.startIndex === 1 ? {
        productName: input.productName ?? '测试商品', category: '家具', brand: '合成品牌', points: input.points,
      } : emptyPage(),
      recheck: async ({ claim }) => ({ quote: claim }),
      recheckBatch: input.batch,
      organize: async ({ facts, feedback }) => input.organize
        ? input.organize({ facts, feedback })
        : [{ title: '测试整理', detail: facts.map(fact => fact.fact).join('；'), factIds: facts.map(fact => fact.id) }],
    };
  }
  async function newProject(projectId: string) {
    seedLiveMixcutProjects(readiness, [projectId]);
    await importDetailPageImage(db, projectId, { sourceName: `${projectId}.jpg`, bytes: page });
  }
  await importDetailPageImage(db, 'batch', { sourceName: 'batch.jpg', bytes: page });

  // ── A. 同证据 6 条：1 批完成 5 条，缺项只带缺的那 1 条重试；被拒条目不连坐其他条 ──
  const storageLimit: ViralSellingPointLimit[] = [{ kind: 'spec', text: '仅限大号 30cm 储物款' }];
  const batchFacts = [
    '大号储物容量 120L，第1条说明', '大号储物容量 120L，第2条说明',
    '不含甲醛，大号储物容量 120L，第3条说明', '大号储物容量 120L，第4条说明',
    '大号储物容量 120L，第5条说明', '大号储物容量 120L，第6条说明',
  ];
  const batchCalls: Array<Array<{ itemId: string; claim: string }>> = [];
  const quoteWithLimit = (fact: string) => `${fact}；仅限大号 30cm 储物款`;
  const batchModel = extractionModel({
    projectId: 'batch',
    points: batchFacts.map((fact, index) => rawPoint(`储物卖点${index + 1}`, fact, storageLimit)),
    async batch(input) {
      batchCalls.push(input.items.map((item: any) => ({ itemId: item.itemId, claim: item.claim })));
      assert.ok(input.tiles.length > 0 && input.tiles.every((tile: any) => tile.imageBase64.length > 100), '同组切片只传一份且是真实切图');
      if (batchCalls.length === 1) {
        return { items: input.items.filter((item: any) => !item.claim.includes('第6条')).map((item: any) => {
          const n = Number(/第(\d)条/.exec(item.claim)?.[1] ?? 0);
          const originalFact = batchFacts[n - 1]!;
          const quote = n === 2 ? originalFact.replace('120L', '125L')
            : n === 3 ? originalFact.replace('不含甲醛', '含甲醛') + '；仅限大号 30cm 储物款'
            : n === 4 ? originalFact
            : quoteWithLimit(originalFact);
          return { itemId: item.itemId, evidenceQuote: quote };
        }) };
      }
      return { items: input.items.map((item: any) => ({ itemId: item.itemId, evidenceQuote: quoteWithLimit(item.claim) })) };
    },
  });
  const batched = await sp.organizeSellingPointExtraction(db, 'batch', { expectedRevision: 0 }, batchModel);
  assert.equal(batched.run?.state, 'completed', batched.run?.message ?? '');
  assert.equal(batchCalls.length, 2, '首轮一批，重试只再发一轮');
  assert.equal(batchCalls[0]!.length, 6);
  assert.equal(batchCalls[1]!.length, 1, '缺项重试不重发已核实条目');
  assert.match(batchCalls[1]![0]!.claim, /第6条/);
  assert.equal(batched.run!.counts.suspiciousPoints, 6);
  assert.equal(batched.run!.counts.verifiedPoints, 3, '逐条通过：第1、5、6条');
  assert.equal(batched.run!.counts.excludedPoints, 3, '逐条排除：数字错、否定反转、限定缺失各一条');
  assert.equal(batched.run!.counts.dedupedPoints, 6, '不同条目没有被合成一个结论');
  const recheck = batched.run!.progress.recheck!;
  assert.deepEqual([recheck.groups, recheck.batches, recheck.callsWithoutBatching, recheck.callsWithBatching, recheck.maxSavedCalls],
    [1, 1, 6, 1, 5], '离线规划与实际报告：6 次逐条降为 1 批上限');
  assert.equal(recheck.modelCalls, 2, '含一次缺项重试');
  assert.equal(recheck.retries, 1);
  assert.equal(recheck.unverified, 0);
  assert.ok(recheck.elapsedMs >= 0, '记录实际复核耗时（毫秒），不把等待算作原文覆盖');
  assert.equal(batched.run!.counts.verifiedPoints / batched.run!.counts.suspiciousPoints, 0.5, '原文覆盖 3/6，逐项可解释');
  assert.ok(batched.run!.errors.some(error => error.includes('储物卖点2') && error.includes('未通过')));
  assert.ok(batched.run!.errors.some(error => error.includes('储物卖点3') && error.includes('未通过')));
  assert.ok(batched.run!.errors.some(error => error.includes('储物卖点4') && error.includes('限定')), '限定缺失必须写明原因');
  assert.ok(!batched.run!.errors.some(error => /储物卖点[156]/.test(error)), '通过条目不能连带报错');

  // 首轮已有明确结论，补查缺项时发生网络超时，退避后仍只能发缺项。
  await newProject('partial-timeout');
  const { ProviderDiagnosticError } = await import('../lib/script-providers/error-diagnostics.ts');
  const attempts: string[][] = [];
  const partial = await sp.organizeSellingPointExtraction(db, 'partial-timeout', {
    expectedRevision: 0, verificationBudgetCalls: 3, retry: { sleep: async () => {} },
  }, extractionModel({
    projectId: 'partial-timeout',
    points: batchFacts.map((fact, index) => rawPoint(`储物卖点${index + 1}`, fact, storageLimit)),
    async batch({ items }: { items: Array<{ itemId: string; claim: string }> }) {
      attempts.push(items.map(item => item.itemId));
      if (attempts.length === 2) throw new ProviderDiagnosticError('timeout', '补查超时');
      return { items: items.slice(0, 5).map(item => ({ itemId: item.itemId, evidenceQuote: quoteWithLimit(item.claim) })) };
    },
  }));
  assert.equal(partial.run?.state, 'completed', partial.run?.message ?? '');
  assert.deepEqual(attempts.map(items => items.length), [6, 1, 1]);
  assert.deepEqual(attempts[2], attempts[0]!.slice(5));
  assert.equal(partial.run!.counts.verifiedPoints, 6);
  assert.equal(partial.run!.counts.excludedPoints, 0);
  assert.equal(partial.run!.progress.verification?.completed, 6);
  assert.equal(partial.run!.progress.recheck!.retries, 2);

  // ── B. RC005 不同储物尺寸、PS838 不同颜色/长度：绝不共享整批结论 ──────────────
  await newProject('variants');
  const variantPoints = [
    rawPoint('RC005小号储物', 'RC005 小号储物款，第1条 80L 说明', [{ kind: 'spec', text: '仅限小号 20cm 储物款' }]),
    rawPoint('RC005大号储物', 'RC005 大号储物款，第2条 120L 说明', [{ kind: 'spec', text: '仅限大号 30cm 储物款' }]),
    rawPoint('PS838奶油白短款', 'PS838 奶油白短款，第3条 1.8 米说明', [{ kind: 'model', text: '仅限奶油白款' }, { kind: 'spec', text: '长度 1.8 米' }]),
    rawPoint('PS838胡桃棕长款', 'PS838 胡桃棕长款，第4条 2.4 米说明', [{ kind: 'model', text: '仅限胡桃棕款' }, { kind: 'spec', text: '长度 2.4 米' }]),
  ];
  const variantCalls: Array<{ items: number; claims: string[] }> = [];
  const variantModel = extractionModel({
    projectId: 'variants', points: variantPoints,
    async batch(input) {
      variantCalls.push({ items: input.items.length, claims: input.items.map((item: any) => item.claim) });
      return { items: input.items.map((item: any) => ({
        itemId: item.itemId, evidenceQuote: `${item.claim}；${item.limits.map((limit: any) => limit.text).join('；')}`,
      })) };
    },
  });
  const variants = await sp.organizeSellingPointExtraction(db, 'variants', { expectedRevision: 0 }, variantModel);
  assert.equal(variants.run?.state, 'completed', variants.run?.message ?? '');
  assert.equal(variantCalls.length, 4, '四个不同款式/规格/颜色/长度组各一次，不混批');
  assert.ok(variantCalls.every(call => call.items === 1), '不同限制不得共享一批');
  assert.equal(variants.run!.counts.verifiedPoints, 4);
  assert.equal(variants.run!.counts.excludedPoints, 0);
  assert.equal(variants.run!.progress.recheck!.groups, 4);
  assert.equal(variants.run!.progress.recheck!.maxSavedCalls, 0, '不同款式不产生共享证据节省');

  // ── C. 预算耗尽：已完成的批次照常写入本次草稿，未核实项明确排除、不算通过 ────────
  await newProject('budget');
  const budgetPoints = [
    rawPoint('预算小号甲', '预算小号 80L，第1条说明', [{ kind: 'spec', text: '仅限小号 20cm 储物款' }]),
    rawPoint('预算小号乙', '预算小号 80L，第2条说明', [{ kind: 'spec', text: '仅限小号 20cm 储物款' }]),
    rawPoint('预算大号甲', '预算大号 120L，第3条说明', [{ kind: 'spec', text: '仅限大号 30cm 储物款' }]),
    rawPoint('预算大号乙', '预算大号 120L，第4条说明', [{ kind: 'spec', text: '仅限大号 30cm 储物款' }]),
  ];
  let budgetCalls = 0;
  const budgetModel = extractionModel({
    projectId: 'budget', points: budgetPoints,
    async batch(input) {
      budgetCalls += 1;
      return { items: input.items.map((item: any) => ({
        itemId: item.itemId, evidenceQuote: `${item.claim}；${item.limits.map((limit: any) => limit.text).join('；')}`,
      })) };
    },
  });
  const budgeted = await sp.organizeSellingPointExtraction(db, 'budget',
    { expectedRevision: 0, verificationBudgetCalls: 1 }, budgetModel);
  assert.equal(budgeted.run?.state, 'completed', budgeted.run?.message ?? '');
  assert.equal(budgetCalls, 1, '超出预算不再发第二个批次请求');
  assert.equal(budgeted.run!.counts.verifiedPoints, 2, '预算内完成的同组两条通过');
  assert.equal(budgeted.run!.counts.excludedPoints, 2, '预算外两条按未核实排除，不误放行');
  assert.equal(budgeted.run!.progress.recheck!.unverified, 2);
  assert.ok(budgeted.run!.errors.filter(error => error.includes('预算已用尽')).length === 2);
  assert.equal(budgeted.points.length, 1, '本轮只整理已核实卖点');

  // ── D. 取消/失败后续跑：已有明确原文结论按同一模型/内容/限定复用，不再调模型 ──────
  await newProject('resume');
  const resumePoints = [
    rawPoint('续跑甲', '续跑同证据容量 120L，第1条说明', storageLimit),
    rawPoint('续跑乙', '续跑同证据容量 120L，第2条说明', storageLimit),
  ];
  let firstBatchCalls = 0;
  const firstModel = extractionModel({
    projectId: 'resume', points: resumePoints,
    async batch(input) {
      firstBatchCalls += 1;
      return { items: input.items.map((item: any) => ({ itemId: item.itemId, evidenceQuote: quoteWithLimit(item.claim) })) };
    },
    organize() { throw new Error('synthetic organize unavailable'); },
  });
  const firstRun = await sp.organizeSellingPointExtraction(db, 'resume',
    { expectedRevision: 0, retry: { sleep: async () => {} } }, firstModel);
  assert.equal(firstRun.run?.state, 'failed', '整理失败让运行停在可继续的失败状态');
  assert.equal(firstBatchCalls, 1, '首次运行已花一次复核，两条原文均明确');
  assert.equal(firstRun.run!.counts.verifiedPoints, 2);
  let secondBatchCalls = 0;
  const secondModel: ViralSellingPointVisionModel = {
    ...extractionModel({ projectId: 'resume', points: resumePoints, async batch() { secondBatchCalls += 1; return { items: [] }; } }),
    recheckBatch: async () => { secondBatchCalls += 1; return { items: [] }; },
    organize: async ({ facts }) => [{ title: '续跑整理', detail: facts.map(fact => fact.fact).join('；'), factIds: facts.map(fact => fact.id) }],
  };
  const resumed = await sp.organizeSellingPointExtraction(db, 'resume',
    { expectedRevision: firstRun.revision, intent: { mode: 'resume', runId: firstRun.run!.id } }, secondModel);
  assert.equal(resumed.run?.state, 'completed', resumed.run?.message ?? '');
  assert.equal(secondBatchCalls, 0, '取消/失败后续跑复用已核实项，不再调用复核');
  assert.equal(resumed.run!.progress.recheck!.cacheHits, 2);
  assert.equal(resumed.run!.progress.recheck!.modelCalls, 0);
  assert.equal(resumed.run!.counts.verifiedPoints, 2);
  assert.equal(resumed.run!.counts.excludedPoints, 0);
  assert.ok(resumed.points.length > 0);

  console.log('viral recheck batching: 6→1 批、缺项定向重试、款式隔离、预算与续跑缓存通过');
} finally {
  db.close();
  (await import('../lib/db.ts')).closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
