import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

// 工单 03 聚焦测试：全部用合成媒体与固定模型响应，不调用真实收费模型、不碰生产库。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-sp-vision-'));
process.env.CREATIVE_STUDIO_DATA_ROOT = process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
const db = new Database(path.join(root, 'workbench.db'));
try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','画面');");
  const { runFfmpeg } = await import('../lib/ffmpeg.ts');
  const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
  const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
  const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
  const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
  const { registerFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
  const { readFormulaMaterialNotes, organizeFormulaMaterialNotes, saveFormulaMaterialNote } =
    await import('../lib/live-mixcut/formula/material-notes.ts');
  const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
  const { saveFormulaAssetRanges, readFormulaAssetRanges } = await import('../lib/live-mixcut/formula/asset-ranges.ts');
  const { analyzeVideoWithVision, VIDEO_ACTION_ANALYSIS_METHOD: method } =
    await import('../lib/media-core/adapters/video-analysis.ts');
  const gridModule = await import('../lib/media-core/adapters/material-vision-grid.ts');
  const { prepareLunaVideo } = await import('../lib/media-core/luna-boundary/probe.ts');
  const { originalObservation } = await import('../lib/live-mixcut/formula/analysis-clock.ts');
  const evidenceModule = await import('../lib/live-mixcut/formula/material-selling-point-evidence.ts');
  const {
    readFormulaMaterialAnalysis, saveFormulaMaterialAnalysis, readFormulaMaterialSellingPointEvidence,
  } = await import('../lib/live-mixcut/formula/material-analysis.ts');
  const { updateSellingPointChecks, readSellingPointsView, readSellingPointVisionReadiness } =
    await import('../lib/live-mixcut/viral/selling-points.ts');
  const { detailPageSourceFingerprint, importDetailPageImage } =
    await import('../lib/live-mixcut/viral/detail-page.ts');
  const sharp = (await import('sharp')).default;

  const options = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(options)).available, true);
  seedLiveMixcutProjects(options, ['p', 'pt', 'pw']);
  assert.equal((await checkBatchProductionReadiness(options)).available, true);

  async function makeVideo(name: string, args: string[]): Promise<string> {
    const file = path.join(root, name);
    await runFfmpeg([...args, '-y', file]);
    return file;
  }
  async function managedVideo(projectId: string, name: string, args: string[]): Promise<string> {
    const file = await makeVideo(name, args);
    return registerManagedCopy(db, projectId, { sourcePath: file });
  }
  const testsrc = (size: string, rate: number, seconds: number) => [
    '-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}:d=${seconds}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ];

  // ---------- 1. 纯采样：均匀、首末、短片不重复、VFR 去重 ----------
  const gridFrames = Array.from({ length: 25 * 4 + 1 }, (_, i) => ({
    sourceIndex: i, timeUs: Math.round(i * 1_000_000 / 25), sourcePtsUs: Math.round(i * 1_000_000 / 25),
  }));
  const gridSelected = gridModule.sampleUniformMaterialFrames(gridFrames, 10);
  assert.equal(gridSelected.length, 10, '足够帧时取 10 张');
  assert.equal(gridSelected[0]!.timeUs, 0, '含真实首帧');
  assert.equal(gridSelected.at(-1)!.timeUs, gridFrames.at(-1)!.timeUs, '含真实末帧');
  assert.equal(new Set(gridSelected.map(frame => frame.timeUs)).size, 10, '10 张时间各不相同');
  for (const [index, frame] of gridSelected.entries()) {
    const target = gridFrames.at(-1)!.timeUs * index / 9;
    assert(Math.abs(frame.timeUs - target) <= 40_000, `第 ${index + 1} 张应均匀贴近 ${target}，实际 ${frame.timeUs}`);
  }
  const shortFrames = [0, 100_000, 200_000, 300_000].map((timeUs, index) => ({
    sourceIndex: index, timeUs, sourcePtsUs: timeUs,
  }));
  const shortSelected = gridModule.sampleUniformMaterialFrames([...shortFrames, shortFrames[1]!], 10);
  assert.equal(shortSelected.length, 4, '不足 10 个不同帧时取全部不同帧，不重复凑数');
  assert.deepEqual(shortSelected.map(frame => frame.timeUs), [0, 100_000, 200_000, 300_000]);
  const vfrFrames = [
    { timeUs: 0 }, { timeUs: 30_000 }, { timeUs: 500_000 }, { timeUs: 510_000 },
    { timeUs: 900_000 }, { timeUs: 2_000_000 },
  ].map((frame, index) => ({ sourceIndex: index, ...frame }));
  const vfrSelected = gridModule.sampleUniformMaterialFrames(vfrFrames, 4);
  assert.equal(vfrSelected.length, 4, 'VFR 也按真实时间取不同帧');
  assert.equal(vfrSelected[0]!.timeUs, 0);
  assert.equal(vfrSelected.at(-1)!.timeUs, 2_000_000);
  assert.equal(new Set(vfrSelected.map(frame => frame.timeUs)).size, 4);

  // ---------- 2. 证据归一化：未知 ID/越界/重复图号/反向动作/遮挡 fail closed ----------
  const summary = {
    version: 'viral-selling-point-summary/1',
    productSummary: '床头可放绘本，拉链顺滑，面料可轻抚。',
    generatedAt: '2026-12-18T00:00:00.000Z',
    model: null,
    themes: [{
      id: 'theme-1', ordinal: 0, title: '床头置物', detail: '床头置物与拉链，可轻抚面料。', kind: 'core',
      factIds: ['f1'],
      visibleRequirements: [
        { id: 'req-open', text: '手拉开窗帘拉链', factIds: ['f1'] },
        { id: 'req-stroke', text: '手指轻抚面料表面', factIds: ['f1'] },
        { id: 'req-knock', text: '手指叩击软包表面', factIds: ['f1'] },
      ],
    }],
  } as unknown as Parameters<typeof evidenceModule.buildSellingPointVisionContext>[0]['summary'];
  const context = evidenceModule.buildSellingPointVisionContext({ libraryId: 'lib-1', libraryRevision: 1, summary });
  assert.equal(context.requirements.length, 3);
  const request = evidenceModule.sellingPointVisionRequest(context, { id: 'vision-a', model: 'vision-a/1' });
  const evidenceFrames = Array.from({ length: 10 }, (_, index) => ({ index: index + 1, timeUs: index * 300_000 }));
  const normalized = evidenceModule.normalizeSellingPointVisionEvidence([
    { requirementId: 'req-open', status: 'supported', seen: true, evidenceFrames: [1, 2], subject: '窗帘',
      part: '拉链', direction: '拉开', observedAction: '拉开窗帘', result: '窗帘打开',
      reason: '图1闭合，图2拉开，动作方向为拉开' },
    { requirementId: 'req-stroke', status: 'supported', seen: true, evidenceFrames: [3],
      observedAction: '手指叩击软包表面', direction: '向下', reason: '手指敲击', uncertainReasons: [] },
    { requirementId: 'ghost', status: 'supported', evidenceFrames: [1] },
  ], { request, frames: evidenceFrames });
  const normalizedById = new Map(normalized.requirements.map(item => [item.requirementId, item]));
  assert.equal(normalizedById.get('req-open')!.status, 'supported');
  assert.deepEqual(normalizedById.get('req-open')!.evidenceFrames, [1, 2]);
  assert.deepEqual(normalizedById.get('req-open')!.evidenceTimesUs, [0, 300_000], '时间由程序按图号回填');
  assert.equal(normalizedById.get('req-stroke')!.status, 'unsupported', '轻抚不能由叩击替代');
  assert.match(normalizedById.get('req-stroke')!.reason, /相反|轻抚/);
  assert.equal(normalizedById.get('req-knock')!.status, 'uncertain', '省略的要求必须物化为待确认');
  assert.equal(normalizedById.has('ghost'), false, '未知要求 ID 不进入证据');
  assert(normalized.issues.some(issue => issue.includes('ghost')), '未知要求 ID 记入校验问题');
  assert.equal(evidenceModule.sellingPointRequirementConfirmed(normalizedById.get('req-open')), true);
  assert.equal(evidenceModule.sellingPointRequirementConfirmed(normalizedById.get('req-stroke')), false);
  assert.equal(evidenceModule.sellingPointRequirementConfirmed(normalizedById.get('req-knock')), false);
  assert.equal(normalized.bindingKey, request.bindingKey);

  const strict = evidenceModule.normalizeSellingPointVisionEvidence([
    { requirementId: 'req-open', status: 'supported', evidenceFrames: [2, 2], observedAction: '拉开窗帘', direction: '拉开' },
    { requirementId: 'req-knock', status: 'supported', evidenceFrames: [11], observedAction: '手指叩击软包表面', direction: '向下' },
    { requirementId: 'req-stroke', status: 'partial', evidenceFrames: [1], observedAction: '轻抚表面', uncertainReasons: ['被手部遮挡'] },
  ], { request, frames: evidenceFrames });
  const strictById = new Map(strict.requirements.map(item => [item.requirementId, item]));
  assert.equal(strictById.get('req-open')!.status, 'uncertain', '重复图号不得计为证实');
  assert.deepEqual(strictById.get('req-open')!.evidenceFrames, []);
  assert.match(strictById.get('req-open')!.reason, /重复/);
  assert.equal(strictById.get('req-knock')!.status, 'uncertain', '越界图号不得计为证实');
  assert.match(strictById.get('req-knock')!.reason, /越界/);
  assert.equal(strictById.get('req-stroke')!.status, 'uncertain', '有遮挡疑点不得判为证实');
  assert.match(strictById.get('req-stroke')!.reason, /遮挡|疑点/);
  const dirMissing = evidenceModule.normalizeSellingPointVisionEvidence([
    { requirementId: 'req-open', status: 'supported', evidenceFrames: [1], observedAction: '窗帘动了', direction: '', reason: '' },
  ], { request, frames: evidenceFrames });
  assert.equal(dirMissing.requirements.find(item => item.requirementId === 'req-open')!.status, 'uncertain', '方向不明不能判证实');
  assert.match(dirMissing.requirements.find(item => item.requirementId === 'req-open')!.reason, /方向不明/);

  // 展示名/勾选不进指纹；需求文字、模型/容量配置变化必须换绑定键。
  const renamedSummary = JSON.parse(JSON.stringify(summary));
  renamedSummary.themes[0].title = '展示名已改';
  const renamedContext = evidenceModule.buildSellingPointVisionContext({
    libraryId: 'lib-1', libraryRevision: 1, summary: renamedSummary,
  });
  assert.equal(renamedContext.requirementsFingerprint, context.requirementsFingerprint, '展示名不改需求指纹');
  assert.equal(renamedContext.summaryFingerprint, context.summaryFingerprint);
  const changedTextSummary = JSON.parse(JSON.stringify(summary));
  changedTextSummary.themes[0].visibleRequirements[0].text = '手拉合窗帘拉链';
  const changedTextContext = evidenceModule.buildSellingPointVisionContext({
    libraryId: 'lib-1', libraryRevision: 1, summary: changedTextSummary,
  });
  assert.notEqual(changedTextContext.requirementsFingerprint, context.requirementsFingerprint, '需求文字变化必须换指纹');
  const capacityChanged = evidenceModule.sellingPointVisionRequest(context, {
    id: 'vision-a', model: 'vision-a/1', imageCapacity: { maxImages: 9, maxEncodedBytes: 1024 },
  });
  assert.notEqual(capacityChanged.bindingKey, request.bindingKey, '容量/配置变化必须换绑定键');
  const configChanged = evidenceModule.sellingPointVisionRequest(context, {
    id: 'vision-a', model: 'vision-a/1', visionConfigFingerprint: 'prompt-config-v2',
  });
  assert.notEqual(configChanged.bindingKey, request.bindingKey, '其他显式配置变化也必须换绑定键');
  const renamedModel = evidenceModule.sellingPointVisionRequest(context, {
    id: 'vision-a', model: 'vision-a/1', name: '只改展示名',
  } as Parameters<typeof evidenceModule.sellingPointVisionRequest>[1]);
  assert.equal(renamedModel.bindingKey, request.bindingKey, '只改模型展示名不换绑定键');

  // ---------- 3. originalObservation 将证据时间映射回原片 ----------
  const clock = {
    toOriginal: (timeUs: number) => timeUs + 7_000_000,
    timing: { sourceStartUs: 7_000_000, durationUs: 3_000_000 },
  } as unknown as Parameters<typeof originalObservation>[1];
  const mappedObservation = originalObservation({
    method, durationUs: 3_000_000, summary: 'x', sellingPoints: [], semanticTags: [], usableRanges: [],
    qualityIssues: [], coverFrameTimesUs: [], scenes: [],
    sellingPointEvidence: {
      version: evidenceModule.MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION,
      entries: [{
        ...normalized,
        frameTimesUs: [0, 300_000],
        requirements: [{
          ...normalized.requirements[0]!, evidenceFrames: [1, 2], evidenceTimesUs: [0, 300_000],
        }],
      }],
    },
  }, clock);
  const mappedEntry = mappedObservation.sellingPointEvidence!.entries[0]!;
  assert.deepEqual(mappedEntry.frameTimesUs, [7_000_000, 7_300_000], '分图时间映射到原片');
  assert.deepEqual(mappedEntry.requirements[0]!.evidenceTimesUs, [7_000_000, 7_300_000], '证据时间映射到原片');
  assert.deepEqual(mappedEntry.requirements[0]!.evidenceFrames, [1, 2], '图号保持 1-based 不变');
  assert.equal(mappedEntry.bindingKey, normalized.bindingKey);

  // ---------- 4. 真实抽帧 + 固定响应：普通/短片/长片/VFR/旋转 ----------
  const ordinaryFile = await makeVideo('ordinary.mp4', testsrc('320x240', 25, 3));
  const ordinaryPrepared = await prepareLunaVideo({ filePath: ordinaryFile });
  assert.equal(ordinaryPrepared.frames.length, 75);
  const expectedOrdinary = gridModule.sampleUniformMaterialFrames(ordinaryPrepared.frames, 10);
  const ordinaryRequest = evidenceModule.sellingPointVisionRequest(context, {
    id: 'vision-test', model: 'vision/1', imageCapacity: { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 },
  });
  let ordinaryCalls = 0;
  const rawReply = () => ({
    summary: '模特拉开窗帘展示拉链', sellingPoints: ['顺滑拉链'], semanticTags: ['特写'],
    qualityIssues: [], coverFrames: [1, 10],
    action: { description: '手拉开窗帘', seen: true, kind: 'discrete', startFrame: 2, doneFrame: 4,
      endFrame: 9, prepFrames: [1, 1], reason: '图2开始拉动，图4拉开' },
    speech: { onCamera: 'no', reason: '只见手部' },
    folders: ['selling_process'],
    actions: [{ kind: 'transition', subject: '手', location: '窗帘', action: '拉开窗帘',
      beforeStates: ['闭合'], afterStates: ['拉开'], startFrame: 2, doneFrame: 4, observedFromFrame: 1,
      endFrame: 9, evidenceFrames: [1, 2, 4], uncertainReasons: [] }],
    effectiveRange: { continuous: true, start: { frame: 1, certainty: 'clear', reason: '构图稳定' },
      end: { frame: 10, certainty: 'clear', reason: '末张仍展示' } },
    sellingPointEvidence: [
      { requirementId: 'req-open', status: 'supported', seen: true, evidenceFrames: [1, 2],
        subject: '窗帘', part: '拉链', direction: '拉开', observedAction: '拉开窗帘', result: '窗帘打开',
        reason: '图1闭合，图2拉开，动作方向为拉开', uncertainReasons: [] },
      { requirementId: 'req-stroke', status: 'supported', seen: true, evidenceFrames: [3],
        observedAction: '手指叩击软包表面', direction: '向下', reason: '手指敲击', uncertainReasons: [] },
      { requirementId: 'ghost', status: 'supported', evidenceFrames: [1] },
    ],
  });
  const ordinary = await analyzeVideoWithVision({
    filePath: ordinaryFile, videoJobId: 'ordinary', providerId: 'vision-test', model: 'vision/1',
    cacheDir: path.join(root, 'cache-ordinary'), sellingPointVision: ordinaryRequest,
    imageCapacity: { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 },
    combinedBoundary: true, actionEvidence: true, dynamicGrid: true,
  }, { complete: async <T>(request: {
    images?: Array<{ label?: string; imageBase64: string }>;
    userPrompt: string; systemPrompt: string;
  }) => {
    ordinaryCalls += 1;
    assert.equal(request.images!.length, 10, '一次请求只发 10 张独立分图');
    assert.equal(new Set(request.images!.map(image => image.label)).size, 10, '标签各不相同');
    for (const [index, frame] of expectedOrdinary.entries()) {
      const label = `图${index + 1}（${(frame.timeUs / 1_000_000).toFixed(2)} 秒）`;
      assert.equal(request.images![index]!.label, label, '图片标签带正确原片时间');
      assert(request.userPrompt.includes(label), '提示词列出分图时间');
    }
    assert.match(request.userPrompt, /要求ID req-open/);
    assert.match(request.userPrompt, /手拉开窗帘拉链/);
    assert.match(request.userPrompt, /轻抚≠叩击\/敲击/);
    assert.match(request.systemPrompt, /独立分图/);
    assert(!request.userPrompt.includes('宫格'), '定向路径不用宫格');
    for (const image of request.images!) {
      const meta = await sharp(Buffer.from(image.imageBase64, 'base64')).metadata();
      assert(meta.width && meta.height && meta.width <= 960 && meta.height <= 960, '单张分图为独立缩放画面');
    }
    return rawReply() as T;
  } });
  assert.equal(ordinaryCalls, 1, '首轮基础观察与卖点证据共用一次模型调用');
  const ordinaryAnalysis = ordinary!;
  assert.equal(ordinaryAnalysis.sellingPointEvidence?.entries.length, 1);
  const ordinaryEntry = ordinaryAnalysis.sellingPointEvidence!.entries[0]!;
  assert.equal(ordinaryEntry.bindingKey, ordinaryRequest.bindingKey);
  assert.equal(ordinaryEntry.frameCount, 10);
  assert.deepEqual(ordinaryEntry.frameTimesUs, expectedOrdinary.map(frame => frame.timeUs));
  const ordinaryById = new Map(ordinaryEntry.requirements.map(item => [item.requirementId, item]));
  assert.equal(ordinaryById.get('req-open')!.status, 'supported');
  assert.deepEqual(ordinaryById.get('req-open')!.evidenceFrames, [1, 2]);
  assert.deepEqual(ordinaryById.get('req-open')!.evidenceTimesUs, expectedOrdinary.slice(0, 2).map(frame => frame.timeUs));
  assert.equal(ordinaryById.get('req-stroke')!.status, 'unsupported');
  assert.match(ordinaryById.get('req-stroke')!.reason, /相反|轻抚/);
  assert.equal(ordinaryById.get('req-knock')!.status, 'uncertain');
  assert.equal(ordinaryById.has('ghost'), false);
  assert(ordinaryEntry.issues.some(issue => issue.includes('ghost')));
  assert.equal(ordinaryAnalysis.summary, '模特拉开窗帘展示拉链');
  assert.deepEqual(ordinaryAnalysis.sellingPoints, ['顺滑拉链']);
  assert.deepEqual(ordinaryAnalysis.semanticTags, ['特写']);
  assert.deepEqual(ordinaryAnalysis.coverFrameTimesUs, [expectedOrdinary[0]!.timeUs, expectedOrdinary[9]!.timeUs]);
  assert.equal(ordinaryAnalysis.action?.description, '手拉开窗帘');
  assert.equal(ordinaryAnalysis.action?.seen, true);
  assert.equal(ordinaryAnalysis.speechObservation?.onCamera, 'no');
  assert.deepEqual(ordinaryAnalysis.folders, ['selling_process']);
  assert.equal(typeof ordinaryAnalysis.foldersMethod, 'string');
  assert.equal(ordinaryAnalysis.actionEvidence?.facts.length, 1);
  assert.equal(ordinaryAnalysis.actionEvidence?.facts[0]?.action, '拉开窗帘');
  assert.equal(ordinaryAnalysis.combinedBoundary?.continuous, true);
  assert.equal(ordinaryAnalysis.combinedBoundary?.start.certainty, 'clear');
  assert.equal(ordinaryAnalysis.imageLayout, undefined, '定向路径没有宫格布局');
  assert.equal(ordinaryAnalysis.frameCoverage?.frameCount, 10);
  assert.equal(ordinaryAnalysis.frameCoverage?.coversFirst, true);
  assert.equal(ordinaryAnalysis.frameCoverage?.coversLast, true);

  // 容量检查：张数或字节超限时拒绝，不调模型、不截画面、不重复凑数。
  await assert.rejects(() => analyzeVideoWithVision({
    filePath: ordinaryFile, videoJobId: 'cap', providerId: 'vision-test', model: 'vision/1',
    cacheDir: path.join(root, 'cache-cap'), sellingPointVision: ordinaryRequest, imageCapacity: { maxImages: 9 },
  }, { complete: async () => { throw new Error('容量不足时不应调用模型'); } }), /超过所选模型 9 张容量/);
  await assert.rejects(() => analyzeVideoWithVision({
    filePath: ordinaryFile, videoJobId: 'cap-bytes', providerId: 'vision-test', model: 'vision/1',
    cacheDir: path.join(root, 'cache-cap-bytes'), sellingPointVision: ordinaryRequest, imageCapacity: { maxEncodedBytes: 1 },
  }, { complete: async () => { throw new Error('容量不足时不应调用模型'); } }), /字节容量/);

  // 短片：不足 10 帧时只发全部不同帧，越界图号被降为待确认。
  const shortFile = await makeVideo('short.mp4', [
    '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=25', '-frames:v', '5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ]);
  const shortPrepared = await prepareLunaVideo({ filePath: shortFile });
  assert(shortPrepared.frames.length > 0 && shortPrepared.frames.length < 10,
    `短片应有不足 10 帧，实际 ${shortPrepared.frames.length}`);
  let shortCalls = 0;
  const shortAnalysis = await analyzeVideoWithVision({
    filePath: shortFile, videoJobId: 'short', providerId: 'vision-test', model: 'vision/1',
    cacheDir: path.join(root, 'cache-short'), imageCapacity: { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 },
    sellingPointVision: ordinaryRequest,
  }, { complete: async <T>(request: { images?: Array<{ label?: string }> }) => {
    shortCalls += 1;
    assert.equal(request.images!.length, shortPrepared.frames.length, '过短时不重复补帧');
    assert.deepEqual(request.images!.map(image => image.label),
      shortPrepared.frames.map((frame, index) => `图${index + 1}（${(frame.timeUs / 1_000_000).toFixed(2)} 秒）`),
      '短片标签为每个真实不同帧');
    assert.equal(new Set(request.images!.map(image => image.label)).size, shortPrepared.frames.length);
    return {
      summary: '短片展示',
      sellingPointEvidence: [
        { requirementId: 'req-open', status: 'supported', evidenceFrames: [1], observedAction: '拉开窗帘', direction: '拉开' },
        { requirementId: 'req-knock', status: 'supported', evidenceFrames: [shortPrepared.frames.length + 1], observedAction: '叩击表面' },
        { requirementId: 'req-stroke', status: 'supported', evidenceFrames: [Math.min(2, shortPrepared.frames.length)], observedAction: '轻抚表面', direction: '轻抚' },
      ],
    } as T;
  } });
  assert.equal(shortCalls, 1);
  const shortEntry = shortAnalysis.sellingPointEvidence!.entries[0]!;
  assert.equal(shortEntry.frameCount, shortPrepared.frames.length);
  assert.equal(shortEntry.requirements.find(item => item.requirementId === 'req-open')!.status, 'supported');
  assert.equal(shortEntry.requirements.find(item => item.requirementId === 'req-knock')!.status, 'uncertain');
  assert.match(shortEntry.requirements.find(item => item.requirementId === 'req-knock')!.reason, /越界|待确认/);

  // 长片：真实首末帧定位，仍只发 10 张。
  const longFile = await makeVideo('long.mp4', testsrc('160x120', 10, 30));
  const longPrepared = await prepareLunaVideo({ filePath: longFile });
  assert(longPrepared.frames.length > 100);
  const expectedLong = gridModule.sampleUniformMaterialFrames(longPrepared.frames, 10);
  let longCalls = 0;
  const longAnalysis = await analyzeVideoWithVision({
    filePath: longFile, videoJobId: 'long', providerId: 'vision-test', model: 'vision/1',
    cacheDir: path.join(root, 'cache-long'), imageCapacity: { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 },
    sellingPointVision: ordinaryRequest,
  }, { complete: async <T>(request: { images?: Array<{ label?: string }>; userPrompt: string }) => {
    longCalls += 1;
    assert.equal(request.images!.length, 10);
    assert.deepEqual(request.images!.map(image => image.label),
      expectedLong.map((frame, index) => `图${index + 1}（${(frame.timeUs / 1_000_000).toFixed(2)} 秒）`),
      '长片按真实首末均匀取 10 个时间点');
    assert.equal(request.images![0]!.label, '图1（0.00 秒）');
    assert(request.userPrompt.includes(`图10（${(expectedLong[9]!.timeUs / 1_000_000).toFixed(2)} 秒）`),
      '提示词同步列出末张分图的真实时间');
    return { summary: '长片展示' } as T;
  } });
  assert.equal(longCalls, 1);
  assert.equal(longAnalysis.sellingPointEvidence!.entries[0]!.frameCount, 10);
  assert.equal(longAnalysis.sellingPointEvidence!.entries[0]!.requirements.every(item => item.status === 'uncertain'), true);

  // 可变帧率：按真实 packet PTS 取点，仍 10 张不同帧。
  const vfrFile = await makeVideo('vfr.mp4', [
    '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=30:d=1.2',
    '-vf', 'setpts=if(lt(N\\,15)\\,N/30/TB\\,(N+3)/30/TB)', '-fps_mode', 'vfr',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ]);
  const vfrPrepared = await prepareLunaVideo({ filePath: vfrFile });
  const expectedVfr = gridModule.sampleUniformMaterialFrames(vfrPrepared.frames, 10);
  let vfrCalls = 0;
  const vfrAnalysis = await analyzeVideoWithVision({
    filePath: vfrFile, videoJobId: 'vfr', providerId: 'vision-test', model: 'vision/1',
    cacheDir: path.join(root, 'cache-vfr'), imageCapacity: { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 },
    sellingPointVision: ordinaryRequest,
  }, { complete: async <T>(request: { images?: Array<{ label?: string }> }) => {
    vfrCalls += 1;
    assert.equal(request.images!.length, expectedVfr.length);
    assert.equal(request.images!.length, 10);
    assert.deepEqual(request.images!.map(image => image.label),
      expectedVfr.map((frame, index) => `图${index + 1}（${(frame.timeUs / 1_000_000).toFixed(2)} 秒）`),
      'VFR 按真实时间均匀取 10 个不同帧');
    return { summary: 'VFR 展示' } as T;
  } });
  assert.equal(vfrCalls, 1);
  assert.equal(vfrAnalysis.frameCoverage?.frameCount, 10);

  // 旋转素材：显示方向正确、仍 10 张独立分图。
  const rotatedFile = await makeVideo('rotated.mp4', [
    '-f', 'lavfi', '-display_rotation', '90', '-noautorotate', '-i', 'testsrc2=s=192x108:r=25:d=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
  ]);
  const rotatedPrepared = await prepareLunaVideo({ filePath: rotatedFile });
  const expectedRotated = gridModule.sampleUniformMaterialFrames(rotatedPrepared.frames, 10);
  let rotatedCalls = 0;
  let rotatedPortrait = false;
  const rotatedAnalysis = await analyzeVideoWithVision({
    filePath: rotatedFile, videoJobId: 'rotated', providerId: 'vision-test', model: 'vision/1',
    cacheDir: path.join(root, 'cache-rotated'), imageCapacity: { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 },
    sellingPointVision: ordinaryRequest,
  }, { complete: async <T>(request: { images?: Array<{ label?: string; imageBase64: string }> }) => {
    rotatedCalls += 1;
    assert.equal(request.images!.length, 10);
    assert.deepEqual(request.images!.map(image => image.label),
      expectedRotated.map((frame, index) => `图${index + 1}（${(frame.timeUs / 1_000_000).toFixed(2)} 秒）`));
    const meta = await sharp(Buffer.from(request.images![0]!.imageBase64, 'base64')).metadata();
    rotatedPortrait = Boolean(meta.width && meta.height && meta.height > meta.width);
    return { summary: '旋转素材展示' } as T;
  } });
  assert.equal(rotatedCalls, 1);
  assert.equal(rotatedAnalysis.frameCoverage?.frameCount, 10);
  assert.equal(rotatedPortrait, true, '旋转素材分图应保持竖屏显示方向');

  // ---------- 5. 真实编排 + 已就绪卖点库：定向证据保存、读取、复用、失效与人工保护 ----------
  const ordinaryBytes = fs.readFileSync(ordinaryFile);
  const ptVideoFile = path.join(root, 'pt-main.mp4');
  fs.writeFileSync(ptVideoFile, ordinaryBytes);
  const ptAsset = await registerManagedCopy(db, 'pt', { sourcePath: ptVideoFile });
  const ptBatch = createBatchProduction(db, 'pt', '定向一批', undefined, { planningMode: 'formula' });
  const ptBinding = registerFormulaAssetBinding(db, 'pt', ptBatch, {
    assetId: ptAsset, sourcePath: '素材/G1_定向.mp4',
  });

  function seedLibrary(projectId: string, input: {
    libraryId: string; revision: number; requirements: Array<{ id: string; text: string }>;
    themeTitle?: string; themeId?: string;
  }) {
    const now = new Date().toISOString();
    const factA = `${input.libraryId}-fact-a`;
    const factB = `${input.libraryId}-fact-b`;
    const summary = {
      version: 'viral-selling-point-summary/1',
      productSummary: '床头可放置绘本，拉链顺滑，面料可轻抚。',
      generatedAt: now,
      model: { id: 'sp-model', name: '卖点模型', model: 'sp/1' },
      themes: [{
        id: input.themeId ?? `${input.libraryId}-theme`, ordinal: 0,
        title: input.themeTitle ?? '床头置物', detail: '床头置物与拉链，可轻抚面料。', kind: 'core',
        factIds: [factA, factB],
        visibleRequirements: input.requirements.map(requirement => ({
          id: requirement.id, text: requirement.text, factIds: [factA],
        })),
      }],
    };
    const report = {
      sourceFingerprint: detailPageSourceFingerprint(db, projectId),
      pages: [{ pageIndex: 0, filename: '详情-1.jpg', width: 1200, height: 2000, tileCount: 2,
        productName: '测试床', category: '家具', brand: '测试' }],
      pointMeta: {
        [factA]: { pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_1' }],
          riskLevel: 'low', evidenceGate: 'passed' },
        [factB]: { pageIndexes: [0], evidenceRefs: [{ pageIndex: 0, tileRef: 'tile_2' }],
          riskLevel: 'low', evidenceGate: 'passed' },
      },
      summary,
    };
    db.prepare(`INSERT INTO live_mixcut_viral_selling_point_libraries
      (id,projectId,revision,sourceFingerprint,modelJson,status,reportJson,createdAt) VALUES (?,?,?,?,?,?,?,?)`)
      .run(input.libraryId, projectId, input.revision, report.sourceFingerprint,
        JSON.stringify({ id: 'sp-model', name: '卖点模型', model: 'sp/1' }), 'ready',
        JSON.stringify(report), now);
    const insertPoint = db.prepare(`INSERT INTO live_mixcut_viral_selling_points
      (id,libraryId,ordinal,title,detail,evidence,limitsJson,checked,createdAt,factText)
      VALUES (?,?,?,?,?,?,?,?,?,?)`);
    insertPoint.run(factA, input.libraryId, 0, '床头置物', '详情原文', '详情原文', '[]', 1, now, '床头可放置绘本');
    insertPoint.run(factB, input.libraryId, 1, '拉链顺滑', '详情原文', '详情原文', '[]', 1, now, '拉链顺滑可拉开');
    return { libraryId: input.libraryId, revision: input.revision, factA, factB };
  }

  const lib1 = seedLibrary('pt', {
    libraryId: 'lib-1', revision: 1,
    requirements: [
      { id: 'req-open', text: '手拉开窗帘拉链，展示顺滑' },
      { id: 'req-stroke', text: '手指轻抚面料表面' },
      { id: 'req-knock', text: '手指叩击软包表面' },
    ],
  });
  assert.equal(readSellingPointVisionReadiness(db, 'p').state, 'generic', '无详情页走原通用路径');
  const readiness1 = readSellingPointVisionReadiness(db, 'pt');
  assert.equal(readiness1.state, 'targeted');
  const readinessContext1 = readiness1.state === 'targeted' ? readiness1.context : null;
  assert.equal(readinessContext1!.requirements.length, 3);

  const calls: Array<{ images?: Array<{ label?: string }>; userPrompt: string; systemPrompt: string }> = [];
  function evidenceFor(userPrompt: string) {
    const ids = [...userPrompt.matchAll(/要求ID ([^\s（]+)/g)].map(match => match[1]!);
    return ids.flatMap(id => {
      if (id === 'req-open') return [{ requirementId: id, status: 'supported', seen: true, evidenceFrames: [1, 2],
        subject: '窗帘', part: '拉链', direction: '拉开', observedAction: '拉开窗帘', result: '窗帘打开',
        reason: '图1闭合，图2拉开，动作方向为拉开', uncertainReasons: [] }];
      if (id === 'req-stroke') return [{ requirementId: id, status: 'supported', seen: true, evidenceFrames: [3],
        observedAction: '手指叩击软包表面', direction: '向下', reason: '手指敲击', uncertainReasons: [] }];
      if (id === 'req-open-v2') return [{ requirementId: id, status: 'supported', seen: true, evidenceFrames: [1, 2],
        subject: '窗帘', part: '拉链', direction: '拉合', observedAction: '拉合窗帘', result: '拉链闭合',
        reason: '图1拉开，图2拉合，动作方向为拉合', uncertainReasons: [] }];
      if (id === 'req-stroke-v2') return [{ requirementId: id, status: 'supported', seen: true, evidenceFrames: [1, 2],
        subject: '面料', part: '表面', direction: '轻抚', observedAction: '轻抚面料表面', result: '表面平整',
        reason: '图1手指轻抚面料表面', uncertainReasons: [] }];
      if (id === 'req-knock-v2') return [{ requirementId: id, status: 'supported', seen: true, evidenceFrames: [1, 2],
        subject: '软包', part: '表面', direction: '向下', observedAction: '手指叩击软包表面', result: '软包回弹',
        reason: '图1手指接触并叩击软包表面', uncertainReasons: [] }];
      return [];
    });
  }
  const completeReply = async (request: { images?: Array<{ label?: string }>; userPrompt: string; systemPrompt: string }) => ({
    summary: request.userPrompt.includes('要求ID req-open-v2') ? '第二版模型画面描述' : '模特展示窗帘拉链',
    sellingPoints: ['顺滑拉链'], semanticTags: ['特写', '手部'], qualityIssues: [], coverFrames: [1, 10],
    action: { description: '手拉开窗帘', seen: true, kind: 'discrete', startFrame: 2, doneFrame: 4,
      endFrame: 9, prepFrames: [1, 1], reason: '图2开始拉动，图4拉开' },
    speech: { onCamera: 'no', reason: '只见手部' },
    folders: ['selling_process'],
    actions: [{ kind: 'transition', subject: '手', location: '窗帘', action: '拉开窗帘',
      beforeStates: ['闭合'], afterStates: ['拉开'], startFrame: 2, doneFrame: 4, observedFromFrame: 1,
      endFrame: 9, evidenceFrames: [1, 2, 4], uncertainReasons: [] }],
    sellingPointEvidence: [...evidenceFor(request.userPrompt), { requirementId: 'req-ghost', status: 'supported', evidenceFrames: [1] }],
  });
  function createModel(config: {
    id: string; model: string; imageCapacity?: { maxImages: number; maxEncodedBytes: number };
    visionConfigFingerprint?: string; complete?: typeof completeReply;
  }) {
    const capacity = config.imageCapacity ?? { maxImages: 50, maxEncodedBytes: 20 * 1024 * 1024 };
    const model: {
      id: string; name: string; model: string; executionScope: string;
      imageCapacity: { maxImages: number; maxEncodedBytes: number };
      visionConfigFingerprint?: string;
      analyze: (input: Record<string, unknown>) => Promise<Awaited<ReturnType<typeof analyzeVideoWithVision>>>;
    } = {
      id: config.id, name: `模型 ${config.id}`, model: config.model, executionScope: 'external',
      imageCapacity: capacity,
      ...(config.visionConfigFingerprint ? { visionConfigFingerprint: config.visionConfigFingerprint } : {}),
      analyze: async input => analyzeVideoWithVision({
        filePath: input.filePath as string, videoJobId: input.assetId as string,
        providerId: config.id, model: config.model, cacheDir: input.cacheDir as string,
        signal: input.signal as AbortSignal, sourceName: input.sourceName as string | null | undefined,
        logicalCode: input.logicalCode as string | null | undefined,
        materialFields: input.materialFields as Record<string, string> | undefined,
        combinedBoundary: input.combinedBoundary as boolean | undefined,
        dynamicGrid: input.dynamicGrid as boolean | undefined,
        actionEvidence: input.actionEvidence as boolean | undefined,
        imageCapacity: capacity,
        ...(input.sellingPointVision ? { sellingPointVision: input.sellingPointVision as never } : {}),
      }, { complete: async <T>(request: { images?: Array<{ label?: string }>; userPrompt: string; systemPrompt: string }) => {
        calls.push(request);
        return await (config.complete ?? completeReply)(request) as T;
      } }),
    };
    return model;
  }
  const model1 = createModel({ id: 'c-vision', model: 'c-vision/1' });
  let notes1 = readFormulaMaterialNotes(db, 'pt', ptBatch);
  notes1 = await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: notes1.revision, bindingIds: [ptBinding.id], actionEvidence: true,
  }, model1 as never);
  assert.equal(notes1.run?.state, 'completed', JSON.stringify(notes1.run?.errors));
  assert.equal(notes1.run?.succeeded, 1);
  assert.equal(calls.length, 1, '一条素材定向首轮只调一次视觉模型');
  assert.equal(calls[0]!.images!.length, 10, '编排入口也发 10 张独立分图');
  assert.equal(new Set(calls[0]!.images!.map(image => image.label)).size, 10);
  assert.match(calls[0]!.userPrompt, /要求ID req-open/);
  assert.match(calls[0]!.userPrompt, /要求ID req-stroke/);
  assert.match(calls[0]!.userPrompt, /要求ID req-knock/);
  const ptItem = notes1.items.find(item => item.bindingId === ptBinding.id)!;
  assert.equal(ptItem.profile?.content.description, '模特展示窗帘拉链', '基础说明来自同一首轮请求');
  assert(ptItem.profile?.content.sellingPoints.includes('顺滑拉链'));
  assert.equal(ptItem.folders?.[0], 'selling_process');
  const savedAnalysis = readFormulaMaterialAnalysis(db, 'pt', ptBinding.contentFingerprint)!;
  assert.equal(savedAnalysis.analysis.action?.seen, true);
  assert.equal(savedAnalysis.analysis.actionEvidence?.facts.length, 1);
  assert.equal(savedAnalysis.analysis.sellingPointEvidence?.entries.length, 1);

  const readByBinding = readFormulaMaterialSellingPointEvidence(db, 'pt', {
    batchId: ptBatch, bindingId: ptBinding.id, libraryId: 'lib-1', libraryRevision: 1, requirementId: 'req-open',
  });
  assert.equal(readByBinding.contentFingerprint, ptBinding.contentFingerprint, '按素材绑定解析内容指纹');
  assert.equal(readByBinding.requirement?.status, 'supported');
  assert.deepEqual(readByBinding.requirement?.evidenceFrames, [1, 2]);
  assert.equal(readByBinding.requirement?.evidenceTimesUs.length, 2);
  assert.equal(readByBinding.requirement?.evidenceTimesUs[0], 0);
  const readByContent = readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-1', requirementId: 'req-stroke',
  });
  assert.equal(readByContent.requirement?.status, 'unsupported', '反向/不同动作不能标为证实');
  assert.match(readByContent.requirement!.reason, /相反|轻抚/);
  const readUnknown = readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-1', requirementId: 'req-ghost',
  });
  assert.equal(readUnknown.requirement, null);
  assert.equal(readUnknown.requirements.length, 0);
  assert.equal(readUnknown.evidence, null, '未知 requirementId 不得命中证据');
  const fullRead = readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-1', libraryRevision: 1,
  });
  assert.equal(fullRead.evidence?.requirements.length, 3);
  assert.equal(fullRead.evidence!.requirements.find(item => item.requirementId === 'req-knock')!.status, 'uncertain');
  assert(fullRead.evidence!.issues.some(issue => issue.includes('ghost')));

  // 重复调用幂等：同库同模型同内容不重复调模型、不重复计费。
  const callsBeforeIdempotent = calls.length;
  const idempotent = await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pt', ptBatch).revision, bindingIds: [ptBinding.id],
  }, model1 as never);
  assert.equal(calls.length, callsBeforeIdempotent, '相同输入重复调用复用基础观察与定向证据');
  assert.equal(idempotent.run?.state, 'completed');

  // 改勾选不改需求指纹：不重抽帧、不重调模型，证据仍可读。
  updateSellingPointChecks(db, 'pt', {
    libraryId: 'lib-1', expectedRevision: 1, checks: [{ pointId: lib1.factB, checked: false }],
  });
  const callsBeforeCheck = calls.length;
  await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pt', ptBatch).revision, bindingIds: [ptBinding.id],
  }, model1 as never);
  assert.equal(calls.length, callsBeforeCheck, '勾选变化不重抽帧、不重调模型');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-1', requirementId: 'req-open',
  }).requirement?.status, 'supported');

  // 展示名（主题标题）变化：需求 ID/文本/摘要版本未变，不重调模型。
  const lib1Row = db.prepare('SELECT reportJson FROM live_mixcut_viral_selling_point_libraries WHERE id=?')
    .get('lib-1') as { reportJson: string };
  const renamedReport = JSON.parse(lib1Row.reportJson);
  renamedReport.summary.themes[0].title = '展示名已改';
  db.prepare('UPDATE live_mixcut_viral_selling_point_libraries SET reportJson=? WHERE id=?')
    .run(JSON.stringify(renamedReport), 'lib-1');
  const renamedReadiness = readSellingPointVisionReadiness(db, 'pt');
  assert.equal(renamedReadiness.state, 'targeted');
  assert.equal(renamedReadiness.state === 'targeted' ? renamedReadiness.context.requirementsFingerprint : null,
    readinessContext1!.requirementsFingerprint, '展示名变化不改需求指纹');
  const callsBeforeRename = calls.length;
  await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pt', ptBatch).revision, bindingIds: [ptBinding.id],
  }, model1 as never);
  assert.equal(calls.length, callsBeforeRename, '展示名变化复用定向证据');

  const reissued = { ...readinessContext1!, libraryId: 'new-ids', libraryRevision: 2,
    requirements: readinessContext1!.requirements.map(req => ({ ...req, id: 'new-' + req.id, themeId: 'new-' + req.themeId })) };
  const history = { version: evidenceModule.MATERIAL_SELLING_POINT_EVIDENCE_SET_VERSION, entries: [fullRead.evidence!] } as const;
  const oldSet = { ...history, entries: [...history.entries] };
  const reissuedRequest = evidenceModule.sellingPointVisionRequest(reissued, model1);
  assert.equal(evidenceModule.hasSellingPointEvidenceForContext(oldSet, reissued), true);
  assert.equal(evidenceModule.hasSellingPointEvidenceForRequest(oldSet, reissuedRequest), true);
  const reused = evidenceModule.reuseSellingPointObservation(oldSet, reissued);
  assert.equal(reused?.libraryId, 'lib-1', '新库复用时保留来源版本');
  assert.deepEqual(reused?.requirements.map(row => row.requirementId), reissued.requirements.map(row => row.id));
  assert.equal(oldSet.entries[0]!.requirements[0]!.requirementId.startsWith('new-'), false);
  assert.equal(evidenceModule.reuseSellingPointObservation(oldSet, { ...reissued,
    requirements: reissued.requirements.map(req => ({ ...req, text: '相反方向' })) }), null);
  assert.equal(evidenceModule.hasSellingPointEvidenceForRequest(oldSet,
    evidenceModule.sellingPointVisionRequest(reissued, { id: 'different', model: 'another' })), false);

  // 换卖点库版本（需求文字/ID 变化）：旧证据不误用，重取一次并保留旧版本历史。
  seedLibrary('pt', {
    libraryId: 'lib-2', revision: 2,
    requirements: [
      { id: 'req-open-v2', text: '手拉合窗帘拉链' },
      { id: 'req-stroke-v2', text: '手指轻抚面料表面' },
      { id: 'req-knock-v2', text: '手指叩击软包表面' },
    ],
  });
  assert.equal(readSellingPointVisionReadiness(db, 'pt').state, 'targeted');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', libraryRevision: 2,
  }).evidence, null, '新库版本还没有定向证据，不误用旧结论');
  const callsBeforeV2 = calls.length;
  const notesV2 = await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pt', ptBatch).revision, bindingIds: [ptBinding.id],
  }, model1 as never);
  assert.equal(notesV2.run?.state, 'completed', JSON.stringify(notesV2.run?.errors));
  assert.equal(calls.length, callsBeforeV2 + 1, '换卖点依据必须重新取一次定向证据');
  assert.match(calls.at(-1)!.userPrompt, /要求ID req-open-v2/);
  assert.match(calls.at(-1)!.userPrompt, /手拉合窗帘拉链/);
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', libraryRevision: 2, requirementId: 'req-open-v2',
  }).requirement?.status, 'supported');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', requirementId: 'req-knock-v2',
  }).requirement?.status, 'supported');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-1', libraryRevision: 1, requirementId: 'req-open',
  }).requirement?.status, 'supported', '旧库版本证据按版本保留可读');
  const rowAfterV2 = readFormulaMaterialAnalysis(db, 'pt', ptBinding.contentFingerprint)!;
  assert.equal(rowAfterV2.analysis.sellingPointEvidence?.entries.length, 2, '新旧绑定键各自保留');
  assert.equal(rowAfterV2.analysis.summary, '模特展示窗帘拉链', '基础观察按内容首份保留，不被重取覆盖');

  // 换模型：同库版本也要为该模型单独取证据；旧模型证据仍按其身份可读，不串用。
  const model2 = createModel({ id: 'c-vision-2', model: 'c-vision/2' });
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', providerId: 'c-vision-2', model: 'c-vision/2',
  }).evidence, null, '新模型不得复用旧模型定向结论');
  const callsBeforeModel2 = calls.length;
  const notesModel2 = await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pt', ptBatch).revision, bindingIds: [ptBinding.id],
  }, model2 as never);
  assert.equal(notesModel2.run?.state, 'completed', JSON.stringify(notesModel2.run?.errors));
  assert.equal(calls.length, callsBeforeModel2 + 1, '换模型必须重取定向证据');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', providerId: 'c-vision-2', model: 'c-vision/2',
    requirementId: 'req-open-v2',
  }).requirement?.status, 'supported');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', providerId: 'c-vision', model: 'c-vision/1',
    requirementId: 'req-open-v2',
  }).requirement?.status, 'supported', '旧模型证据仍按模型身份可读');
  assert.equal(readFormulaMaterialAnalysis(db, 'pt', ptBinding.contentFingerprint)!
    .analysis.sellingPointEvidence?.entries.length, 3);

  // 配置/容量变化：旧证据不误用；容量不足按现有容量检查拒绝且不调用模型。
  const model3 = createModel({
    id: 'c-vision-2', model: 'c-vision/2', imageCapacity: { maxImages: 9, maxEncodedBytes: 20 * 1024 * 1024 },
  });
  const callsBeforeCap = calls.length;
  const capacityRun = await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pt', ptBatch).revision, bindingIds: [ptBinding.id],
  }, model3 as never);
  assert.equal(capacityRun.run?.state, 'failed');
  assert.match(capacityRun.run!.errors[0]!.message, /9 张容量/);
  assert.equal(calls.length, callsBeforeCap, '容量不足不调用模型');
  const model3Identity = evidenceModule.sellingPointVisionModelIdentity(model3);
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', providerId: 'c-vision-2', model: 'c-vision/2',
    configFingerprint: model3Identity.configFingerprint,
  }).evidence, null, '配置变化后的新绑定没有旧模型结论');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', providerId: 'c-vision-2', model: 'c-vision/2',
    configFingerprint: evidenceModule.sellingPointVisionModelIdentity(model2).configFingerprint,
  }).requirement?.status, 'supported', '旧配置证据未被覆盖');

  // 同内容跨批次复用基础观察与定向证据（相同逻辑编号/提示词身份）。
  const ptBatch2 = createBatchProduction(db, 'pt', '定向二批', undefined, { planningMode: 'formula' });
  const ptBinding2 = registerFormulaAssetBinding(db, 'pt', ptBatch2, {
    assetId: ptAsset, sourcePath: '素材/G1_定向.mp4',
  });
  const callsBeforeBatch2 = calls.length;
  let notesBatch2 = readFormulaMaterialNotes(db, 'pt', ptBatch2);
  notesBatch2 = await organizeFormulaMaterialNotes(db, 'pt', ptBatch2, {
    expectedRevision: notesBatch2.revision, bindingIds: [ptBinding2.id],
  }, model1 as never);
  assert.equal(notesBatch2.run?.state, 'completed', JSON.stringify(notesBatch2.run?.errors));
  assert.equal(calls.length, callsBeforeBatch2, '同内容跨批次复用基础观察与定向证据，不重复分析');
  assert.equal(notesBatch2.run?.succeeded, 1);
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    batchId: ptBatch2, bindingId: ptBinding2.id, libraryId: 'lib-2', requirementId: 'req-open-v2',
  }).requirement?.status, 'supported');
  assert.equal(readFormulaMaterialAnalysis(db, 'pt', ptBinding.contentFingerprint)!.id,
    readFormulaMaterialAnalysis(db, 'pt', ptBinding2.contentFingerprint)!.id, '同内容共享同一份分析行');

  // 人工说明与人工有效片段不受后台定向重取覆盖。
  const notesBeforeManual = readFormulaMaterialNotes(db, 'pt', ptBatch);
  const itemBeforeManual = notesBeforeManual.items.find(item => item.bindingId === ptBinding.id)!;
  await saveFormulaMaterialNote(db, 'pt', ptBatch, ptBinding.id, {
    expectedRevision: notesBeforeManual.revision,
    expectedProfileId: itemBeforeManual.profile?.id ?? null,
    content: { ...itemBeforeManual.profile!.content, description: '人工说明保留', evidence: [] },
  });
  const rangeView = readFormulaAssetRanges(db, 'pt', ptBatch);
  const rangeItem = rangeView.items.find(item => item.assetId === ptAsset)!;
  await saveFormulaAssetRanges(db, 'pt', ptBatch, {
    assetId: ptAsset, contentFingerprint: ptBinding.contentFingerprint,
    expectedInputRevision: rangeView.inputRevision, expectedRangeRevision: rangeItem.saved?.revision ?? 0,
    confirmed: true, ranges: [{ label: '人工范围', inUs: 200_000, outUs: 2_400_000, protected: null }],
  });
  const model3New = createModel({ id: 'c-vision-3', model: 'c-vision/3' });
  const notesAfterManual = await organizeFormulaMaterialNotes(db, 'pt', ptBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pt', ptBatch).revision, bindingIds: [ptBinding.id],
  }, model3New as never);
  assert.equal(notesAfterManual.run?.state, 'completed', JSON.stringify(notesAfterManual.run?.errors));
  const manualItem = notesAfterManual.items.find(item => item.bindingId === ptBinding.id)!;
  assert.equal(manualItem.profile?.content.description, '人工说明保留', '晚到定向结果不覆盖人工说明');
  assert(manualItem.profile?.manualFields.includes('description'));
  const rangeAfter = readFormulaAssetRanges(db, 'pt', ptBatch).items.find(item => item.assetId === ptAsset)!;
  assert.deepEqual([rangeAfter.saved?.ranges[0]?.inUs, rangeAfter.saved?.ranges[0]?.outUs], [200_000, 2_400_000],
    '定向重取不覆盖人工有效片段');
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'pt', {
    contentFingerprint: ptBinding.contentFingerprint, libraryId: 'lib-2', providerId: 'c-vision-3', model: 'c-vision/3',
    requirementId: 'req-open-v2',
  }).requirement?.status, 'supported', '人工修正后仍补齐新模型定向证据');

  // 旧通用观察可读；没有定向字段的旧记录不伪造定向结论。
  const legacyBatch = createBatchProduction(db, 'p', '无详情页通用批次', undefined, { planningMode: 'formula' });
  const legacyVideo = await managedVideo('p', 'legacy.mp4', testsrc('160x120', 25, 1));
  const legacyBinding = registerFormulaAssetBinding(db, 'p', legacyBatch, {
    assetId: legacyVideo, sourcePath: '素材/G1_旧通用.mp4',
  });
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: legacyBinding.contentFingerprint,
    analysis: { method, durationUs: 1_000_000, summary: '旧通用观察', sellingPoints: [], semanticTags: [],
      qualityIssues: [], coverFrameTimesUs: [], usableRanges: [], scenes: [] },
    provider: { id: 'old', name: '旧视觉', model: 'old/1' },
  });
  assert.equal(readFormulaMaterialSellingPointEvidence(db, 'p', {
    batchId: legacyBatch, bindingId: legacyBinding.id, requirementId: 'req-open',
  }).evidence, null, '旧记录缺新字段不伪造定向结论');
  assert.equal(readFormulaMaterialAnalysis(db, 'p', legacyBinding.contentFingerprint)?.analysis.summary, '旧通用观察');
  assert.deepEqual(readFormulaMaterialView(db, 'p', legacyBatch).items.find(item => item.assetId === legacyVideo)?.description,
    '旧通用观察');

  // 代理先就绪但卖点库未就绪：不抢跑、不调用模型、不产生分析运行。
  const waitingFile = await makeVideo('waiting.mp4', testsrc('160x120', 25, 1));
  const waitingAsset = await registerManagedCopy(db, 'pw', { sourcePath: waitingFile });
  const waitingBatch = createBatchProduction(db, 'pw', '等待卖点', undefined, { planningMode: 'formula' });
  const waitingBinding = registerFormulaAssetBinding(db, 'pw', waitingBatch, {
    assetId: waitingAsset, sourcePath: '素材/G1_等待.mp4',
  });
  const detailJpeg = await sharp({ create: { width: 600, height: 800, channels: 3, background: '#c33' } })
    .jpeg({ quality: 60 }).toBuffer();
  await importDetailPageImage(db, 'pw', { sourceName: '详情-1.jpg', bytes: detailJpeg });
  const waitingReadiness = readSellingPointVisionReadiness(db, 'pw');
  assert.equal(waitingReadiness.state, 'waiting');
  let waitingCalls = 0;
  const waitingModel = {
    id: 'wait-vision', name: '等待视觉', model: 'wait/1',
    analyze: async () => { waitingCalls += 1; return { method, summary: '不应调用' }; },
  };
  await assert.rejects(() => organizeFormulaMaterialNotes(db, 'pw', waitingBatch, {
    expectedRevision: readFormulaMaterialNotes(db, 'pw', waitingBatch).revision, bindingIds: [waitingBinding.id],
  }, waitingModel as never), /卖点库尚未就绪|仍在提取/);
  assert.equal(waitingCalls, 0, '卖点未就绪不调用画面模型');
  assert.equal(readFormulaMaterialNotes(db, 'pw', waitingBatch).run, null, '等待卖点就绪不创建消耗额度的分析运行');
  assert.equal(readSellingPointsView(db, 'pw').libraries.length, 0);

  console.log('formula-selling-point-vision: 10张独立分图/真实首末与短片不重复/VFR与旋转/代理原片映射/'
    + '未知ID与反方向和越界图号fail-closed/基础观察与逐项证据同轮/库版本与模型配置绑定/复用与人工保护/等待卖点通过');
} finally {
  const { processLifecycle } = await import('../lib/process-lifecycle.ts');
  for (const connection of processLifecycle.databases.values()) {
    try { connection.close(); } catch { /* already closed */ }
  }
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}
