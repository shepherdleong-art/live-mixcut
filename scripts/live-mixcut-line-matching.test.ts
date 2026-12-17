/**
 * 逐句配镜（工单 05）的验收脚本。
 *
 * 从「一次生成」入口验收：先用稿子全文和冻结素材事实逐句找画面，得到有逐句依据的
 * 编号公式；找不到合格画面就明确报缺口，模型失败则标「匹配未完成」并可重试。
 * 所有模型都由测试注入假的，不调用任何真实收费服务。
 */
import { seedLiveMixcutProjects } from './live-mixcut-test-helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formula-line-matching-'));
process.env.LIVE_MIXCUT_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_DATA_ROOT = root;
process.env.CREATIVE_STUDIO_LIVE_MIXCUT_ENABLE = '1';

const { checkBatchProductionReadiness } = await import('../lib/live-mixcut/readiness.ts');
const { schemaUpgradeRuntimePaths } = await import('../lib/schema-upgrade/runtime.ts');
const { createBatchProduction } = await import('../lib/live-mixcut/versions.ts');
const { createFormulaImportSession, confirmFormulaImportSession } = await import('../lib/live-mixcut/formula/import-store.ts');
const { saveFormulaSettings, readFormulaSettings } = await import('../lib/live-mixcut/formula/settings-store.ts');
const { createFormulaGenerationRequest, readFormulaGenerationRequest } = await import('../lib/live-mixcut/formula/generation.ts');
const { getFormulaCollection } = await import('../lib/live-mixcut/formula/collection-store.ts');
const { registerManagedCopy } = await import('../lib/live-mixcut/media-catalog.ts');
const { registerFormulaAssetBinding, setFormulaMaterialDisabled } = await import('../lib/live-mixcut/formula/material-bindings.ts');
const { saveFormulaMaterialAnalysis, saveFormulaActionEvidence, readFormulaActionEvidence } = await import('../lib/live-mixcut/formula/material-analysis.ts');
const { readFormulaMaterialView } = await import('../lib/live-mixcut/formula/material-view.ts');
const { VIDEO_BOUNDARY_ANALYSIS_METHOD, VIDEO_ACTION_EVIDENCE_VERSION } = await import('../lib/media-core/adapters/video-analysis.ts');
const { EDITORIAL_RULES_VERSION } = await import('../lib/live-mixcut/editorial/action-state-policy.ts');
const { validateFormulaLineMatchDocument } = await import('../lib/live-mixcut/formula/line-match-store.ts');
const { runFfmpeg } = await import('../lib/ffmpeg.ts');
const { readFormulaLineMatch } = await import('../lib/live-mixcut/formula/line-match-store.ts');
const { evaluateFormulaLineCandidate, evaluateFormulaLines, resolveFormulaLineMatches,
  formulaScriptMatchLines } = await import('../lib/live-mixcut/formula/line-matching.ts');
const { selectFormulaOutputV2 } = await import('../lib/live-mixcut/formula/selection-v2.ts');
const { verifyFormulaCandidate } = await import('../lib/live-mixcut/formula/candidate-media.ts');
const { retryFormulaLineMatching } = await import('../lib/live-mixcut/formula/line-matching-retry.ts');
const { saveFormulaSelectionRules } = await import('../lib/live-mixcut/formula/selection-rules.ts');

type TextJsonModel = import('../lib/media-core/adapters/text-json.ts').TextJsonModel;
type FormulaGenerationRequest = import('../lib/live-mixcut/formula/generation.ts').FormulaGenerationRequest;

const db = new Database(path.join(root, 'workbench.db'));
let fileCounter = 0;

function createModel(handler: (body: Record<string, unknown>, call: number) => unknown): {
  model: TextJsonModel; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    model: {
      id: 'fixture', name: '测试文本模型', model: 'fixture-line-match',
      async complete(input: { userPrompt: string }) {
        calls += 1;
        const body = JSON.parse(input.userPrompt) as Record<string, unknown>;
        const result = handler(body, calls);
        if (result instanceof Error) throw result;
        return result;
      },
    },
  };
}

function lineKeys(body: Record<string, unknown>): string[] {
  const script = body.script as { lines: Array<{ text: string }> };
  return script.lines.map(line => line.text);
}

/** 模型按句返回候选：键是句子的开头几个字，值是该句的候选编号。 */
function candidatesFor(body: Record<string, unknown>,
  plan: Array<{ match: string; candidates: unknown[] }>): { lines: unknown[] } {
  const keys = lineKeys(body);
  return {
    lines: plan.map(item => ({ lineIndex: keys.findIndex(text => text.includes(item.match)), candidates: item.candidates })),
  };
}

interface MaterialSpec {
  code: string;
  file: string;
  summary: string;
  inUs: number;
  outUs: number;
  action?: { seen: boolean; startUs: number; doneUs: number | null; endUs: number };
  /** 02：同号多文件需要不同画面内容指纹时换色。 */
  variant?: number;
  /** 02：版本化动作/状态事实。 */
  evidence?: import('../lib/media-core/action-evidence.ts').VideoActionEvidence;
}

const workbookOf = (scripts: Array<{ number: string; platform: string; formula: string; bodyText: string }>) => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('脚本');
  sheet.addRow(['序号', '平台', '镜头数', '预估时长(s)', '画面分镜(逻辑镜号组合)', '脚本文案']);
  for (const script of scripts) {
    sheet.addRow([Number(script.number), script.platform, script.formula.split(/\s+/).length, 12, script.formula, script.bodyText]);
  }
  return book;
};

async function createBatch(name: string, scripts: Array<{ number: string; platform: string; formula: string; bodyText: string }>,
  copies: number, options: { source?: 'viral' | 'imported' } = {}) {
  const batchId = createBatchProduction(db, 'p', name, undefined, { planningMode: 'formula' });
  const book = workbookOf(scripts);
  // 逐稿契约显式区分：自动配镜稿重新逐句配镜；导入公式稿保留原有编号顺序。
  const filename = options.source === 'imported' ? '脚本.xlsx' : 'AI脚本-test.xlsx';
  const imported = await createFormulaImportSession(db, 'p', batchId, { kind: 'scripts', filename,
    bytes: Buffer.from(await book.xlsx.writeBuffer()), expectedRevision: 0,
    scriptMetadata: options.source === 'imported'
      ? { origin: 'formula_table', requiresLineMatching: false }
      : { origin: 'manuscript', requiresLineMatching: true } });
  confirmFormulaImportSession(db, 'p', batchId, imported.id, { expectedRevision: 0, excludedKeys: [] });
  const saved = await saveFormulaSettings(db, 'p', batchId, {
    expectedInputRevision: 1, expectedSettingsRevision: 0, scriptsSessionId: imported.id,
    settings: { selections: [{ key: '1:2', copies }], bgm: { mode: 'none', trackIds: [] } },
  });
  return { batchId, settingsId: saved.saved!.id, scriptsSessionId: imported.id };
}

async function addMaterial(batchId: string, spec: MaterialSpec) {
  const source = path.join(root, `fixture-${++fileCounter}.mp4`);
  // 每个素材一份内容不同的小视频：素材身份按内容指纹去重，不同画面必须是不同文件。
  const colors = ['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'white', 'gray'];
  const color = spec.variant !== undefined
    ? `0x${((fileCounter * 0x1f1f1f + 0x101010 + spec.variant * 0x070707) % 0xffffff).toString(16).padStart(6, '0')}`
    : colors[(spec.code.charCodeAt(1) * 7 + spec.code.length) % colors.length];
  await runFfmpeg(['-f', 'lavfi', '-i', `color=${color}:s=64x64:r=25:d=4`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', source]);
  const assetId = await registerManagedCopy(db, 'p', { sourcePath: source });
  const binding = registerFormulaAssetBinding(db, 'p', batchId, { assetId, sourcePath: `实拍/${spec.file}` });
  const collection = getFormulaCollection(db, 'p', batchId)!;
  const mediaRow = db.prepare('SELECT mediaJson FROM live_mixcut_assets WHERE id=?').get(assetId) as { mediaJson: string };
  const media = JSON.parse(mediaRow.mediaJson) as { durationUs?: number };
  const durationUs = media.durationUs ?? 4_000_000;
  saveFormulaMaterialAnalysis(db, 'p', {
    contentFingerprint: binding.contentFingerprint,
    provider: { id: 'fixture', name: '测试画面模型', model: 'fixture-vision' },
    analysis: {
      method: VIDEO_BOUNDARY_ANALYSIS_METHOD, durationUs, summary: spec.summary,
      sellingPoints: [], semanticTags: [], qualityIssues: [], coverFrameTimesUs: [],
      usableRanges: [{ startUs: 0, endUs: durationUs, qualityScore: 1 }],
      scenes: [{ startUs: 0, endUs: durationUs, description: spec.summary, labels: [], qualityScore: 1 }],
      ...(spec.action ? { action: { description: spec.summary, kind: 'discrete' as const, prepUs: null,
        reason: '测试动作打点', stepUs: 40_000, ...spec.action } } : {}),
      ...(spec.evidence ? { actionEvidence: spec.evidence } : {}),
    },
  });
  // 人工有效片段是这一版唯一被生成接受的有效片段依据（ADR-0009）。
  db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
    (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt) VALUES (?,?,?,?,1,?,?)`)
    .run(randomUUID(), collection.id, assetId, binding.contentFingerprint, JSON.stringify({
      origin: 'manual', audioStatus: 'pending', mediaDurationUs: durationUs,
      ranges: [{ id: randomUUID(), label: '测试有效片段', inUs: spec.inUs, outUs: spec.outUs, protected: null }],
    }), new Date().toISOString());
  return { assetId, binding, durationUs };
}

async function generate(batch: { batchId: string; settingsId: string }, requestKey: string,
  model: TextJsonModel | null, options: { rulesVersion?: 'formula-generation/1' | 'formula-generation/2';
    editorialRulesVersion?: typeof EDITORIAL_RULES_VERSION } = {}): Promise<FormulaGenerationRequest> {
  const view = readFormulaSettings(db, 'p', batch.batchId);
  return createFormulaGenerationRequest(db, 'p', batch.batchId, {
    requestKey, settingsId: batch.settingsId, expectedInputRevision: view.inputRevision,
    rulesVersion: options.rulesVersion ?? 'formula-generation/2', matchModel: model,
    ...(options.editorialRulesVersion ? { editorialRulesVersion: options.editorialRulesVersion } : {}),
  });
}

function slotCodes(request: FormulaGenerationRequest, outputIndex = 0): string[] {
  return request.outputs[outputIndex]!.slots.map(slot => slot.logicalCode);
}

try {
  db.pragma('foreign_keys=ON');
  db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL); INSERT INTO projects VALUES ('p','测试');");
  const readiness = { db, ...schemaUpgradeRuntimePaths(root) };
  assert.equal((await checkBatchProductionReadiness(readiness)).available, true);
  seedLiveMixcutProjects(readiness, ['p']);

  // 一、模型候选决定编号公式：分数高、动作落在有效片段里的素材当选；不合格候选留在结果里说明原因。
  const first = await createBatch('先配镜再定公式', [
    { number: '12', platform: '抖音', formula: 'M24 M39 M12', bodyText: '这个皮面纹理很细\n颈和腰都能靠住\n同样的户型更显大' },
  ], 1);
  const texture = await addMaterial(first.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景，能看到细腻的皮面纹理和毛孔', inUs: 0, outUs: 2_000_000 });
  const actionInRange = await addMaterial(first.batchId, { code: 'M39', file: 'M39_中景_人物使用_抖快.mp4',
    summary: '模特坐下后靠入靠包', inUs: 1_000_000, outUs: 2_800_000,
    action: { seen: true, startUs: 200_000, doneUs: 1_500_000, endUs: 2_500_000 } });
  await addMaterial(first.batchId, { code: 'M40', file: 'M40_中景_人物使用_抖快.mp4',
    summary: '整片里有模特坐下后靠入靠包', inUs: 0, outUs: 1_000_000,
    action: { seen: true, startUs: 200_000, doneUs: 1_500_000, endUs: 2_500_000 } });
  await addMaterial(first.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景，没有人物', inUs: 0, outUs: 2_000_000 });
  const matching = createModel(body => candidatesFor(body, [
    { match: '皮面纹理', candidates: [{ code: 'M24', score: 9, subject: '皮面', detail: '皮面纹理' },
      { code: 'M12', score: 1 }] },
    { match: '颈和腰', candidates: [{ code: 'M40', score: 10, action: '靠入靠包', moment: '坐下靠入靠包' },
      { code: 'M39', score: 7, action: '靠入靠包', moment: '坐下靠入靠包' }] },
    { match: '显大', candidates: [{ code: 'M12', score: 8 }] },
  ]));
  const matched = await generate(first, 'match-first', matching.model);
  assert.deepEqual(slotCodes(matched), ['M24', 'M39', 'M12'], '编号公式来自逐句候选，不是导入的公式 M24 M39 M12');
  assert.deepEqual(matched.outputs[0]!.slots.map(slot => slot.clipId), [0, 1, 2], '槽位仍是句序号');
  assert.equal(new Set(matched.outputs[0]!.slots.map(slot => slot.slotId)).size, 3, '槽位身份唯一');
  const firstMatch = readFormulaLineMatch(db, matched.outputs[0]!.planId);
  assert(firstMatch, '匹配结果必须能回读');
  assert.equal(firstMatch.document.status, 'complete');
  assert.equal(firstMatch.document.modelIdentity?.model, 'fixture-line-match');
  assert.equal(firstMatch.document.lines[0]!.code, 'M24');
  assert.equal(firstMatch.document.lines[0]!.source, 'auto');
  assert.equal(firstMatch.document.lines[1]!.code, 'M39', '动作打点不在有效片段里的 M40 不能承担倚靠句');
  assert.equal(firstMatch.document.lines[1]!.assetId, actionInRange.assetId);
  const rejected = firstMatch.document.lines[1]!.candidates.find(candidate => candidate.code === 'M40');
  assert.equal(rejected?.eligible, false, '不合格候选留在结果里');
  assert.match(String(rejected?.rejectedReason), /动作打点不在当前有效片段/);
  const textureLine = firstMatch.document.lines[0]!;
  assert.equal(textureLine.assetId, texture.assetId);
  assert.equal(textureLine.takeInUs, 0);
  assert.ok((textureLine.takeOutUs ?? 0) > 0, '匹配结果带建议原片时段');
  const actionLine = firstMatch.document.lines[1]!;
  assert.ok((actionLine.takeInUs ?? 0) >= 1_000_000 && (actionLine.takeOutUs ?? 0) <= 2_800_000,
    '动作句的取段落在有效片段里');
  assert.equal(firstMatch.document.lines[0]!.candidates.length, 2, '回读全部候选（含低分与不合格）');

  // 一之二、导入脚本表写明的逐句编号就是画面要跟的公式：保留原顺序，只在同编号的文件里选。
  const importedBatch = await createBatch('导入公式保留顺序', [
    { number: '31', platform: '抖音', formula: 'M12 M24', bodyText: '同样的户型更显大\n这个皮面纹理很细' },
  ], 1, { source: 'imported' });
  await addMaterial(importedBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  await addMaterial(importedBatch.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景', inUs: 0, outUs: 2_000_000 });
  const importedRequest = await generate(importedBatch, 'imported-formula-order', matching.model);
  assert.deepEqual(slotCodes(importedRequest), ['M12', 'M24'], '导入公式的顺序保留，不因模型更贴 M24 而换号');
  const importedMatch = readFormulaLineMatch(db, importedRequest.outputs[0]!.planId)!;
  assert.deepEqual(importedMatch.document.lines.map(line => line.code), ['M12', 'M24']);
  assert(importedMatch.document.lines.every(line => line.candidates.every(candidate => candidate.code === line.code)),
    '每一句只在它指定的编号里选文件');

  // 二、模型没有合格候选：该句留缺口，绝不拿本批其他镜头（M12 全景）填空。
  const gapBatch = await createBatch('候选为空不凑公式', [
    { number: '18', platform: '抖音', formula: 'M24 M12', bodyText: '这个皮面纹理很细\n这里有一个特别的开场动作' },
  ], 1);
  await addMaterial(gapBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  await addMaterial(gapBatch.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景', inUs: 0, outUs: 2_000_000 });
  const gapModel = createModel(body => candidatesFor(body, [
    { match: '皮面纹理', candidates: [{ code: 'M24', score: 9, detail: '皮面纹理' }] },
    { match: '开场动作', candidates: [] },
  ]));
  const gapRequest = await generate(gapBatch, 'gap-no-candidate', gapModel.model);
  assert.deepEqual(slotCodes(gapRequest), ['M24', ''], '没有合格候选的句子留空位，不填无关镜头');
  const gapMatch = readFormulaLineMatch(db, gapRequest.outputs[0]!.planId)!;
  assert.equal(gapMatch.document.lines[1]!.status, 'no_candidate');
  assert.equal(gapMatch.document.lines[1]!.code, null);
  assert.match(String(gapMatch.document.lines[1]!.missing), /缺少能表达这一句的画面/);
  const gapSelection = await selectFormulaOutputV2(db, 'p', gapRequest, gapRequest.outputs[0]!,
    new AbortController().signal, {
      verify: (assetId, fingerprint, sources, signal) => verifyFormulaCandidate(db, 'p', assetId, fingerprint, sources, signal),
    });
  assert.equal(gapSelection.status, 'needs_attention', '有缺口时不能谎称已选齐');
  assert.equal(gapSelection.slots[0]!.assetId, gapMatch.document.lines[0]!.assetId, '选片使用匹配结果里的 assetId');
  assert.deepEqual(gapSelection.lineGaps?.map(gap => [gap.lineIndex, gap.status]), [[1, 'no_candidate']]);
  assert.match(String(gapSelection.lineGaps?.[0]?.missing), /缺少能表达/);

  // 三、停用纹理素材：讲皮纹的句子变成缺口，并写清缺少的画面。
  const disabledBatch = await createBatch('皮纹素材停用', [
    { number: '15', platform: '抖音', formula: 'M24 M12', bodyText: '这个皮面纹理很细\n同样的户型更显大' },
  ], 1);
  const disabledTexture = await addMaterial(disabledBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  await addMaterial(disabledBatch.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景', inUs: 0, outUs: 2_000_000 });
  setFormulaMaterialDisabled(db, 'p', disabledBatch.batchId, disabledTexture.assetId, true);
  const disabledRequest = await generate(disabledBatch, 'texture-disabled', matching.model);
  const disabledMatch = readFormulaLineMatch(db, disabledRequest.outputs[0]!.planId)!;
  assert.equal(disabledMatch.document.lines[0]!.status, 'no_candidate', '停用的纹理素材不能承担皮纹句');
  assert.match(String(disabledMatch.document.lines[0]!.reason), /废片/);
  assert.match(String(disabledMatch.document.lines[0]!.missing), /皮面纹理/);
  assert.equal(disabledMatch.document.lines[0]!.assetId, null);
  assert.equal(disabledMatch.document.lines[1]!.status, 'matched', '其他句子照常配镜');

  // 四、人工按句指定的原片失效：该句缺口，不拿同号或别的候选顶上。
  const manualBatch = await createBatch('人工指定失效', [
    { number: '21', platform: '抖音', formula: 'M24 M12', bodyText: '这个皮面纹理很细\n同样的户型更显大' },
  ], 1);
  const manualTexture = await addMaterial(manualBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  await addMaterial(manualBatch.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景', inUs: 0, outUs: 2_000_000 });
  const manualRevision = readFormulaSettings(db, 'p', manualBatch.batchId).inputRevision;
  saveFormulaSelectionRules(db, 'p', manualBatch.batchId, {
    expectedInputRevision: manualRevision, expectedRulesRevision: 0, scriptsSessionId: manualBatch.scriptsSessionId,
    rules: { primary: [], overrides: [{ scriptKey: '1:2', slotIndex: 0, logicalCode: 'M24', sourceLogicalCode: 'M24',
      assetId: manualTexture.assetId }], rotation: [], replacements: [] },
  });
  setFormulaMaterialDisabled(db, 'p', manualBatch.batchId, manualTexture.assetId, true);
  const manualModel = createModel(body => candidatesFor(body, [
    { match: '皮面纹理', candidates: [{ code: 'M24', score: 9 }, { code: 'M12', score: 8 }] },
    { match: '显大', candidates: [{ code: 'M12', score: 8 }] },
  ]));
  const manualRequest = await generate(manualBatch, 'manual-unusable', manualModel.model);
  assert.deepEqual(slotCodes(manualRequest), ['', 'M12'], '人工指定的原片失效时该句留缺口，不换同号或别的镜头');
  const manualMatch = readFormulaLineMatch(db, manualRequest.outputs[0]!.planId)!;
  assert.equal(manualMatch.document.lines[0]!.source, 'manual');
  assert.match(String(manualMatch.document.lines[0]!.reason), /人工指定/);
  assert.match(String(manualMatch.document.lines[0]!.reason), /废片/);

  // 五、模型超时/无效返回：所有受影响句子标「匹配未完成」，可以按条重试，迟到的结果不能覆盖新结果。
  const failedBatch = await createBatch('匹配未完成可重试', [
    { number: '26', platform: '抖音', formula: 'M12 M24', bodyText: '这个皮面纹理很细\n同样的户型更显大' },
  ], 1);
  const failedTexture = await addMaterial(failedBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  await addMaterial(failedBatch.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景', inUs: 0, outUs: 2_000_000 });
  const brokenModel = createModel(() => new Error('fixture timeout'));
  const failedRequest = await generate(failedBatch, 'matching-timeout', brokenModel.model);
  assert.deepEqual(slotCodes(failedRequest), ['', ''], '匹配未完成时保留句位，不沿用导入公式');
  const failedMatch = readFormulaLineMatch(db, failedRequest.outputs[0]!.planId)!;
  assert.equal(failedMatch.document.status, 'incomplete');
  assert.deepEqual(failedMatch.document.lines.map(line => line.status), ['match_failed', 'match_failed']);
  assert.match(String(failedMatch.document.lines[0]!.reason), /匹配未完成/);
  assert.equal(brokenModel.calls(), 2, '格式/调用失败重试一次');
  const failedSelection = await selectFormulaOutputV2(db, 'p', failedRequest, failedRequest.outputs[0]!,
    new AbortController().signal, {
      verify: (assetId, fingerprint, sources, signal) => verifyFormulaCandidate(db, 'p', assetId, fingerprint, sources, signal),
    });
  assert.equal(failedSelection.status, 'needs_attention');
  assert.deepEqual(failedSelection.lineGaps?.map(gap => gap.status), ['match_failed', 'match_failed']);
  // 进度里要能区分「匹配未完成（可重试）」和普通失败，并带按条重试入口。
  const { createFormulaStageExecutor } = await import('../lib/live-mixcut/formula/stage-executor.ts');
  const { runPendingOnce } = await import('../lib/live-mixcut/runner.ts');
  const { getBatchWorkspace } = await import('../lib/live-mixcut/batch-workspace.ts');
  await runPendingOnce({ db, workerId: 'matching-timeout-select', concurrency: 1,
    executors: [createFormulaStageExecutor(async () => null)], log: () => {} });
  const failedProgress = getBatchWorkspace(db, 'p', failedBatch.batchId).formulaGeneration!;
  const failedItem = failedProgress.items.find(item => item.planId === failedRequest.outputs[0]!.planId)!;
  assert.equal(failedItem.status, 'needs_attention');
  assert.match(failedItem.detail, /匹配未完成（可重试）/);
  assert.equal(failedItem.retryMatching, true, '进度带按条重试入口');

  const healthyModel = createModel(body => candidatesFor(body, [
    { match: '皮面纹理', candidates: [{ code: 'M24', score: 9, detail: '皮面纹理' }] },
    { match: '显大', candidates: [{ code: 'M12', score: 8 }] },
  ]));
  const retried = await retryFormulaLineMatching(db, 'p', failedBatch.batchId, failedRequest.outputs[0]!.planId, {
    requestKey: 'retry-once', expectedRevision: 1, model: healthyModel.model,
  });
  assert.equal(retried.revision, 2);
  assert.equal(retried.status, 'complete');
  assert.equal(retried.queued, true);
  assert.deepEqual(retried.slots.map(slot => slot.logicalCode), ['M24', 'M12'], '重试后写回新的编号公式');
  assert.deepEqual(retried.slots.map(slot => slot.slotId), failedRequest.outputs[0]!.slots.map(slot => slot.slotId),
    '重试保留原有句位身份');
  const retriedMatch = readFormulaLineMatch(db, retried.planId)!;
  assert.equal(retriedMatch.document.lines[0]!.assetId, failedTexture.assetId);
  const again = await retryFormulaLineMatching(db, 'p', failedBatch.batchId, retried.planId, {
    requestKey: 'retry-once', expectedRevision: 2, model: healthyModel.model,
  });
  assert.equal(again.revision, 2, '同一重试请求重复提交回读当前结果，不再推进版本');
  assert.equal(again.queued, false);
  // 迟到的重试带着旧版本过来，不能覆盖刚才的新结果。
  await assert.rejects(() => retryFormulaLineMatching(db, 'p', failedBatch.batchId, retried.planId, {
    requestKey: 'retry-late', expectedRevision: 1, model: healthyModel.model,
  }), /更新的结果/);

  // 升级前创建的 V2 请求没有匹配行。首次重试应复用该成片和句位。
  db.prepare('DELETE FROM live_mixcut_formula_line_matches WHERE planId=?').run(retried.planId);
  const restored = await retryFormulaLineMatching(db, 'p', failedBatch.batchId, retried.planId, {
    requestKey: 'retry-historical', expectedRevision: 0, model: healthyModel.model,
  });
  assert.equal(restored.revision, 1);
  assert.deepEqual(restored.slots, retried.slots);
  assert.equal((await retryFormulaLineMatching(db, 'p', failedBatch.batchId, retried.planId, {
    requestKey: 'retry-historical', expectedRevision: 0, model: healthyModel.model,
  })).queued, false);

  // 六、同稿、同素材依据、同模型的判断复用：换一个请求标识也不重复调模型。
  const basisBatch = await createBatch('可复用依据甲', [
    { number: '28', platform: '抖音', formula: 'M24 M12', bodyText: '皮面纹理和毛孔都清楚\n客厅整体更显宽敞' },
  ], 1);
  await addMaterial(basisBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  await addMaterial(basisBatch.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景', inUs: 0, outUs: 2_000_000 });
  const basisModel = createModel(body => candidatesFor(body, [
    { match: '纹理和毛孔', candidates: [{ code: 'M24', score: 9, detail: '皮面纹理' }] },
    { match: '更显宽敞', candidates: [{ code: 'M12', score: 8 }] },
  ]));
  const basisRequest = await generate(basisBatch, 'basis-a', basisModel.model);
  assert.equal(basisModel.calls(), 1);
  assert.deepEqual(slotCodes(basisRequest), ['M24', 'M12']);
  const reuseBatch = await createBatch('可复用依据乙', [
    { number: '28', platform: '抖音', formula: 'M24 M12', bodyText: '皮面纹理和毛孔都清楚\n客厅整体更显宽敞' },
  ], 1);
  await addMaterial(reuseBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  await addMaterial(reuseBatch.batchId, { code: 'M12', file: 'M12_全景_空间-客厅_抖快.mp4',
    summary: '空沙发客厅全景', inUs: 0, outUs: 2_000_000 });
  let reuseCalls = 0;
  const reuseModel = createModel(() => {
    reuseCalls += 1;
    return new Error('相同依据不应再调模型');
  });
  const reusedRequest = await generate(reuseBatch, 'basis-b', reuseModel.model);
  assert.equal(reuseCalls, 0, '相同依据直接复用已保存的判断');
  const reusedMatch = readFormulaLineMatch(db, reusedRequest.outputs[0]!.planId)!;
  assert.equal(reusedMatch.document.reused, true);
  assert.equal(reusedMatch.document.inputFingerprint,
    readFormulaLineMatch(db, basisRequest.outputs[0]!.planId)!.document.inputFingerprint);
  assert.deepEqual(slotCodes(reusedRequest), ['M24', 'M12']);

  // 七、候选核验的纯计算：平台、停用、有效片段、动作时段、口播原声保护。
  const baseMaterial = {
    code: 'M24', assetId: 'asset-1', contentFingerprint: 'fp', sourceName: 'M24_近景_材质_抖快.mp4', bindingId: 'b1',
    disabled: false, excluded: false, available: true, description: '', sellingPoints: [], actionLabels: [],
    action: null as { seen: boolean; startUs: number; doneUs: number | null; endUs: number } | null,
    usableInUs: 0, usableOutUs: 2_000_000, durationUs: 4_000_000, platforms: ['抖音' as const],
    voiceOver: false, plannedLine: null as string | null,
    speech: null as { status: string; text: string | null; inUs: number | null; outUs: number | null } | null,
    wide: false, wideExperience: false, folders: [] as string[],
  };
  const need = { subject: null, detail: '皮面纹理', action: null };
  const plain = { voiceMode: 'mixed' as const, needsAction: false, actionClaim: false };
  const continuous = { ...baseMaterial, actionKind: 'continuous' as const,
    action: { seen: true, startUs: 300_000, endUs: 3_000_000, doneUs: null } };
  const line = { lineIndex: 0, text: '床头的木纹很清楚', paragraph: 'selling_point' };
  const evaluated = evaluateFormulaLines([line], [{ ...line, need,
    candidates: [{ ...need, code: 'M24', score: 9, moment: '镜头横移展示木纹' }] }],
    [continuous], { platform: '抖音', voiceMode: 'mixed', fixed: new Map() })[0]!;
  assert.equal(evaluated.needsAction, false, '持续运镜的画面描述不是文案要求的动作');
  assert.equal(evaluated.candidates[0]?.eligible, true);
  const required = { ...plain, needsAction: true, actionClaim: true };
  const posture = { ...need, action: '斜靠床头看杂志' };
  const observed = evaluateFormulaLineCandidate(continuous, posture, '抖音', required);
  assert.deepEqual([observed.takeInUs, observed.takeOutUs], [300_000, 2_000_000]);
  assert.equal(evaluateFormulaLineCandidate({ ...continuous, usableInUs: 1_600_000 }, posture, '抖音', required).eligible, false);
  assert.equal(evaluateFormulaLineCandidate(continuous, { ...need, action: '翻过床架背面看' }, '抖音', required).eligible, false);
  assert.deepEqual(evaluateFormulaLineCandidate(baseMaterial, need, '抖音', plain).eligible, true);
  assert.match(String(evaluateFormulaLineCandidate({ ...baseMaterial, platforms: ['小红书'] }, need, '抖音', plain).reason), /平台/);
  assert.match(String(evaluateFormulaLineCandidate({ ...baseMaterial, disabled: true }, need, '抖音', plain).reason), /废片/);
  assert.match(String(evaluateFormulaLineCandidate({ ...baseMaterial, excluded: true }, need, '抖音', plain).reason), /正式素材/);
  assert.match(String(evaluateFormulaLineCandidate({ ...baseMaterial, available: false }, need, '抖音', plain).reason), /来源不可用/);
  assert.match(String(evaluateFormulaLineCandidate({ ...baseMaterial, usableInUs: null, usableOutUs: null }, need, '抖音', plain).reason),
    /有效片段/);
  // 动作打点在有效片段外：不能承担倚靠句。
  const outside = evaluateFormulaLineCandidate({ ...baseMaterial,
    action: { seen: true, startUs: 200_000, doneUs: 1_500_000, endUs: 2_500_000 }, usableInUs: 0, usableOutUs: 1_000_000 },
  { subject: null, detail: null, action: '靠入靠包' }, '抖音', { voiceMode: 'mixed', needsAction: true, actionClaim: true });
  assert.equal(outside.eligible, false);
  assert.match(String(outside.reason), /动作打点不在当前有效片段/);
  const inside = evaluateFormulaLineCandidate({ ...baseMaterial,
    action: { seen: true, startUs: 200_000, doneUs: 1_500_000, endUs: 2_500_000 }, usableInUs: 1_000_000, usableOutUs: 2_800_000 },
  { subject: null, detail: null, action: '靠入靠包' }, '抖音', { voiceMode: 'mixed', needsAction: true, actionClaim: true });
  assert.equal(inside.eligible, true);
  assert.ok((inside.takeOutUs ?? 0) <= 2_000_000 && (inside.takeInUs ?? 0) >= 1_000_000, '取段覆盖动作做完那一下');
  // 口播：原声引用不完整、受保护台词越界都不能选。
  const voice = { ...baseMaterial, voiceOver: true };
  assert.match(String(evaluateFormulaLineCandidate({ ...voice,
    speech: { status: 'pending', text: null, inUs: null, outUs: null } }, need, '抖音', plain).reason), /原声引用/);
  assert.match(String(evaluateFormulaLineCandidate({ ...voice,
    speech: { status: 'transcribed', text: '坐得稳', inUs: 2_200_000, outUs: 2_800_000 } }, need, '抖音', plain).reason), /受保护台词/);
  const speech = { status: 'transcribed', text: '坐得稳', inUs: 100_000, outUs: 2_000_000 };
  assert.deepEqual(evaluateFormulaLineCandidate({ ...voice, speech }, need, '抖音', plain),
    { eligible: true, reason: null, takeInUs: speech.inUs, takeOutUs: speech.outUs });
  const clippedVoice = { ...voice, speech: { ...speech, outUs: 2_000_001 } };
  const truncated = evaluateFormulaLineCandidate(clippedVoice, need, '抖音', plain);
  assert.equal(truncated.eligible, false);
  assert.match(String(truncated.reason), /受保护台词/);
  assert.equal(evaluateFormulaLineCandidate(clippedVoice, need, '抖音', { ...plain, voiceMode: 'narration' }).eligible, true);

  // 八、同分次序：本批已用次数少的先，其次优先与上一镜景别/用途不同；合格线不被越过。
  const evaluateCandidate = (code: string, score: number, shotScale: 'wide' | 'other' | null, folders: string[] = []) => ({
    code, assetId: `asset-${code}`, contentFingerprint: 'fp', sourceName: `${code}_${shotScale === 'wide' ? '全景' : '近景'}.mp4`,
    score, shotScale, folders, takeInUs: 0, takeOutUs: 1_000_000, eligible: true, rejectedReason: null,
  });
  const pureLine = (lineIndex: number, text: string, candidates: ReturnType<typeof evaluateCandidate>[]) => ({
    line: { lineIndex, text, paragraph: 'selling_point' }, need: { subject: null, detail: null, action: null },
    needsAction: false, candidates,
  });
  const ordered = resolveFormulaLineMatches({
    lines: [
      pureLine(0, '第一句', [evaluateCandidate('A1', 8, 'wide'), evaluateCandidate('A2', 8, 'other')]),
      pureLine(1, '第二句', [evaluateCandidate('A1', 8, 'wide'), evaluateCandidate('A2', 8, 'other')]),
      pureLine(2, '第三句', [evaluateCandidate('A3', 8, 'wide'), evaluateCandidate('A2', 8, 'other'),
        evaluateCandidate('A4', 8, 'other')]),
      pureLine(3, '第四句', [evaluateCandidate('A5', 2, 'other')]),
    ],
    copyIndex: 1, scriptNumber: '12', platform: '抖音', usage: new Map(),
    manual: { fixed: new Map(), primary: new Map() },
  });
  // 第一句同分同使用次数：按编号自然序取 A1（全景）。
  assert.equal(ordered[0]!.code, 'A1');
  // 第二句同分：A2 本批还没用过，先用没用过的。
  assert.equal(ordered[1]!.code, 'A2');
  // 第三句：A3 全景与上一镜 A2 近景不同景别，次序靠前。
  assert.equal(ordered[2]!.code, 'A3');
  // 第四句只有 2 分的候选：低于合格线，留缺口。
  assert.equal(ordered[3]!.status, 'no_candidate');
  const varied = resolveFormulaLineMatches({
    lines: [
      pureLine(0, '展示板材', [evaluateCandidate('C1', 10, 'other'), evaluateCandidate('C2', 9, 'other')]),
      pureLine(1, '展示材质', [evaluateCandidate('C1', 10, 'other'), evaluateCandidate('C3', 9, 'other')]),
      pureLine(2, '展示床面', [evaluateCandidate('C4', 9, 'wide'), evaluateCandidate('C5', 8, 'wide')]),
      pureLine(3, '看清木纹', [evaluateCandidate('C4', 10, 'other'), evaluateCandidate('C5', 8, 'other')]),
      pureLine(4, '继续展示', [evaluateCandidate('C4', 10, 'other'), evaluateCandidate('C6', 2, 'wide')]),
    ],
    copyIndex: 1, scriptNumber: '3', platform: null, usage: new Map(),
    manual: { fixed: new Map(), primary: new Map() },
  });
  assert.deepEqual(varied.map(item => item.code), ['C1', 'C3', 'C5', 'C4', 'C4'],
    '本片选不同的合格镜头，把更匹配的镜头留给后句，不为避重选不合格候选');
  const lowPrimaryOverride = resolveFormulaLineMatches({
    lines: [pureLine(0, '顶部没有主片', [
      { ...evaluateCandidate('A1', 9, 'other'), assetId: 'asset-a1-top' },
      { ...evaluateCandidate('A2', 5, 'wide'), assetId: 'asset-a2-low' },
    ])],
    copyIndex: 1, scriptNumber: '1', platform: null, usage: new Map(),
    manual: { fixed: new Map(), primary: new Map([['A2', 'asset-a2-low']]) },
  });
  assert.deepEqual([lowPrimaryOverride[0]!.code, lowPrimaryOverride[0]!.assetId, lowPrimaryOverride[0]!.source],
    ['A1', 'asset-a1-top', 'auto'], '顶部编号没有主片时，低分候选的主片不能抢走首名排序结果');
  const topPrimaryApplied = resolveFormulaLineMatches({
    lines: [pureLine(0, '首名有主片', [
      { ...evaluateCandidate('B1', 9, 'other'), assetId: 'asset-b1-fixed' },
      { ...evaluateCandidate('B1', 9, 'other'), assetId: 'asset-b1-other' },
      evaluateCandidate('B2', 8, 'wide'),
    ])],
    copyIndex: 1, scriptNumber: '2', platform: null, usage: new Map(),
    manual: { fixed: new Map(), primary: new Map([['B1', 'asset-b1-fixed']]) },
  });
  assert.deepEqual([topPrimaryApplied[0]!.code, topPrimaryApplied[0]!.assetId, topPrimaryApplied[0]!.source],
    ['B1', 'asset-b1-fixed', 'manual'], '排序首名编号命中主片时仍在该编号内锁定主片');

  // 九、解析：不得编造编号；结构错误按重试处理。
  const strayCode = createModel(body => candidatesFor(body, [
    { match: '皮面纹理', candidates: [{ code: 'M999', score: 9 }] },
  ]));
  const strayBatch = await createBatch('不认识的编号', [
    { number: '31', platform: '抖音', formula: 'M24', bodyText: '这个皮面纹理很细' },
  ], 1);
  await addMaterial(strayBatch.batchId, { code: 'M24', file: 'M24_近景_材质-牛皮_抖快.mp4',
    summary: '皮面纹理近景', inUs: 0, outUs: 2_000_000 });
  const strayRequest = await generate(strayBatch, 'unknown-code', strayCode.model);
  assert.deepEqual(slotCodes(strayRequest), [''], '模型编造的编号被丢掉，不能进公式');
  assert.equal(readFormulaLineMatch(db, strayRequest.outputs[0]!.planId)!.document.lines[0]!.status, 'no_candidate');

  // 十、逐句行拆分：空行不占句位，段落按句尾标点判断。
  const lines = formulaScriptMatchLines('第一句\n\n第二句？\n点链接下单');
  assert.deepEqual(lines.map(line => [line.lineIndex, line.paragraph]),
    [[0, 'selling_point'], [1, 'hook'], [2, 'cta']]);

  const backgroundBatch = await createBatch('后台逐稿配镜', [
    { number: '51', platform: '抖音', formula: 'M24 M24', bodyText: '这块皮面纹理清楚\n这个角度也贴合' },
  ], 2);
  await addMaterial(backgroundBatch.batchId, { code: 'M24', file: 'M24_近景_皮面_抖快.mp4',
    summary: '皮面纹理', inUs: 0, outUs: 2_000_000 });
  const input = { requestKey: 'background', settingsId: backgroundBatch.settingsId,
    expectedInputRevision: readFormulaSettings(db, 'p', backgroundBatch.batchId).inputRevision,
    backgroundMatching: true, rulesVersion: 'formula-generation/2' as const };
  const [pending, duplicate] = await Promise.all([1, 2].map(() =>
    createFormulaGenerationRequest(db, 'p', backgroundBatch.batchId, input)));
  assert.equal(duplicate.id, pending.id);
  assert.equal(getBatchWorkspace(db, 'p', backgroundBatch.batchId).formulaGeneration?.counts.matching, 2);
  assert.equal(readFormulaLineMatch(db, pending.outputs[0]!.planId), null);
  const partial = createModel(body => candidatesFor(body, [
    { match: '皮面纹理', candidates: [{ code: 'M24', score: 9 }] },
  ]));
  await runPendingOnce({ db, workerId: 'background-match', concurrency: 2,
    executors: [createFormulaStageExecutor(async () => null, async () => partial.model)], log: () => {} });
  assert.equal(partial.calls(), 2, '同一稿两份只做一次判断，漏答时再尝试一次');
  const completed = readFormulaGenerationRequest(db, 'p', backgroundBatch.batchId, pending.id);
  for (const output of completed.outputs) {
    assert.deepEqual(output.slots.map(slot => slot.logicalCode), ['M24', '']);
    const match = readFormulaLineMatch(db, output.planId)!;
    assert.deepEqual(match.document.lines.map(line => line.status), ['matched', 'match_failed']);
  }

  // 十一、02 新规则（显式 opt-in）：独立需求、候选短 ID、同号多文件、同片多动作、低分唯一正确。
  const US = 1_000_000;
  const mkFact = (overrides: Record<string, unknown>) => ({
    id: 'a1', kind: 'transition', subject: '书', location: '床头', action: '放下',
    beforeStates: ['书在手里'], afterStates: ['书已放稳'], startUs: 100_000, doneUs: 1_000_000,
    observedFromUs: 0, endUs: 1_900_000, evidenceTimesUs: [100_000, 1_000_000], uncertainReasons: [],
    ...overrides,
  });
  const mkEvidence = (facts: unknown[]) => ({ version: VIDEO_ACTION_EVIDENCE_VERSION, method: 'fixture-vision/1',
    modelIdentity: { providerId: 'fixture', model: 'fixture-vision' },
    facts: facts as import('../lib/media-core/action-evidence.ts').VideoActionFact[] });
  const takeFact = mkFact({ id: 'take-1', action: '取书', beforeStates: ['书在床头'], afterStates: ['书在手里'],
    startUs: 100_000, doneUs: 900_000, observedFromUs: 0, endUs: 1_500_000, evidenceTimesUs: [100_000, 900_000] });
  const putFact = mkFact({ id: 'put-1', action: '放下', beforeStates: ['书在手里'], afterStates: ['书已放稳'],
    startUs: 2_100_000, doneUs: 3_000_000, observedFromUs: 2_000_000, endUs: 3_900_000,
    evidenceTimesUs: [2_100_000, 3_000_000] });

  // 工作台用后台选片任务发起首次配镜。漏答的句子必须能回读并按条重试。
  const deferred = await createBatch('后台新规则配镜', [
    { number: '56', platform: '抖音', formula: 'M84 M84', bodyText: '放下书\n床头还能放绘本吗？' },
  ], 2);
  await addMaterial(deferred.batchId, { code: 'M84', file: 'M84_近景_放书_抖快.mp4',
    summary: '床头放下书', inUs: 0, outUs: 4_000_000, evidence: mkEvidence([putFact]) });
  const deferredRequest = await createFormulaGenerationRequest(db, 'p', deferred.batchId, {
    ...input, settingsId: deferred.settingsId, expectedInputRevision: readFormulaSettings(db, 'p', deferred.batchId).inputRevision,
    editorialRulesVersion: EDITORIAL_RULES_VERSION,
  });
  const putLine = (body: Record<string, unknown>) => {
    const [candidate] = body.candidates as Array<{ candidateId: string; factId: string }>;
    return { lineIndex: 0, need: { kind: 'transition', explicit: true, subject: '书', action: '放下', location: '床头' },
      candidates: [{ candidateId: candidate.candidateId, matchedFactIds: [candidate.factId], score: 7 }] };
  };
  const incomplete = createModel(body => ({ lines: [putLine(body)] }));
  await runPendingOnce({ db, workerId: 'background-v2', concurrency: 2,
    executors: [createFormulaStageExecutor(async () => null, async () => incomplete.model)], log: () => {} });
  for (const output of deferredRequest.outputs) {
    const match = readFormulaLineMatch(db, output.planId)!.document;
    assert.equal(match.structureVersion, 'formula-line-matching/2');
    assert.deepEqual(match.lines.map(line => line.status), ['matched', 'match_failed']);
  }
  const recovery = createModel(body => ({ lines: [putLine(body), {
    lineIndex: 1, need: { kind: 'discourse', explicit: false }, candidates: [],
  }] }));
  const retry = await retryFormulaLineMatching(db, 'p', deferred.batchId, deferredRequest.outputs[0]!.planId,
    { requestKey: 'retry-deferred', expectedRevision: 1, model: recovery.model });
  assert.equal(retry.status, 'complete');
  assert.equal(readFormulaLineMatch(db, deferredRequest.outputs[1]!.planId)!.document.status, 'incomplete');

  const multiBatch = await createBatch('02 同号多文件候选身份', [
    { number: '61', platform: '抖音', formula: 'M85 M85 M85', bodyText: '床头放下书\n把书拿走\n床头还能放绘本吗？有娃的赶紧冲' },
  ], 1);
  const putMaterial = await addMaterial(multiBatch.batchId, { code: 'M85', variant: 0,
    file: 'M85_近景_使用_A.mp4', summary: '模特把书放稳在床头', inUs: 0, outUs: 4_000_000,
    evidence: mkEvidence([putFact]) });
  const takeMaterial = await addMaterial(multiBatch.batchId, { code: 'M85', variant: 1,
    file: 'M85_近景_使用_B.mp4', summary: '模特从床头把书拿走', inUs: 0, outUs: 4_000_000,
    evidence: mkEvidence([takeFact]) });
  assert.notEqual(putMaterial.assetId, takeMaterial.assetId, '同号两份文件必须是不同内容身份');
  // 事实读回与素材视图透传：人工标签不是事实来源，版本化证据不能被旧单 action 顶替。
  assert.equal(readFormulaActionEvidence(db, 'p', putMaterial.binding.contentFingerprint)?.facts[0]?.id, 'put-1');
  const v2PromptSeen: Array<Record<string, unknown>> = [];
  let v2Calls = 0;
  const v2Model = createModel(body => {
    v2Calls += 1;
    const script = body.script as { lines: Array<{ lineIndex: number; text: string }> };
    const candidates = body.candidates as Array<Record<string, any>>;
    if (v2PromptSeen.length === 0) v2PromptSeen.push(...candidates);
    const needPut = { kind: 'transition', explicit: true, subject: '书', detail: null, action: '放下',
      location: '床头', beforeStates: ['书在手里'], afterStates: ['书已放稳'], quote: null };
    const needTake = { kind: 'transition', explicit: true, subject: '书', detail: null, action: '取书',
      location: '床头', beforeStates: ['书在床头'], afterStates: ['书在手里'], quote: null };
    const needGuide = { kind: 'discourse', explicit: false, subject: null, detail: null, action: null,
      location: null, beforeStates: [], afterStates: [], quote: '床头还能放绘本吗？有娃的赶紧冲' };
    const ref = (factAction: string, score: number) => {
      const entry = candidates.find(item => item.action === factAction)!;
      return { candidateId: entry.candidateId, score, matchedFactIds: [entry.factId] };
    };
    return { lines: script.lines.map(line => line.text.includes('放下书')
      ? { lineIndex: line.lineIndex, need: needPut, candidates: [ref('取书', 10), ref('放下', 2)] }
      : line.text.includes('拿走')
        ? { lineIndex: line.lineIndex, need: needTake, candidates: [ref('放下', 9), ref('取书', 5)] }
        : { lineIndex: line.lineIndex, need: needGuide, candidates: [ref('放下', 4)] }) };
  });
  assert.equal(v2PromptSeen.length, 0);
  const multiRequest = await generate(multiBatch, 'v2-multi-file', v2Model.model,
    { editorialRulesVersion: EDITORIAL_RULES_VERSION });
  assert.equal(v2Calls, 1);
  assert.equal(multiRequest.input.materialSnapshot!.structureVersion, 'formula-generation-material-snapshot/3',
    '新规则显式冻结素材快照 /3，旧 /2 不原地升格');
  const multiDoc = readFormulaLineMatch(db, multiRequest.outputs[0]!.planId)!.document;
  assert.equal(multiDoc.structureVersion, 'formula-line-matching/2');
  assert.equal(multiDoc.promptVersion, 'formula-line-matching/2');
  assert.equal(multiDoc.editorialRulesVersion, EDITORIAL_RULES_VERSION);
  assert.equal(v2PromptSeen.length, 2, '同号两份文件各自发一个候选，不再只用 anchor 描述');
  assert.equal(new Set(v2PromptSeen.map(item => item.candidateId)).size, 2);
  assert.deepEqual(multiDoc.lines.map(line => line.code), ['M85', 'M85', 'M85']);
  assert.equal(multiDoc.lines[0]!.assetId, putMaterial.assetId, '方向相反的高分取书被淘汰');
  assert.equal(multiDoc.lines[0]!.score, 2, '低分唯一合格候选仍被选中（新规则不以 3 分否决）');
  const takeRejected = multiDoc.lines[0]!.candidates.find(candidate => candidate.assetId === takeMaterial.assetId)!;
  assert.equal(takeRejected.eligible, false);
  assert.equal(takeRejected.decision, 'rejected');
  assert.equal(takeRejected.reasonCode, 'direction_conflict');
  assert.match(String(takeRejected.rejectedReason), /方向相反/);
  assert.equal(multiDoc.lines[1]!.assetId, takeMaterial.assetId, '拿书句选真实取书文件，不等同于同号另一份');
  assert.equal(multiDoc.lines[1]!.score, 5);
  assert.deepEqual(multiDoc.lines[0]!.candidateId !== multiDoc.lines[1]!.candidateId, true);
  assert.equal(multiDoc.lines[2]!.need.kind, 'discourse');
  assert.equal(multiDoc.lines[2]!.status, 'matched', '疑问/引导语不强求动作，仍可选用普通画面');
  assert.deepEqual(multiDoc.lines[2]!.policy!.requiredEvidenceUs, []);
  assert.ok((multiDoc.metrics?.issuedCandidates ?? 0) >= 2);
  assert.equal(typeof multiDoc.metrics?.eligible, 'number');
  assert.equal(typeof multiDoc.metrics?.uncertain, 'number');
  console.log('02 候选计数', JSON.stringify({ ...multiDoc.metrics, lines: multiDoc.lines.length }));
  const viewForEvidence = readFormulaMaterialView(db, 'p', multiBatch.batchId);
  const viewPut = viewForEvidence.items.find(item => item.assetId === putMaterial.assetId)!;
  assert.equal(viewPut.analysis?.actionEvidence?.facts[0]?.id, 'put-1', '素材视图保留版本化动作证据');

  // 十二、同片多动作：同一原片两个候选身份分别承担先放后取，不按 assetId 合并吞掉。
  const chainBatch = await createBatch('02 同片多动作', [
    { number: '62', platform: '抖音', formula: 'M84 M84', bodyText: '先把书放下\n再把书拿起来' },
  ], 1);
  const chainMaterial = await addMaterial(chainBatch.batchId, { code: 'M84', variant: 2,
    file: 'M84_近景_使用.mp4', summary: '先取书再放稳回床头', inUs: 0, outUs: 4_000_000,
    evidence: mkEvidence([takeFact, putFact]) });
  const chainModel = createModel(body => {
    const script = body.script as { lines: Array<{ lineIndex: number; text: string }> };
    const candidates = body.candidates as Array<Record<string, any>>;
    return { lines: script.lines.map(line => line.text.includes('放下')
      ? { lineIndex: line.lineIndex, need: { kind: 'transition', explicit: true, subject: '书', action: '放下',
          location: '床头', beforeStates: ['书在手里'], afterStates: ['书已放稳'] },
        candidates: candidates.filter(item => item.action === '放下').map(item => ({ candidateId: item.candidateId, score: 1, matchedFactIds: [item.factId] })) }
      : { lineIndex: line.lineIndex, need: { kind: 'transition', explicit: true, subject: '书', action: '取书',
          location: '床头', beforeStates: ['书在床头'], afterStates: ['书在手里'] },
        candidates: candidates.filter(item => item.action === '取书').map(item => ({ candidateId: item.candidateId, score: 1, matchedFactIds: [item.factId] })) }) };
  });
  const chainRequest = await generate(chainBatch, 'v2-same-asset-actions', chainModel.model,
    { editorialRulesVersion: EDITORIAL_RULES_VERSION });
  const chainDoc = readFormulaLineMatch(db, chainRequest.outputs[0]!.planId)!.document;
  assert.equal(chainDoc.lines[0]!.assetId, chainMaterial.assetId);
  assert.equal(chainDoc.lines[1]!.assetId, chainMaterial.assetId, '同一原片另一动作不被资产级去重吞掉');
  assert.notEqual(chainDoc.lines[0]!.candidateId, chainDoc.lines[1]!.candidateId);
  assert.deepEqual(chainDoc.lines[0]!.policy!.requiredEvidenceUs, [{ inUs: 2_100_000, outUs: 3_500_000 }]);
  assert.deepEqual(chainDoc.lines[1]!.policy!.requiredEvidenceUs, [{ inUs: 100_000, outUs: 1_400_000 }]);
  assert.equal(chainDoc.metrics?.issuedCandidates, 2, '同片两个动作是两个候选');
  const chainSelection = await selectFormulaOutputV2(db, 'p', chainRequest, chainRequest.outputs[0]!,
    new AbortController().signal, { verify: (assetId, fingerprint, sources, signal) => verifyFormulaCandidate(db, 'p', assetId, fingerprint, sources, signal) });
  assert.equal(chainSelection.status, 'selected');

  // 十三、人工固定仍锁文件：模型没排到也选对该文件里符合本句的动作窗；不兼容则留人工缺口。
  const manualV2Batch = await createBatch('02 人工锁定动作窗', [
    { number: '63', platform: '抖音', formula: 'M90 M90', bodyText: '床头放下书\n把书拿走' },
  ], 1);
  const manualV2Material = await addMaterial(manualV2Batch.batchId, { code: 'M90', variant: 3,
    file: 'M90_近景_使用.mp4', summary: '先取后放同一原片', inUs: 0, outUs: 4_000_000,
    evidence: mkEvidence([takeFact, putFact]) });
  const manualV2Rev = readFormulaSettings(db, 'p', manualV2Batch.batchId).inputRevision;
  saveFormulaSelectionRules(db, 'p', manualV2Batch.batchId, {
    expectedInputRevision: manualV2Rev, expectedRulesRevision: 0, scriptsSessionId: manualV2Batch.scriptsSessionId,
    rules: { primary: [], overrides: [{ scriptKey: '1:2', slotIndex: 0, logicalCode: 'M90', sourceLogicalCode: 'M90',
      assetId: manualV2Material.assetId }], rotation: [], replacements: [] },
  });
  const manualV2Model = createModel(body => {
    const script = body.script as { lines: Array<{ lineIndex: number; text: string }> };
    const candidates = body.candidates as Array<Record<string, any>>;
    return { lines: script.lines.map(line => line.text.includes('放下')
      ? { lineIndex: line.lineIndex, need: { kind: 'transition', explicit: true, subject: '书', action: '放下',
          location: '床头', beforeStates: ['书在手里'], afterStates: ['书已放稳'] }, candidates: [] }
      : { lineIndex: line.lineIndex, need: { kind: 'transition', explicit: true, subject: '书', action: '取书',
          location: '床头', beforeStates: ['书在床头'], afterStates: ['书在手里'] },
        candidates: candidates.filter(item => item.action === '取书').map(item => ({ candidateId: item.candidateId, score: 8, matchedFactIds: [item.factId] })) }) };
  });
  const manualV2Request = await generate(manualV2Batch, 'v2-manual-lock', manualV2Model.model,
    { editorialRulesVersion: EDITORIAL_RULES_VERSION });
  const manualV2Doc = readFormulaLineMatch(db, manualV2Request.outputs[0]!.planId)!.document;
  assert.equal(manualV2Doc.lines[0]!.source, 'manual');
  assert.equal(manualV2Doc.lines[0]!.assetId, manualV2Material.assetId);
  assert.equal(manualV2Doc.lines[0]!.status, 'matched');
  assert.deepEqual(manualV2Doc.lines[0]!.policy!.factIds, ['put-1'], '人工锁定文件后自动选该文件里放书的正确时段');
  assert.deepEqual(manualV2Doc.lines[1]!.policy!.factIds, ['take-1']);

  const incompatibleBatch = await createBatch('02 人工固定不兼容缺口', [
    { number: '64', platform: '抖音', formula: 'M91', bodyText: '床头放下书' },
  ], 1);
  const incompatibleMaterial = await addMaterial(incompatibleBatch.batchId, { code: 'M91', variant: 4,
    file: 'M91_近景_使用.mp4', summary: '只有把书拿走', inUs: 0, outUs: 4_000_000,
    evidence: mkEvidence([takeFact]) });
  await addMaterial(incompatibleBatch.batchId, { code: 'M91', variant: 5, file: 'M91_另一个可用原片.mp4',
    summary: '另一份能放书的原片', inUs: 0, outUs: 4_000_000, evidence: mkEvidence([putFact]) });
  const incompatibleRev = readFormulaSettings(db, 'p', incompatibleBatch.batchId).inputRevision;
  saveFormulaSelectionRules(db, 'p', incompatibleBatch.batchId, {
    expectedInputRevision: incompatibleRev, expectedRulesRevision: 0, scriptsSessionId: incompatibleBatch.scriptsSessionId,
    rules: { primary: [], overrides: [{ scriptKey: '1:2', slotIndex: 0, logicalCode: 'M91', sourceLogicalCode: 'M91',
      assetId: incompatibleMaterial.assetId }], rotation: [], replacements: [] },
  });
  const incompatibleModel = createModel(body => {
    const script = body.script as { lines: Array<{ lineIndex: number }> };
    return { lines: script.lines.map(line => ({ lineIndex: line.lineIndex,
      need: { kind: 'transition', explicit: true, subject: '书', action: '放下', location: '床头',
        beforeStates: ['书在手里'], afterStates: ['书已放稳'] }, candidates: [] })) };
  });
  const incompatibleRequest = await generate(incompatibleBatch, 'v2-manual-incompatible', incompatibleModel.model,
    { editorialRulesVersion: EDITORIAL_RULES_VERSION });
  assert.deepEqual(slotCodes(incompatibleRequest), [''], '人工固定不兼容时留缺口，不换同号其他文件');
  const incompatibleDoc = readFormulaLineMatch(db, incompatibleRequest.outputs[0]!.planId)!.document;
  assert.equal(incompatibleDoc.lines[0]!.source, 'manual');
  assert.equal(incompatibleDoc.lines[0]!.status, 'no_candidate');
  assert.match(String(incompatibleDoc.lines[0]!.reason), /人工指定/);
  assert.match(String(incompatibleDoc.lines[0]!.reason), /方向相反/);

  // 十四、不确定单列：保留原因与三态，不折叠成普通无候选。
  const uncertainBatch = await createBatch('02 不确定单列', [
    { number: '65', platform: '抖音', formula: 'M92', bodyText: '床头放下书' },
  ], 1);
  await addMaterial(uncertainBatch.batchId, { code: 'M92', variant: 6, file: 'M92_近景_使用.mp4',
    summary: '放书动作完成点被遮挡', inUs: 0, outUs: 4_000_000,
    evidence: mkEvidence([mkFact({ id: 'put-unsure', uncertainReasons: ['完成点被遮挡'], evidenceTimesUs: [100_000, 1_000_000] })]) });
  const uncertainModel = createModel(body => {
    const script = body.script as { lines: Array<{ lineIndex: number }> };
    const candidates = body.candidates as Array<Record<string, any>>;
    return { lines: script.lines.map(line => ({ lineIndex: line.lineIndex,
      need: { kind: 'transition', explicit: true, subject: '书', action: '放下', location: '床头',
        beforeStates: ['书在手里'], afterStates: ['书已放稳'] },
      candidates: candidates.map(item => ({ candidateId: item.candidateId, score: 9, matchedFactIds: [] })) })) };
  });
  const uncertainRequest = await generate(uncertainBatch, 'v2-uncertain', uncertainModel.model,
    { editorialRulesVersion: EDITORIAL_RULES_VERSION });
  assert.deepEqual(slotCodes(uncertainRequest), ['']);
  const uncertainDoc = readFormulaLineMatch(db, uncertainRequest.outputs[0]!.planId)!.document;
  const uncertainCandidate = uncertainDoc.lines[0]!.candidates[0]!;
  assert.equal(uncertainCandidate.decision, 'uncertain');
  assert.equal(uncertainCandidate.eligible, false);
  assert.match(String(uncertainCandidate.rejectedReason), /遮挡/);
  assert.match(String(uncertainDoc.lines[0]!.reason), /不确定/);
  assert.equal(uncertainDoc.metrics?.uncertain, 1);

  // 十五、缓存身份隔离：旧 /1 缓存不被新规则命中；证据变更后新指纹不复用；旧文档继续可读。
  const versionBatch = await createBatch('02 版本与缓存隔离', [
    { number: '70', platform: '抖音', formula: 'M24', bodyText: '这个皮面纹理很细' },
  ], 1);
  const versionMaterial = await addMaterial(versionBatch.batchId, { code: 'M24', variant: 7,
    file: 'M24_近景_材质_牛皮.mp4', summary: '皮面纹理近景', inUs: 0, outUs: 4_000_000 });
  let oldCalls = 0;
  const oldRuleModel = createModel(body => {
    oldCalls += 1;
    return candidatesFor(body, [{ match: '皮面纹理', candidates: [{ code: 'M24', score: 9, detail: '皮面纹理' }] }]);
  });
  const oldRequest = await generate(versionBatch, 'v1-before-v2', oldRuleModel.model);
  const oldDoc = readFormulaLineMatch(db, oldRequest.outputs[0]!.planId)!.document;
  assert.equal(oldDoc.structureVersion, 'formula-line-matching/1', '旧规则仍写 /1 协议');
  assert.equal(oldRequest.input.materialSnapshot!.structureVersion, 'formula-generation-material-snapshot/2',
    '旧规则请求仍冻结 /2 快照');
  assert.equal(oldCalls, 1);
  let newCalls = 0;
  const newRuleModel = createModel(body => {
    newCalls += 1;
    const script = body.script as { lines: Array<{ lineIndex: number }> };
    const candidates = body.candidates as Array<Record<string, any>>;
    return { lines: script.lines.map(line => ({ lineIndex: line.lineIndex,
      need: { kind: 'display', explicit: false, subject: '皮面', detail: '纹理', action: null, location: null,
        beforeStates: [], afterStates: [] },
      candidates: candidates.slice(0, 1).map(item => ({ candidateId: item.candidateId, score: 9, matchedFactIds: [] })) })) };
  });
  const attachRange = (batchId: string, binding: { assetId: string; contentFingerprint: string }) => {
    const collection = getFormulaCollection(db, 'p', batchId)!;
    db.prepare(`INSERT INTO live_mixcut_formula_asset_ranges
      (id,collectionId,assetId,contentFingerprint,revision,contentJson,createdAt) VALUES (?,?,?,?,1,?,?)`)
      .run(randomUUID(), collection.id, binding.assetId, binding.contentFingerprint, JSON.stringify({
        origin: 'manual', audioStatus: 'pending', mediaDurationUs: 4_000_000,
        ranges: [{ id: randomUUID(), label: '测试有效片段', inUs: 0, outUs: 4_000_000, protected: null }],
      }), new Date().toISOString());
  };
  const v2Batch = await createBatch('02 新规则同内容新指纹', [
    { number: '70', platform: '抖音', formula: 'M24', bodyText: '这个皮面纹理很细' },
  ], 1);
  registerFormulaAssetBinding(db, 'p', v2Batch.batchId, { assetId: versionMaterial.assetId,
    sourcePath: 'M24_近景_材质_牛皮.mp4' });
  attachRange(v2Batch.batchId, versionMaterial.binding);
  const newRequest = await generate(v2Batch, 'v2-after-v1', newRuleModel.model,
    { editorialRulesVersion: EDITORIAL_RULES_VERSION });
  const newDoc = readFormulaLineMatch(db, newRequest.outputs[0]!.planId)!.document;
  assert.equal(newDoc.structureVersion, 'formula-line-matching/2');
  assert.equal(newCalls, 1, '旧 /1 判断不能顶替新规则模型判断');
  assert.notEqual(newDoc.inputFingerprint, oldDoc.inputFingerprint);
  assert.equal(readFormulaLineMatch(db, oldRequest.outputs[0]!.planId)!.document.structureVersion, 'formula-line-matching/1');
  // 改变动作/状态事实 -> 候选清单/指纹改变；新批次重新冻结后不能沿用旧规则身份。
  saveFormulaActionEvidence(db, 'p', { contentFingerprint: versionMaterial.binding.contentFingerprint,
    evidence: mkEvidence([mkFact({ id: 'state-1', kind: 'state', action: null, beforeStates: [], afterStates: ['皮面纹理可见'],
      startUs: null, doneUs: null, observedFromUs: 500_000, endUs: 3_500_000, evidenceTimesUs: [500_000, 3_000_000],
      uncertainReasons: [] })]) as never });
  const changedBatch = await createBatch('02 证据变更后新指纹', [
    { number: '70', platform: '抖音', formula: 'M24', bodyText: '这个皮面纹理很细' },
  ], 1);
  registerFormulaAssetBinding(db, 'p', changedBatch.batchId, { assetId: versionMaterial.assetId,
    sourcePath: 'M24_近景_材质_牛皮.mp4' });
  attachRange(changedBatch.batchId, versionMaterial.binding);
  assert.equal(readFormulaMaterialView(db, 'p', changedBatch.batchId).items
    .find(item => item.assetId === versionMaterial.assetId)?.analysis?.actionEvidence?.facts[0]?.id, 'state-1',
  '版本化证据按内容指纹透传到新绑定的素材视图');
  let changedCalls = 0;
  const changedModel = createModel(body => {
    changedCalls += 1;
    const script = body.script as { lines: Array<{ lineIndex: number }> };
    const candidates = body.candidates as Array<Record<string, any>>;
    return { lines: script.lines.map(line => ({ lineIndex: line.lineIndex,
      need: { kind: 'display', explicit: false, subject: '皮面', detail: '纹理', action: null, location: null,
        beforeStates: [], afterStates: [] },
      candidates: candidates.slice(0, 1).map(item => ({ candidateId: item.candidateId, score: 8, matchedFactIds: [] })) })) };
  });
  const changedRequest = await generate(changedBatch, 'v2-evidence-changed', changedModel.model,
    { editorialRulesVersion: EDITORIAL_RULES_VERSION });
  const changedDoc = readFormulaLineMatch(db, changedRequest.outputs[0]!.planId)!.document;
  assert.equal(changedCalls, 1, '证据/候选清单改变后必须重新判断');
  assert.equal(changedDoc.reused, false);
  assert.notEqual(changedDoc.inputFingerprint, newDoc.inputFingerprint);
  assert.notEqual(changedDoc.candidateManifestFingerprint, newDoc.candidateManifestFingerprint);
  const changedCandidates = changedDoc.lines[0]!.candidates;
  assert.ok(changedCandidates[0]?.factIds?.includes('state-1'), '新快照带上更新后的版本化事实');
  assert.equal(readFormulaLineMatch(db, oldRequest.outputs[0]!.planId)!.document.structureVersion, 'formula-line-matching/1',
    '新规则写入不覆盖旧 /1 文档');
  assert.throws(() => validateFormulaLineMatchDocument({ structureVersion: 'formula-line-matching/99' }), /不支持/);

  console.log('逐句配镜：先候选后公式、缺口、停用、人工失效、匹配未完成重试与复用通过');
  console.log('02 新规则：同号多文件/同片多动作/人工锁定/不确定单列/旧版回读与缓存隔离通过');
} finally {
  db.close();
  (await import('../lib/db.ts')).closeDb();
  fs.rmSync(root, { recursive: true, force: true });
}
