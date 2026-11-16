import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { register } from 'node:module';

register('./typescript-extension-loader.mjs', import.meta.url);

/**
 * 票 05：无脚本整池分析、一轮冻结、自动用途与失败恢复。
 *
 * 真实临时 SQLite、真实托管媒体与抽帧；外部模型只换成本地 HTTP 替身。
 * 不调用任何真实供应商。
 */

interface VisionCall {
  sourceName: string;
  images: number;
  /** analysis=全片观察；review=票 03 的首尾局部复核。 */
  kind?: 'analysis' | 'review';
}

interface ClassificationCall {
  sourceName: string;
  prompt: string;
}

interface Behavior {
  folders?: unknown;
  classifyFolders?: unknown;
  visionStatus?: number;
  classifyStatus?: number;
  delayMs?: number;
  hold?: Held;
}

interface Held {
  entered: Promise<void>;
  released: Promise<void>;
  notifyEntered(): void;
  release(): void;
}

function held(): Held {
  let notifyEntered!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { notifyEntered = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  return { entered, released, notifyEntered, release };
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'material-auto-classify-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';
delete process.env.CREATIVE_STUDIO_VOLC_ASR_API_KEY;
delete process.env.FINAL_EDIT_ALIGNMENT_BASE_URL;
delete process.env.FINAL_EDIT_ALIGNMENT_API_KEY;

const behaviors = new Map<string, Behavior>();
const visionCalls: VisionCall[] = [];
const classificationCalls: ClassificationCall[] = [];
const fixtureErrors: string[] = [];
const answer = (response: http.ServerResponse, value: unknown, status = 200) => {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(status === 200
    ? { choices: [{ message: { content: JSON.stringify(value) } }] }
    : { error: { message: String(value) } }));
};

const fixture = http.createServer(async (request, response) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    assert.equal(request.url, '/v1/chat/completions');
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      model: string;
      messages: Array<{ role: string; content: string | Array<{ type: string; text?: string; image_url?: { url: string } }> }>;
    };
    const content = payload.messages.find(message => message.role === 'user')!.content;
    const prompt = typeof content === 'string'
      ? content
      : content.find(part => part.type === 'text')?.text ?? '';
    const sourceName = prompt.match(/^素材文件名：(.*)$/m)?.[1] ?? '';
    const behavior = behaviors.get(sourceName) ?? {};
    if (typeof content !== 'string') {
      const images = content.filter(part => part.type === 'image_url');
      const kind = prompt.includes('这次不是看整套全片图片') ? 'review' as const : 'analysis' as const;
      visionCalls.push({ sourceName, images: images.length, kind });
      assert(images.length > 0, '真实抽帧必须上传图片');
      for (const image of images) assert(image.image_url?.url.startsWith('data:image/jpeg;base64,'));
      behavior.hold?.notifyEntered();
      if (behavior.hold) await behavior.hold.released;
      if (behavior.delayMs) await new Promise(resolve => setTimeout(resolve, behavior.delayMs));
      if (behavior.visionStatus) {
        answer(response, 'fixture vision failed', behavior.visionStatus);
        return;
      }
      if (kind === 'review') {
        // 票 03：首尾局部复核请求只回复核结构；图片数量不超过全片请求上限。
        assert(images.length <= 50, '复核请求图片数不超过全片上限');
        answer(response, {
          kind: 'entire', startFrame: 1, endFrame: images.length,
          startEvidence: ['首尾仍在正式画面'], endEvidence: ['首尾仍在正式画面'],
          startReason: '首帧已进入正式状态', endReason: '尾帧仍属正式内容',
          reason: 'fixture 复核确认整段', audioUsed: false,
        });
        return;
      }
      answer(response, {
        summary: `画面观察：${sourceName}`,
        sellingPoints: [],
        semanticTags: [],
        qualityIssues: [],
        coverFrames: [1],
        effectiveRange: { kind: 'entire', startFrame: 1, endFrame: images.length,
          startEvidence: ['整段正式内容'], endEvidence: ['整段正式内容'], reason: '测试素材整段可用' },
        action: {
          description: '展示产品', seen: true, kind: 'continuous',
          startFrame: 1, doneFrame: null, endFrame: images.length,
          prepFrames: null, reason: '从第一帧开始展示',
        },
        folders: behavior.folders,
      });
      return;
    }
    classificationCalls.push({ sourceName, prompt });
    assert(!prompt.includes('image_url'), '补归类只发已有观察文字，不重新上传媒体');
    assert(prompt.includes('这段素材没有重新抽帧'));
    behavior.hold?.notifyEntered();
    if (behavior.hold) await behavior.hold.released;
    if (behavior.classifyStatus) {
      answer(response, 'fixture classification failed', behavior.classifyStatus);
      return;
    }
    answer(response, { folders: behavior.classifyFolders, reason: 'fixture 依据已有观察归类' });
  } catch (error) {
    fixtureErrors.push(error instanceof Error ? error.message : String(error));
    if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'application/json' });
    if (!response.writableEnded) response.end(JSON.stringify({ error: { message: String(error) } }));
  }
});
await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixtureAddress = fixture.address();
assert(fixtureAddress && typeof fixtureAddress === 'object');
const fixtureOrigin = `http://127.0.0.1:${fixtureAddress.port}`;

const { NextRequest } = await import('next/server.js');
const projects = await import('../app/api/live-mixcut/projects/route.ts');
const providers = await import('../app/api/providers/script/route.ts');
const assets = await import('../app/api/live-mixcut/assets/import/route.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { getDb, closeDb } = await import('../lib/db.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { resolveVideoContentModel, VIDEO_ACTION_ANALYSIS_METHOD } = await import('../lib/media-core/adapters/video-analysis.ts');
const {
  organizeFormulaMaterialNotes, readFormulaMaterialNotes, cancelFormulaMaterialAnalysis,
} = await import('../lib/live-mixcut/formula/material-notes.ts');
const {
  saveFormulaMaterialAnalysis, readFormulaMaterialAnalysis,
} = await import('../lib/live-mixcut/formula/material-analysis.ts');
const { mapFormulaAssetBinding } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const {
  readFormulaMaterialFolderItem, queryFormulaMaterialFolders,
} = await import('../lib/live-mixcut/formula/material-folder-query.ts');
const {
  saveFormulaMaterialFolders, applyFormulaMaterialFolderClassification,
} = await import('../lib/live-mixcut/formula/material-folder-store.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { usableMaterialNote } = await import('../lib/live-mixcut/formula/material-content.ts');

function json(url: string, body: unknown) {
  return new NextRequest(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  assert(response.ok, `${response.status}: ${JSON.stringify(body)}`);
  return body as T;
}

let colorCursor = 0x202020;
function nextColor(): string {
  colorCursor = (colorCursor + 0x1731) & 0xffffff;
  return `0x${colorCursor.toString(16).padStart(6, '0')}`;
}

async function upload(projectId: string, batchId: string, sourceName: string): Promise<string> {
  const file = path.join(root, `${batchId}-${sourceName}`);
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${nextColor()}:s=64x96:r=24:d=0.8`, '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p', '-y', file]);
  const form = new FormData();
  form.append('files', new File([fs.readFileSync(file)], sourceName, { type: 'video/mp4' }));
  const result = await read<{ receipts: Array<{ bindingId?: string }> }>(await assets.POST(new NextRequest(
    `http://localhost/api/live-mixcut/assets/import?projectId=${encodeURIComponent(projectId)}&formulaBatchId=${encodeURIComponent(batchId)}`,
    { method: 'POST', body: form },
  )));
  assert(result.receipts[0]?.bindingId);
  return result.receipts[0].bindingId!;
}

let projectId = '';
let db: ReturnType<typeof getDb>;
try {
  const provider = await read<{ id: string }>(await providers.POST(json('http://localhost/api/providers/script', {
    name: '本地归类验收', baseUrl: fixtureOrigin, apiKey: 'fixture-only', model: 'fixture-vision',
    supportsVision: true, executionScope: 'external',
  })));
  const created = await read<{ project: { id: string; batchId: string } }>(await projects.POST(
    json('http://localhost/api/live-mixcut/projects', {
      storeCode: 'K店', productCode: 'CLASS05', editorName: '自动归类验收',
    }),
  ));
  projectId = created.project.id;
  db = getDb();
  const mainBatch = created.project.batchId;

  behaviors.set('IMG_多用途.mp4', { folders: ['promo_ending', 'hook_opening', 'promo_ending'] });
  behaviors.set('IMG_空用途.mp4', { folders: [] });
  behaviors.set('IMG_未知用途.mp4', { folders: ['不存在的用途'] });
  behaviors.set('IMG_格式错误.mp4', { folders: 'hook_opening' });
  behaviors.set('IMG_服务失败.mp4', { visionStatus: 500 });
  behaviors.set('VO1_口播用途.mp4', { folders: ['speech_opening'] });
  const mainNames = [...behaviors.keys()];
  for (const name of mainNames) await upload(projectId, mainBatch, name);
  assert.equal(visionCalls.length, 0, '导入本身不调用模型');
  assert.equal(classificationCalls.length, 0, '导入本身不补归类');

  let mainNotes = readFormulaMaterialNotes(db, projectId, mainBatch);
  assert.deepEqual(mainNotes.analysisScope, { codes: null, basis: 'all-materials' }, '没有脚本也按整池分析');
  assert.equal(mainNotes.defaultSelection.length, 6, '无脚本、无编号、未被引用的可用原片都进入默认分析范围');
  const model = await resolveVideoContentModel(provider.id);
  const revisionBeforeAnalysis = mainNotes.revision;
  mainNotes = await organizeFormulaMaterialNotes(db, projectId, mainBatch, {
    expectedRevision: mainNotes.revision, rateLimitDelaysMs: [5, 5, 5], visionTimeoutMs: 30_000,
  }, model);
  assert.ok(mainNotes.revision > revisionBeforeAnalysis, '画面说明和自动归类落库后推进统一资料版本');
  assert.equal(mainNotes.run?.state, 'failed', '单条视觉失败与格式错误不会伪装成全部成功');
  assert.equal(mainNotes.run?.total, 6);
  assert.deepEqual(mainNotes.run?.progress.organize, { total: 6, done: 6, failed: 0 });
  assert.deepEqual(mainNotes.run?.progress.video, { total: 6, done: 5, failed: 1 });
  assert.deepEqual(mainNotes.run?.progress.review, { total: 5, done: 5, failed: 0 },
    '整段初判自动进入首尾局部复核，失败的一条不进入复核');
  assert.deepEqual(mainNotes.run?.progress.classify, { total: 6, done: 4, failed: 1, empty: 1, unknown: 1, manual: 0 });
  assert.equal(mainNotes.run?.succeeded, 5, '画面成功即保留，归类格式错不抹掉画面');
  assert.equal(mainNotes.run?.errors.filter(error => error.stage === 'video').length, 1);
  assert.equal(mainNotes.run?.errors.filter(error => error.stage === 'classify').length, 1);
  assert.deepEqual(new Set(mainNotes.run?.bindingIds), new Set(mainNotes.items.map(item => item.bindingId)));

  const byName = (name: string) => mainNotes.items.find(item => item.sourceName === name)!;
  const multi = byName('IMG_多用途.mp4');
  assert.deepEqual(multi.folders, ['hook_opening', 'promo_ending'], '多用途去重并按固定词表排序');
  assert.equal(multi.classification?.status, 'assigned');
  assert.deepEqual(multi.classification?.rejected, []);
  const empty = byName('IMG_空用途.mp4');
  assert.deepEqual(empty.folders, []);
  assert.equal(empty.classification?.status, 'empty');
  assert(empty.analysis, '空用途不是分析失败');
  assert.equal(usableMaterialNote(empty), true, '未分类仍可继续取用');
  const unknown = byName('IMG_未知用途.mp4');
  assert.deepEqual(unknown.folders, []);
  assert.equal(unknown.classification?.status, 'unknown');
  assert.deepEqual(unknown.classification?.rejected, ['不存在的用途']);
  assert.match(unknown.classification?.reason ?? '', /不在固定词表/);
  const malformed = byName('IMG_格式错误.mp4');
  assert.equal(malformed.classification?.status, 'invalid');
  assert(malformed.analysis, '用途格式错误不删除已保存的画面资料');
  assert.equal(usableMaterialNote(malformed), true, '用途格式错误不否定画面可用');
  const revisionBeforeClassificationOnly = readFormulaMaterialNotes(db, projectId, mainBatch).revision;
  applyFormulaMaterialFolderClassification(db, projectId, mainBatch, {
    assetId: empty.source.assetId,
    prediction: { status: 'unknown', folders: [], rejected: ['待复查'], reason: '再次归类仍无法确定用途' },
    source: 'vision',
    analysisId: empty.analysis?.id ?? null,
    contentFingerprint: empty.source.contentFingerprint,
    provider: null,
  });
  assert.ok(readFormulaMaterialNotes(db, projectId, mainBatch).revision > revisionBeforeClassificationOnly,
    '归类状态变化也推进统一资料版本，即使用途仍为空');
  const serviceFailure = byName('IMG_服务失败.mp4');
  assert.equal(serviceFailure.analysis, null);
  assert.equal(serviceFailure.classification, null);
  const voice = byName('VO1_口播用途.mp4');
  assert(voice.voiceOver);
  assert(voice.analysis, 'VO 素材也补用途所需的视觉观察');
  assert.deepEqual(voice.folders, ['speech_opening']);
  assert.equal(voice.speech?.status, 'unconfigured');
  const mainView = readFormulaMaterialView(db, projectId, mainBatch);
  const voiceView = mainView.items.find(item => item.assetId === voice.source.assetId)!;
  assert.equal(voiceView.analysis?.usableInUs, 0);
  assert.equal(voiceView.usableInUs, null, '抽帧结果不能冒充 VO 的实际原声区间');
  assert.equal(voiceView.usableOutUs, null);

  const mainFolders = queryFormulaMaterialFolders(db, projectId, mainBatch);
  assert.equal(mainFolders.counts.all, 6);
  assert.equal(mainFolders.counts.folders.hook_opening, 1);
  assert.equal(mainFolders.counts.folders.promo_ending, 1);
  assert.equal(mainFolders.counts.folders.speech_opening, 1);
  assert.equal(mainFolders.counts.uncategorized, 4, '空、未知、格式错误和视觉失败都仍留在未分类');

  const callsBeforeReads = visionCalls.length + classificationCalls.length;
  readFormulaMaterialNotes(db, projectId, mainBatch);
  queryFormulaMaterialFolders(db, projectId, mainBatch, { folder: 'uncategorized', query: 'IMG' });
  readFormulaMaterialFolderItem(db, projectId, mainBatch, empty.source.assetId);
  const manualSave = saveFormulaMaterialFolders(db, projectId, mainBatch, {
    assetId: empty.source.assetId, folders: ['pain_opening'], expectedRevision: empty.foldersRevision,
  });
  saveFormulaMaterialFolders(db, projectId, mainBatch, {
    assetId: empty.source.assetId, folders: [], expectedRevision: manualSave.revision,
  });
  assert.equal(visionCalls.length + classificationCalls.length, callsBeforeReads,
    '刷新、切文件夹和人工改分类都不产生外部调用');

  // 人工用途与画面失败互不影响：人工先写，迟到归类仍保留人工用途，画面照常落库。
  const manualBatch = createBatchProduction(db, projectId, '人工优先', undefined, { planningMode: 'formula' });
  behaviors.set('IMG_人工保留.mp4', { folders: ['hook_opening'], hold: held() });
  behaviors.set('IMG_人工清空.mp4', { folders: ['promo_ending'], hold: held() });
  await upload(projectId, manualBatch, 'IMG_人工保留.mp4');
  await upload(projectId, manualBatch, 'IMG_人工清空.mp4');
  let manualNotes = readFormulaMaterialNotes(db, projectId, manualBatch);
  const preserved = manualNotes.items.find(item => item.sourceName === 'IMG_人工保留.mp4')!;
  const cleared = manualNotes.items.find(item => item.sourceName === 'IMG_人工清空.mp4')!;
  const manualRun = organizeFormulaMaterialNotes(db, projectId, manualBatch,
    { expectedRevision: manualNotes.revision, visionTimeoutMs: 30_000 }, model);
  await Promise.all([behaviors.get('IMG_人工保留.mp4')!.hold!.entered, behaviors.get('IMG_人工清空.mp4')!.hold!.entered]);
  saveFormulaMaterialFolders(db, projectId, manualBatch, {
    assetId: preserved.source.assetId, folders: ['pain_opening'], expectedRevision: preserved.foldersRevision,
  });
  saveFormulaMaterialFolders(db, projectId, manualBatch, {
    assetId: cleared.source.assetId, folders: [], expectedRevision: cleared.foldersRevision,
  });
  behaviors.get('IMG_人工保留.mp4')!.hold!.release();
  behaviors.get('IMG_人工清空.mp4')!.hold!.release();
  manualNotes = await manualRun;
  const preservedAfter = manualNotes.items.find(item => item.bindingId === preserved.bindingId)!;
  const clearedAfter = manualNotes.items.find(item => item.bindingId === cleared.bindingId)!;
  assert.deepEqual(preservedAfter.folders, ['pain_opening'], '迟到 AI 不覆盖人工用途');
  assert.equal(preservedAfter.classification?.status, 'manual');
  assert.equal(preservedAfter.analysis !== null, true, '人工用途不阻断画面和说明补齐');
  assert.equal(preservedAfter.profile?.provenance.visualObservation, true);
  assert.deepEqual(clearedAfter.folders, [], '人工清空也保留');
  assert.equal(clearedAfter.foldersOrigin, 'manual');
  assert.equal(clearedAfter.foldersRevision, 1);
  assert.equal(clearedAfter.classification?.status, 'manual');

  // 一轮启动后导入的新素材不加入这一轮；既有素材仍可完成。
  const frozenBatch = createBatchProduction(db, projectId, '冻结范围', undefined, { planningMode: 'formula' });
  behaviors.set('IMG_冻结慢.mp4', { folders: [], hold: held() });
  behaviors.set('IMG_冻结快.mp4', { folders: ['atmosphere_ending'] });
  behaviors.set('IMG_后导入.mp4', { folders: ['hook_opening'] });
  await upload(projectId, frozenBatch, 'IMG_冻结慢.mp4');
  await upload(projectId, frozenBatch, 'IMG_冻结快.mp4');
  let frozenNotes = readFormulaMaterialNotes(db, projectId, frozenBatch);
  const frozenRun = organizeFormulaMaterialNotes(db, projectId, frozenBatch,
    { expectedRevision: frozenNotes.revision, visionTimeoutMs: 30_000 }, model);
  await behaviors.get('IMG_冻结慢.mp4')!.hold!.entered;
  await upload(projectId, frozenBatch, 'IMG_后导入.mp4');
  behaviors.get('IMG_冻结慢.mp4')!.hold!.release();
  frozenNotes = await frozenRun;
  const frozenNames = new Set(frozenNotes.items.map(item => item.sourceName));
  assert.deepEqual(new Set(frozenNotes.run?.bindingIds.map(id =>
    frozenNotes.items.find(item => item.bindingId === id)?.sourceName)), new Set(['IMG_冻结慢.mp4', 'IMG_冻结快.mp4']));
  assert.equal(frozenNotes.run?.total, 2, '运行中导入不扩大本轮');
  assert.equal(frozenNotes.items.find(item => item.sourceName === 'IMG_后导入.mp4')?.analysis, null);
  assert(!visionCalls.some(call => call.sourceName === 'IMG_后导入.mp4'), '后导入素材没有暗中花模型费');
  assert(frozenNames.has('IMG_后导入.mp4'), '它仍在素材池里等待下一次显式分析');

  // 输入在模型响应返回前变更：旧响应可留作内容缓存，但不得推进当前说明或用途；
  // 同一轮里没有变更的另一条素材照常补齐，不能因无关集合版本变化一起丢弃。
  const staleBatch = createBatchProduction(db, projectId, '输入变更', undefined, { planningMode: 'formula' });
  behaviors.set('IMG_输入变更.mp4', { folders: ['hook_opening'], hold: held() });
  behaviors.set('IMG_无关保留.mp4', { folders: ['promo_ending'] });
  await upload(projectId, staleBatch, 'IMG_输入变更.mp4');
  await upload(projectId, staleBatch, 'IMG_无关保留.mp4');
  let staleNotes = readFormulaMaterialNotes(db, projectId, staleBatch);
  const changing = staleNotes.items.find(item => item.sourceName === 'IMG_输入变更.mp4')!;
  const staleRun = organizeFormulaMaterialNotes(db, projectId, staleBatch,
    { expectedRevision: staleNotes.revision, visionTimeoutMs: 30_000 }, model);
  await behaviors.get('IMG_输入变更.mp4')!.hold!.entered;
  const revisionBeforeChange = readFormulaMaterialNotes(db, projectId, staleBatch).revision;
  mapFormulaAssetBinding(db, projectId, staleBatch, changing.bindingId, {
    logicalCode: 'P90', expectedRevision: revisionBeforeChange,
  });
  behaviors.get('IMG_输入变更.mp4')!.hold!.release();
  staleNotes = await staleRun;
  const changedAfter = staleNotes.items.find(item => item.bindingId === changing.bindingId)!;
  const untouchedAfter = staleNotes.items.find(item => item.sourceName === 'IMG_无关保留.mp4')!;
  assert.equal(changedAfter.logicalCode, 'P90', '当前编号已经更新');
  assert(changedAfter.analysis, '画面观察按内容指纹仍可缓存');
  assert.equal(readFormulaMaterialAnalysis(db, projectId, changing.source.contentFingerprint)?.id,
    changedAfter.analysis?.id);
  assert.deepEqual(changedAfter.folders, [], '过期响应不能写用途');
  assert.equal(changedAfter.classification, null, '过期响应不能写归类记录');
  assert.notEqual(changedAfter.profile?.provenance.visualObservation, true, '过期响应不能推进画面说明');
  assert.equal(changedAfter.profile?.content.description, '文件名「IMG 输入变更」；素材表没有画面描述。',
    '当前有效说明仍是输入变更前的程序底稿');
  assert.equal(changedAfter.stale, true, '旧资料明确标为待更新');
  assert.equal(untouchedAfter.analysis !== null, true, '无关素材仍照常完成');
  assert.deepEqual(untouchedAfter.folders, ['promo_ending'], '无关素材的归类不被连带丢弃');
  assert.equal(untouchedAfter.profile?.provenance.visualObservation, true);
  assert.equal(staleNotes.run?.skipped, 1, '只跳过输入已变更的一条');

  // 停止后保留已完成；重试只补未完成项。
  const stopBatch = createBatchProduction(db, projectId, '停止重试', undefined, { planningMode: 'formula' });
  behaviors.set('IMG_停止慢.mp4', { folders: ['experience_process'], hold: held() });
  behaviors.set('IMG_停止快.mp4', { folders: ['selling_process'] });
  await upload(projectId, stopBatch, 'IMG_停止慢.mp4');
  await upload(projectId, stopBatch, 'IMG_停止快.mp4');
  let stopNotes = readFormulaMaterialNotes(db, projectId, stopBatch);
  const stopRun = organizeFormulaMaterialNotes(db, projectId, stopBatch,
    { expectedRevision: stopNotes.revision, visionTimeoutMs: 30_000 }, model);
  await behaviors.get('IMG_停止慢.mp4')!.hold!.entered;
  await new Promise(resolve => setTimeout(resolve, 100));
  stopNotes = readFormulaMaterialNotes(db, projectId, stopBatch);
  const running = stopNotes.run!;
  cancelFormulaMaterialAnalysis(db, projectId, stopBatch, {
    expectedRevision: stopNotes.revision, runId: running.id,
  });
  behaviors.get('IMG_停止慢.mp4')!.hold!.release();
  stopNotes = await stopRun;
  const slowAfterStop = stopNotes.items.find(item => item.sourceName === 'IMG_停止慢.mp4')!;
  const fastAfterStop = stopNotes.items.find(item => item.sourceName === 'IMG_停止快.mp4')!;
  assert.equal(stopNotes.run?.state, 'cancelled');
  assert(fastAfterStop.analysis, '停止后已完成结果保留');
  assert.equal(slowAfterStop.analysis, null, '迟到画面不能落库');
  const beforeRetry = visionCalls.length;
  stopNotes = await organizeFormulaMaterialNotes(db, projectId, stopBatch,
    { expectedRevision: stopNotes.revision, visionTimeoutMs: 30_000 }, model);
  assert.equal(stopNotes.run?.state, 'completed');
  const retried = visionCalls.slice(beforeRetry);
  assert.deepEqual(retried.filter(call => call.kind !== 'review').map(call => call.sourceName),
    ['IMG_停止慢.mp4'], '重试只补未完成项');
  assert.deepEqual(retried.filter(call => call.kind === 'review').map(call => call.sourceName), [],
    'the retired reviewBoundary adapter is not part of the explicit run');
  assert.deepEqual(stopNotes.run?.progress.review, { total: 2, done: 2, failed: 0 });
  assert.deepEqual(stopNotes.items.find(item => item.sourceName === 'IMG_停止慢.mp4')?.folders, ['experience_process']);

  // 单条超时单独记录，不连带其他结果。
  const timeoutBatch = createBatchProduction(db, projectId, '单条超时', undefined, { planningMode: 'formula' });
  behaviors.set('IMG_超时.mp4', { folders: ['hook_opening'], delayMs: 800 });
  await upload(projectId, timeoutBatch, 'IMG_超时.mp4');
  let timeoutNotes = readFormulaMaterialNotes(db, projectId, timeoutBatch);
  timeoutNotes = await organizeFormulaMaterialNotes(db, projectId, timeoutBatch,
    { expectedRevision: timeoutNotes.revision, visionTimeoutMs: 80 }, model);
  assert.equal(timeoutNotes.run?.state, 'failed');
  assert.match(timeoutNotes.run?.errors[0]?.message ?? '', /超过 1 秒/);
  assert.equal(timeoutNotes.items[0].analysis, null);

  // 已有观察缓存补归类：只发文字，不重新抽帧或上传媒体；命中后落为标准用途。
  const cachedBatch = createBatchProduction(db, projectId, '缓存补归类', undefined, { planningMode: 'formula' });
  const cachedBinding = await upload(projectId, cachedBatch, 'IMG_缓存观察.mp4');
  let cachedNotes = readFormulaMaterialNotes(db, projectId, cachedBatch);
  const cachedItem = cachedNotes.items.find(item => item.bindingId === cachedBinding)!;
  const cachedAnalysis = saveFormulaMaterialAnalysis(db, projectId, {
    contentFingerprint: cachedItem.source.contentFingerprint,
    analysis: {
      method: VIDEO_ACTION_ANALYSIS_METHOD, durationUs: 800_000,
      summary: '人物试坐沙发并起身', sellingPoints: ['坐感柔软'], semanticTags: ['人物', '客厅'],
      qualityIssues: [], coverFrameTimesUs: [100_000],
      usableRanges: [{ startUs: 100_000, endUs: 700_000, qualityScore: 1 }],
      scenes: [{ startUs: 0, endUs: 800_000, description: '人物坐下体验', labels: [], qualityScore: 1 }],
      action: { description: '坐下', seen: true, kind: 'discrete', startUs: 100_000, doneUs: 400_000,
        endUs: 700_000, prepUs: null, reason: '画面中坐下', stepUs: 250_000 },
    },
    provider: { id: 'seed', name: '既有观察', model: 'seed/1' },
  });
  behaviors.set('IMG_缓存观察.mp4', { classifyFolders: ['experience_process'] });
  const beforeCachedVision = visionCalls.length;
  cachedNotes = await organizeFormulaMaterialNotes(db, projectId, cachedBatch,
    { expectedRevision: cachedNotes.revision, visionTimeoutMs: 20_000 }, model);
  assert.equal(visionCalls.length, beforeCachedVision, '缓存补归类不重新读取或上传媒体');
  assert.deepEqual(classificationCalls.filter(call => call.sourceName === 'IMG_缓存观察.mp4').map(call => call.sourceName),
    ['IMG_缓存观察.mp4']);
  const classifiedCache = cachedNotes.items.find(item => item.bindingId === cachedBinding)!;
  assert.deepEqual(classifiedCache.folders, ['experience_process']);
  assert.equal(classifiedCache.classification?.status, 'assigned');
  assert.equal(classifiedCache.classification?.source, 'cached_observation');
  assert.equal(classifiedCache.classification?.analysisId, cachedAnalysis.id);
  assert.equal(classifiedCache.analysis?.id, cachedAnalysis.id, '补归类不改画面分析');

  // 分类失败只写失败记录，不清空此前 AI 用途或画面。
  const failedUpdate = applyFormulaMaterialFolderClassification(db, projectId, cachedBatch, {
    assetId: classifiedCache.source.assetId,
    prediction: { status: 'failed', folders: [], rejected: [], reason: 'fixture 服务暂不可用' },
    source: 'cached_observation', analysisId: cachedAnalysis.id,
    contentFingerprint: classifiedCache.source.contentFingerprint,
    provider: { id: provider.id, name: '本地归类验收', model: 'fixture-vision' },
  });
  assert.equal(failedUpdate.applied, false);
  assert.deepEqual(failedUpdate.folders, ['experience_process']);
  assert.equal(readFormulaMaterialAnalysis(db, projectId, classifiedCache.source.contentFingerprint)?.id, cachedAnalysis.id);
  const failedItem = readFormulaMaterialNotes(db, projectId, cachedBatch).items.find(item => item.bindingId === cachedBinding)!;
  assert.equal(failedItem.classification?.status, 'failed');
  assert.deepEqual(failedItem.folders, ['experience_process'], '分类失败不清空已有 AI 用途');
  cachedNotes = readFormulaMaterialNotes(db, projectId, cachedBatch);

  // 补归类服务失败：只记录归类失败，不重看媒体，也不删已保存的画面和用途。
  behaviors.get('IMG_缓存观察.mp4')!.classifyStatus = 500;
  const beforeFailedClassifyVision = visionCalls.length;
  const beforeFailedClassifyCalls = classificationCalls.length;
  cachedNotes = await organizeFormulaMaterialNotes(db, projectId, cachedBatch,
    { expectedRevision: cachedNotes.revision, visionTimeoutMs: 20_000 }, model);
  assert.equal(visionCalls.length, beforeFailedClassifyVision, '补归类服务失败不重新读取媒体');
  assert(classificationCalls.length > beforeFailedClassifyCalls, '失败时确实调用了补归类服务');
  assert.equal(cachedNotes.run?.state, 'failed');
  assert(cachedNotes.run?.errors.some(error => error.stage === 'classify' && /自动归类失败/.test(error.message)));
  const classifyFailedItem = cachedNotes.items.find(item => item.bindingId === cachedBinding)!;
  assert.equal(classifyFailedItem.classification?.status, 'failed');
  assert.equal(classifyFailedItem.analysis?.id, cachedAnalysis.id, '归类失败不删除画面资料');
  assert.deepEqual(classifyFailedItem.folders, ['experience_process'], '归类服务失败不清空已有用途');

  assert.deepEqual(fixtureErrors, [], '受控 HTTP 替身契约全程成立');
  console.log('material auto classify: 整池、冻结、多/空/未知/格式错、停止重试、迟到人工优先、缓存补归类与零外部读调用通过');
} finally {
  await new Promise<void>(resolve => fixture.close(() => resolve()));
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
