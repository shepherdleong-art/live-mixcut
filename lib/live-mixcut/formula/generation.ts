import { randomBytes, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import type { TextJsonModel } from '../../media-core/adapters/text-json.ts';
import { createBatchProductionVersion, updateBatchProductionStatus } from '../versions.ts';
import { createBatchExternalScript, snapshotScriptIntoBatch } from '../scripts.ts';
import { createOutputPlan } from '../plans.ts';
import { listAssetSources, isFormalSourceKind } from '../media-catalog.ts';
import { assertFormulaBatch, getFormulaCollection } from './collection-store.ts';
import { formulaScriptSessionMatchesAny, readFormulaInputs, type FormulaImportedRow } from './import-store.ts';
import { recoverAutomaticDetails } from './automatic-detail-shots.ts';
import { readFormulaSettings } from './settings-store.ts';
import { effectiveFormulaPlatform, formulaScriptPlatformReady } from './settings.ts';
import { getFormulaMaterialIndex } from './material-bindings.ts';
import { readFormulaMaterialNotes } from './material-notes.ts';
import { formulaMaterialAnalysisGap } from './material-analysis.ts';
import { formulaVoiceoverSpeechGap } from './speech-cache.ts';
import { readSavedFormulaScriptLineMap } from './script-rewrite.ts';
import { formulaScriptRequiresLineMatching } from './script-contract.ts';
import { readFormulaScriptScope } from './analysis-scope.ts';
import { resolveFormulaProductionResources } from './production-options.ts';
import { checkFormulaMusicSelection, selectFormulaMusicPool } from './settings-music.ts';
import type { FormulaWorkbookPreview } from './workbook.ts';
import { queueFormulaSelection } from './selection-store.ts';
import { readFormulaSelectionRules } from './selection-rules.ts';
import { captureFormulaSpeechService } from './speech-provider.ts';
import { captureFormulaGenerationMaterialSnapshot, formulaGenerationBoundaryGapFor,
  FORMULA_GENERATION_MATERIAL_SNAPSHOT_V3 } from './generation-materials.ts';
import { isEditorialRulesVersion, type EditorialRulesVersion } from '../editorial/action-state-policy.ts';
import { isCutFitVersion, type CutFitVersion } from '../scheduling/types.ts';
import { isUnifiedNarrationVersion, type UnifiedNarrationVersion } from './unified-narration-align.ts';
import { assertFormulaNarrationAudio, captureFormulaTtsService } from './narration.ts';
import { readFormulaExternalNarrations } from './external-narration.ts';
import { captureFormulaPresentationProject } from './output-presentation.ts';
import { reactivateBatchForStart } from '../scheduler.ts';
import { readFormulaManualSpeech } from './manual-speech.ts';
import { readFormulaReplacementHints } from './replacement-hints-store.ts';
import { LEGACY_FORMULA_RULES_VERSION, FORMULA_RULES_VERSION, isFormulaRulesV2,
  type FormulaGenerationRulesVersion } from './rules-version.ts';
import { formulaScriptMatchLines, planFormulaFixedLineMatching, planFormulaGenerationLineMatching,
  resolveFormulaLineMatchingModel, type FormulaLineMatchDocument } from './line-matching.ts';
import { ensureFormulaLineMatchTable, insertFormulaLineMatch } from './line-match-store.ts';

export interface FormulaGenerationInput {
  requestKey: string;
  expectedInputRevision: number;
  settingsId: string;
  /** 不传时按旧规矩建立请求；工作台的生成入口显式传新规矩。 */
  rulesVersion?: FormulaGenerationRulesVersion;
  /**
   * 逐句配镜用的文本模型。生产不传时按这次冻结的脚本模型解析；
   * 测试注入假模型，避免任何真实收费调用，也便于复现超时与无效返回。
   */
  matchModel?: TextJsonModel | null;
  /** HTTP 入口把逐稿配镜交给持久选片任务。 */
  backgroundMatching?: boolean;
  /** 02：显式启用新证据规则（动作/状态事实 + 候选引用协议 + 最终区间复验）。旧请求不传保持旧行为。 */
  editorialRulesVersion?: EditorialRulesVersion;
  /** 04：显式启用按关键词/动作完成点规划切点（试验）。旧请求不传保持旧切点规则。 */
  cutFitVersion?: CutFitVersion;
  /** 06：显式启用内部统一配音整稿合成 single-take/1（试验）；不传保持旧逐行。 */
  unifiedNarrationVersion?: UnifiedNarrationVersion;
  signal?: AbortSignal;
}
export interface FormulaGenerationOutput {
  planId: string; scriptKey: string; scriptNumber: string; copyIndex: number;
  slots: Array<{ slotId: string; clipId: number; logicalCode: string }>;
}
interface RequestRow {
  id: string; batchVersionId: string; settingsId: string; inputRevision: number;
  requestKey: string; seed: string; inputJson: string; createdAt: string; rulesVersion: string;
}

function captureInput(db: Database.Database, projectId: string, batchId: string, input: FormulaGenerationInput,
  rulesVersion: FormulaGenerationRulesVersion, frozenAt: string) {
  assertFormulaBatch(db, projectId, batchId, true);
  const collection = getFormulaCollection(db, projectId, batchId);
  const view = readFormulaSettings(db, projectId, batchId);
  if (!collection || !view.saved || view.saved.id !== input.settingsId || view.inputRevision !== input.expectedInputRevision
    || view.stale) throw new BatchDomainError('conflict', '脚本、素材或设置已变化，请刷新核对后再生成');
  const selected = new Set(view.saved.settings.selections.map(item => item.key));
  const selectedPlatform = view.saved.settings.platform ?? null;
  const selectedScripts = view.scripts.filter(script => selected.has(script.key));
  for (const script of selectedScripts) {
    if (!formulaScriptPlatformReady(script, selectedPlatform)) {
      throw new BatchDomainError('invalid_input',
        `脚本 ${script.scriptNumber} 缺少平台，请在生成设置中统一选择平台后再生成`);
    }
  }
  let scripts = selectedScripts.map(script => {
    if (!formulaScriptRequiresLineMatching(script) && !script.codes.length) {
      throw new BatchDomainError('invalid_input', `脚本 ${script.scriptNumber} 缺少固定编号公式，不能生成`);
    }
    const effective = effectiveFormulaPlatform(script, selectedPlatform);
    const own = effectiveFormulaPlatform(script, null);
    return !effective || own ? script : { ...script, platform: effective };
  });
  // 新规矩没有「只用原声」：声音只认原声＋配音、统一配音两种（任务 14 去掉旧入口）。
  if (isFormulaRulesV2(rulesVersion) && view.saved.settings.production.audio.mode === 'original') {
    throw new BatchDomainError('invalid_input', '新规矩不再支持「只用原声」，请把声音方式改成「原声＋配音」或「统一配音」后重新生成');
  }
  const imports = readFormulaInputs(db, projectId, batchId);
  if (imports.drafts.some(draft => draft.baseRevision === collection.revision)) {
    throw new BatchDomainError('conflict', '有待确认的导入预览，请先确认资料再生成');
  }
  const notes = readFormulaMaterialNotes(db, projectId, batchId);
  if (notes.run?.state === 'running') throw new BatchDomainError('conflict', '素材画面仍在分析，请完成后再生成');
  // 生成前检查：这次要生成的脚本用到的素材必须都分析过画面，不能退回固定掐头去尾。
  // 分析入口本身已改为整批素材，但生成只检查本批要用的编号。
  const scope = readFormulaScriptScope(db, projectId, batchId, view.scripts);
  const gap = scope.codes ? formulaMaterialAnalysisGap(db, projectId, batchId, scope.codes)
    : formulaMaterialAnalysisGap(db, projectId, batchId);
  // New-rule requests use the version-aware boundary preflight below, which
  // distinguishes legacy, incomplete and manual ranges instead of treating any
  // old automatic range as the same generic analysis gap.
  if (!isFormulaRulesV2(rulesVersion) && gap.missingSources) {
    const codes = gap.missingCodes.slice(0, 6).join('、') + (gap.missingCodes.length > 6 ? ' 等' : '');
    throw new BatchDomainError('conflict',
      `还有 ${gap.missingSources} 段素材缺画面分析或有效片段（${codes}）。缺分析请点「分析素材」；自动裁剪后太短的素材请手动设置有效片段`);
  }
  // 声音方式为「原声＋配音」时需要实际原声区间；「统一配音」只把口播当画面用，不拦。
  if (view.saved.settings.production.audio.mode === 'mixed') {
    const speechGap = formulaVoiceoverSpeechGap(db, projectId, batchId, scope.codes ?? undefined);
    if (speechGap.missingSources) {
      const codes = speechGap.missingCodes.slice(0, 6).join('、') + (speechGap.missingCodes.length > 6 ? ' 等' : '');
      throw new BatchDomainError('conflict',
        `声音方式为「原声＋配音」时，还有 ${speechGap.missingSources} 段口播没有有效原声区间（${codes}），请先在第一步点「分析素材」`);
    }
  }
  const index = getFormulaMaterialIndex(db, projectId, batchId);
  const choices = readFormulaSelectionRules(db, projectId, batchId);
  if (choices.stale) throw new BatchDomainError('conflict', '脚本已修订，请重新核对单镜头指定或清除旧指定后再生成');
  if (choices.rotationStale) throw new BatchDomainError('conflict', '候选可用区间已修改，请重新批准轮换候选后再生成');
  for (const script of scripts) {
    const map = readSavedFormulaScriptLineMap(db, view.saved.scriptsSessionId, script.key);
    if (map?.lines.some(line => line.pendingShot)) {
      throw new BatchDomainError('conflict', `脚本 ${script.scriptNumber} 还有待配镜的句子，请先配镜或调整选择`);
    }
  }
  const external = readFormulaExternalNarrations(db, projectId, batchId).items.filter(item => selected.has(item.scriptKey) && item.saved?.audio);
  if (external.some(item => item.stale)) throw new BatchDomainError('conflict', '脚本文案已变化，请重新导入并确认外部配音，或移除旧配音');
  if (external.length && view.saved.settings.production.audio.mode !== 'narration') throw new BatchDomainError('conflict', '外部整篇配音须使用统一配音模式；其他模式请先移除外部配音');
  const externalNarrations = external.map(item => item.saved!);
  for (const item of externalNarrations) assertFormulaNarrationAudio(projectId, item.text, item.audio!);
  const unifiedNarrationVersion = isUnifiedNarrationVersion(input.unifiedNarrationVersion) ? input.unifiedNarrationVersion : undefined;
  if (unifiedNarrationVersion) {
    if (view.saved.settings.production.audio.mode !== 'narration') {
      throw new BatchDomainError('invalid_input', '整稿配音只支持统一配音模式，请选择统一配音或关闭整稿试验');
    }
    if (externalNarrations.length) {
      throw new BatchDomainError('conflict', '外部整篇上传配音不能与内部整稿配音同时启用，请移除外部配音或关闭整稿试验');
    }
  }
  // 保存整份已确认的解释及人工修改记录，不能只保存当前行文案。
  const sessions = db.prepare(`SELECT id,kind,filename,fingerprint,previewJson,excludedKeysJson,extractionJson,confirmedRevision
    FROM live_mixcut_formula_import_sessions WHERE collectionId=? AND state='confirmed' AND id IN (?,?) ORDER BY kind`)
    .all(collection.id, collection.materialsSessionId, collection.scriptsSessionId) as Array<{
      id: string; kind: string; filename: string; fingerprint: string; previewJson: string;
      excludedKeysJson: string; extractionJson: string | null; confirmedRevision: number;
    }>;
  const batch = db.prepare('SELECT currentVersionId FROM live_mixcut_productions WHERE id=?').get(batchId) as { currentVersionId: string | null };
  const speechService = captureFormulaSpeechService();
  const editorialRulesVersion = isEditorialRulesVersion(input.editorialRulesVersion) ? input.editorialRulesVersion : undefined;
  const cutFitVersion = isCutFitVersion(input.cutFitVersion) ? input.cutFitVersion : undefined;
  const materialSnapshot = captureFormulaGenerationMaterialSnapshot(db, projectId, batchId, speechService, frozenAt,
    editorialRulesVersion ? FORMULA_GENERATION_MATERIAL_SNAPSHOT_V3 : undefined);
  if (isFormulaRulesV2(rulesVersion)) {
    if (view.viralConfirmed) {
      scripts = recoverAutomaticDetails(db, projectId, batchId, view.saved.scriptsSessionId,
        scripts, materialSnapshot, choices.saved?.rules);
    }
    const boundaryGap = formulaGenerationBoundaryGapFor(materialSnapshot, scope.codes ?? undefined);
    if (boundaryGap.missingSources) {
      const codes = boundaryGap.missingCodes.slice(0, 6).join('、')
        + (boundaryGap.missingCodes.length > 6 ? ' 等' : '');
      throw new BatchDomainError('conflict',
        `还有 ${boundaryGap.missingSources} 段素材没有新规则确认的有效片段（${codes}）。请先点「分析素材」补齐，或手动设置有效片段`);
    }
  }
  return {
    formatVersion: 1 as const, algorithmVersion: 'formula-input/1' as const,
    ...(input.backgroundMatching && isFormulaRulesV2(rulesVersion) ? { backgroundMatching: true } : {}),
    ...(editorialRulesVersion ? { editorialRulesVersion } : {}),
    ...(cutFitVersion ? { cutFitVersion } : {}),
    ...(unifiedNarrationVersion ? { unifiedNarrationVersion } : {}),
    collectionId: collection.id, inputRevision: collection.revision, previousBatchVersionId: batch.currentVersionId,
    settings: view.saved, scripts,
    sessions: sessions.map(row => ({ id: row.id, kind: row.kind, filename: row.filename, fingerprint: row.fingerprint,
      confirmedRevision: row.confirmedRevision, preview: JSON.parse(row.previewJson) as FormulaWorkbookPreview<FormulaImportedRow>,
      excludedKeys: JSON.parse(row.excludedKeysJson) as string[], extraction: row.extractionJson ? JSON.parse(row.extractionJson) as unknown : null })),
    materialIndex: index, materialNotes: notes.items, selectionRules: choices.saved, assetRanges: choices.ranges,
    materialSnapshot,
    manualSpeech: readFormulaManualSpeech(db, projectId, batchId).items.flatMap(item => item.saved && item.saved.mode !== 'automatic' ? [item.saved] : []),
    replacementHints: readFormulaReplacementHints(db, projectId, batchId).saved,
    externalNarrations,
    // 这里只冻结可供核验的来源身份，不将 healthy 或 AI 文件名说明当成画面、台词及可用区间证明。
    mediaSources: [...new Set(index.bindings.map(binding => binding.assetId))].sort().map(assetId => ({ assetId,
      sources: listAssetSources(db, assetId).filter(source => isFormalSourceKind(source.sourceKind)
        && (source.locationJson.kind === 'managed' || source.locationJson.kind === 'linked'))
        .map(source => ({ id: source.id, location: source.locationJson, health: source.health })) })),
    productionResources: resolveFormulaProductionResources(db, view.saved.settings.production),
    presentationProject: captureFormulaPresentationProject(db, projectId, batchId, view.saved.scriptsSessionId),
    speechService,
    ttsService: captureFormulaTtsService(db, view.saved.settings.production.audio.tts),
    musicPool: selectFormulaMusicPool(db, view.saved.settings.bgm),
  };
}

export interface FormulaGenerationRequest {
  id: string; batchVersionId: string; requestKey: string; seed: string; createdAt: string;
  /** 这批成片按哪一套规矩读和跑；旧请求为 formula-generation/1。 */
  rulesVersion: FormulaGenerationRulesVersion;
  input: Omit<ReturnType<typeof captureInput>, 'selectionRules' | 'assetRanges' | 'speechService' | 'ttsService' | 'presentationProject' | 'manualSpeech' | 'replacementHints' | 'externalNarrations' | 'materialSnapshot'> & {
    externalNarrations?: ReturnType<typeof captureInput>['externalNarrations'];
    replacementHints?: ReturnType<typeof captureInput>['replacementHints'];
    manualSpeech?: ReturnType<typeof captureInput>['manualSpeech'];
    selectionRules?: ReturnType<typeof captureInput>['selectionRules']; assetRanges?: ReturnType<typeof captureInput>['assetRanges'];
    speechService?: ReturnType<typeof captureInput>['speechService'];
    ttsService?: ReturnType<typeof captureInput>['ttsService'];
    presentationProject?: ReturnType<typeof captureInput>['presentationProject'];
    /** 新请求的素材事实快照；旧请求没有时继续按 materialIndex/materialNotes 兼容读取。 */
    materialSnapshot?: ReturnType<typeof captureInput>['materialSnapshot'];
  };
  outputs: FormulaGenerationOutput[];
}

export function readFormulaGenerationRequest(db: Database.Database, projectId: string, batchId: string, requestId: string): FormulaGenerationRequest {
  assertFormulaBatch(db, projectId, batchId);
  const row = db.prepare('SELECT * FROM live_mixcut_formula_generation_requests WHERE id=? AND projectId=? AND batchId=?')
    .get(requestId, projectId, batchId) as RequestRow | undefined;
  if (!row) throw new BatchDomainError('not_found', '这次公式生成请求不存在');
  const codesByPlan = new Map<string, (string | null)[]>();
  if (isFormulaRulesV2(row.rulesVersion)) {
    ensureFormulaLineMatchTable(db);
    const matches = db.prepare(`SELECT planId, (SELECT json_group_array(json_extract(value,'$.code'))
      FROM json_each(matchesJson,'$.lines')) AS codes FROM live_mixcut_formula_line_matches WHERE requestId=?`)
      .all(requestId) as Array<{ planId: string; codes: string }>;
    for (const match of matches) codesByPlan.set(match.planId, JSON.parse(match.codes));
  }
  const outputs = db.prepare(`SELECT o.* FROM live_mixcut_formula_generation_outputs o
    JOIN live_mixcut_output_plans p ON p.id=o.planId WHERE o.requestId=? ORDER BY p.seq`).all(row.id) as Array<{
      planId: string; scriptKey: string; scriptNumber: string; copyIndex: number; slotsJson: string;
    }>;
  return { id: row.id, batchVersionId: row.batchVersionId, requestKey: row.requestKey, seed: row.seed, createdAt: row.createdAt,
    rulesVersion: row.rulesVersion as FormulaGenerationRulesVersion,
    input: JSON.parse(row.inputJson), outputs: outputs.map(output => {
      const slots = JSON.parse(output.slotsJson) as FormulaGenerationOutput['slots'];
      const codes = codesByPlan.get(output.planId);
      return { planId: output.planId, scriptKey: output.scriptKey, scriptNumber: output.scriptNumber, copyIndex: output.copyIndex,
        slots: codes ? codes.map((code, clipId) => ({
          slotId: slots[clipId]?.slotId ?? `line-${clipId + 1}`, clipId, logicalCode: code ?? '',
        })) : slots };
    }) };
}

/** 沿用这次冻结资料里已经用过的脚本模型；配置变化不在生成里悄悄换模型。 */
async function captureLineMatchingModel(captured: ReturnType<typeof captureInput>, requestKey: string):
Promise<TextJsonModel | null> {
  return resolveFormulaLineMatchingModel({ sessions: captured.sessions, materialNotes: captured.materialNotes,
    refId: requestKey });
}

function legacyFrozenAiScripts(db: Database.Database, projectId: string, batchId: string,
  captured: Pick<FormulaGenerationRequest['input'], 'settings' | 'sessions'>): boolean {
  const scriptsSessionId = captured.settings.scriptsSessionId;
  const scriptsSession = (captured.sessions ?? []).find(session =>
    session.kind === 'scripts' && session.id === scriptsSessionId);
  if (scriptsSession && /^AI脚本-/.test(scriptsSession.filename)) return true;
  if (!scriptsSessionId) return false;
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='live_mixcut_viral_confirmations'").get();
  if (!hasTable) return false;
  const confirmed = db.prepare(`SELECT scriptsSessionId FROM live_mixcut_viral_confirmations
    WHERE projectId=? AND batchId=?`).all(projectId, batchId) as Array<{ scriptsSessionId: string }>;
  return formulaScriptSessionMatchesAny(db, projectId, batchId, scriptsSessionId,
    confirmed.map(row => row.scriptsSessionId));
}

/** 新字段严格按单稿；只有旧冻结请求缺少布尔字段时才回退到旧 AI 会话识别。 */
export function formulaFrozenScriptRequiresLineMatching(db: Database.Database, projectId: string, batchId: string,
  captured: Pick<FormulaGenerationRequest['input'], 'settings' | 'sessions'>,
  script: { requiresLineMatching?: boolean }): boolean {
  if (typeof script.requiresLineMatching === 'boolean') return script.requiresLineMatching;
  return legacyFrozenAiScripts(db, projectId, batchId, captured);
}

export function matchingScripts(db: Database.Database, projectId: string, batchId: string,
  captured: FormulaGenerationRequest['input'], scripts = captured.scripts) {
  // 按单稿契约分流：只有需要自动配镜的稿子才移除旧编号；旧公式稿原样保留人工顺序。
  // 新请求不读取整批文件名或批次级标志；旧冻结请求缺字段时才回退旧 AI 会话与确认修订链。
  let legacyAiScripts: boolean | null = null;
  return scripts.map(rawScript => {
    const script = rawScript as typeof rawScript & { requiresLineMatching?: boolean };
    const requiresLineMatching = typeof script.requiresLineMatching === 'boolean'
      ? script.requiresLineMatching
      : legacyAiScripts ??= legacyFrozenAiScripts(db, projectId, batchId, captured);
    return requiresLineMatching ? { ...script, codes: undefined } : script;
  });
}

async function runLineMatching(db: Database.Database, projectId: string, batchId: string,
  captured: ReturnType<typeof captureInput>, input: FormulaGenerationInput,
  scripts = matchingScripts(db, projectId, batchId, captured).filter(script => script.codes === undefined)):
  Promise<FormulaLineMatchDocument[]> {
  return planFormulaGenerationLineMatching(db, projectId, {
    scripts,
    settings: captured.settings, selectionRules: captured.selectionRules,
    materialSnapshot: captured.materialSnapshot,
    ...(captured.editorialRulesVersion ? { editorialRulesVersion: captured.editorialRulesVersion } : {}),
  }, {
    model: input.matchModel !== undefined ? input.matchModel : await captureLineMatchingModel(captured, input.requestKey),
    signal: input.signal,
  });
}

/** 输入冻结，不生成假音频或可审成片；后续阶段必须核验快照中的实际文件、声音和区间。 */
export async function createFormulaGenerationRequest(db: Database.Database, projectId: string, batchId: string,
  input: FormulaGenerationInput): Promise<FormulaGenerationRequest> {
  if (typeof input.requestKey !== 'string' || !input.requestKey.trim() || input.requestKey.length > 200
    || /[\u0000-\u001f\u007f]/.test(input.requestKey) || typeof input.settingsId !== 'string' || !input.settingsId
    || !Number.isSafeInteger(input.expectedInputRevision) || input.expectedInputRevision < 0) {
    throw new BatchDomainError('invalid_input', '缺少有效的生成请求标识或输入版本');
  }
  input.signal?.throwIfAborted();
  assertFormulaBatch(db, projectId, batchId);
  if (input.editorialRulesVersion !== undefined && !isEditorialRulesVersion(input.editorialRulesVersion)) {
    throw new BatchDomainError('invalid_input', '不支持这次生成的动作/状态证据规则版本');
  }
  if (input.cutFitVersion !== undefined && !isCutFitVersion(input.cutFitVersion)) {
    throw new BatchDomainError('invalid_input', '不支持这次生成的切点规则版本');
  }
  if (input.unifiedNarrationVersion !== undefined && !isUnifiedNarrationVersion(input.unifiedNarrationVersion)) {
    throw new BatchDomainError('invalid_input', '不支持这次生成的整稿配音版本');
  }
  const rulesVersion = input.rulesVersion ?? LEGACY_FORMULA_RULES_VERSION;
  if (rulesVersion !== LEGACY_FORMULA_RULES_VERSION && rulesVersion !== FORMULA_RULES_VERSION) {
    throw new BatchDomainError('invalid_input', '不支持这次生成的规矩版本');
  }
  const existing = () => {
    const row = db.prepare('SELECT * FROM live_mixcut_formula_generation_requests WHERE projectId=? AND batchId=? AND requestKey=?')
      .get(projectId, batchId, input.requestKey) as RequestRow | undefined;
    if (!row) return null;
    if (row.settingsId !== input.settingsId || row.inputRevision !== input.expectedInputRevision
      || row.rulesVersion !== rulesVersion) {
      throw new BatchDomainError('conflict', '同一生成请求标识不能用于不同的输入，请重新发起生成');
    }
    return readFormulaGenerationRequest(db, projectId, batchId, row.id);
  };
  const prior = existing();
  if (prior) {
    if ((prior.input.editorialRulesVersion ?? null) !== (input.editorialRulesVersion ?? null)) {
      throw new BatchDomainError('conflict', '同一生成请求标识不能用于不同的动作/状态证据规则版本，请重新发起生成');
    }
    if ((prior.input.cutFitVersion ?? null) !== (input.cutFitVersion ?? null)) {
      throw new BatchDomainError('conflict', '同一生成请求标识不能用于不同的切点规则版本，请重新发起生成');
    }
    if ((prior.input.unifiedNarrationVersion ?? null) !== (input.unifiedNarrationVersion ?? null)) {
      throw new BatchDomainError('conflict', '同一生成请求标识不能用于不同的整稿配音版本，请重新发起生成');
    }
    return prior;
  }
  const frozenAt = new Date().toISOString();
  const captured = captureInput(db, projectId, batchId, input, rulesVersion, frozenAt);
  const checkedMusic = await checkFormulaMusicSelection(db, captured.settings.settings.bgm, input.signal);
  const snapshot = { ...captured, musicPool: checkedMusic };
  input.signal?.throwIfAborted();
  const preparedScripts = isFormulaRulesV2(rulesVersion)
    ? matchingScripts(db, projectId, batchId, captured) : [];
  const autoScriptKeys = new Set(preparedScripts.filter(script => script.codes === undefined).map(script => script.key));
  // 逐句配镜发生在写库之前：先有每句的画面依据，才谈得上编号公式和排时间。
  const lineMatches = isFormulaRulesV2(rulesVersion) && !captured.backgroundMatching
    ? await runLineMatching(db, projectId, batchId, captured, input,
      preparedScripts.filter(script => script.codes === undefined)) : [];
  // 旧编号公式稿不重新配镜；按冻结事实确定性地核验固定顺序，模拟失败不影响它们。
  const fixedMatches = isFormulaRulesV2(rulesVersion)
    ? planFormulaFixedLineMatching({ ...captured,
      scripts: preparedScripts.filter(script => script.codes !== undefined) }) : [];
  const matchesByOutput = new Map([...fixedMatches, ...lineMatches]
    .map(document => [`${document.scriptKey}\0${document.copyIndex}`, document] as const));
  input.signal?.throwIfAborted();
  return db.transaction(() => {
    // 并发点击可能已在文件核验期间提交；先恢复它，再检查草稿是否可写。
    const completed = existing();
    if (completed) return completed;
    if (JSON.stringify(captureInput(db, projectId, batchId, input, rulesVersion, frozenAt)) !== JSON.stringify(snapshot)) {
      throw new BatchDomainError('conflict', '核验期间输入资料或预设已变化，请刷新核对后再生成');
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    const batchVersionId = createBatchProductionVersion(db, batchId, { copyCount: snapshot.settings.totalCopies,
      defaultsJson: { planningMode: 'formula', generationRequestId: id, colorSnapshot: snapshot.productionResources.colorSnapshot } });
    db.prepare(`INSERT INTO live_mixcut_formula_generation_requests
      (id,projectId,batchId,collectionId,batchVersionId,settingsId,inputRevision,requestKey,seed,inputJson,createdAt,rulesVersion)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, projectId, batchId, snapshot.collectionId, batchVersionId, input.settingsId,
      snapshot.inputRevision, input.requestKey, randomBytes(32).toString('hex'), JSON.stringify(snapshot), now, rulesVersion);
    let seq = 0;
    for (const script of snapshot.scripts) {
      const copies = snapshot.settings.settings.selections.find(item => item.key === script.key)!.copies;
      const scriptId = createBatchExternalScript(db, batchVersionId, { sourceId: `formula:${snapshot.settings.scriptsSessionId}:${script.key}`,
        title: script.title ?? (script.origin === 'ai_script' || script.origin === 'manuscript'
          ? script.displayTitle ?? `脚本 ${script.scriptNumber}` : `脚本 ${script.scriptNumber}`),
        bodyText: script.bodyText, sourceVersion: snapshot.settings.scriptsSessionId,
        targetDurationSec: script.targetDurationSec ?? null });
      const scriptSnapshotId = snapshotScriptIntoBatch(db, batchVersionId, { scriptId, copyCount: copies });
      for (let copyIndex = 1; copyIndex <= copies; copyIndex++) {
        // 新规矩的编号公式来自逐句匹配：有缺口的句子保留槽位，`logicalCode` 用空串表示未定，
        // 绝不再按「本批用得最少 / 相邻编号 / 任意全景」补一个无关镜头；旧稿始终用原编号顺序。
        const document = matchesByOutput.get(`${script.key}\0${copyIndex}`);
        const requiresLineMatching = autoScriptKeys.has(script.key);
        const codes = document?.lines.map(line => line.code ?? '')
          ?? (requiresLineMatching
            ? (captured.backgroundMatching ? formulaScriptMatchLines(script.bodyText).map(() => '') : [])
            : script.codes);
        const slots = codes.map((logicalCode, clipId) => ({ slotId: randomUUID(), clipId, logicalCode }));
        const identity = { generationRequestId: id, scriptKey: script.key, scriptNumber: script.scriptNumber, copyIndex, slots };
        const planId = createOutputPlan(db, batchVersionId, { scriptSnapshotId, seq: ++seq, planJson: { planningMode: 'formula', ...identity } });
        db.prepare(`INSERT INTO live_mixcut_formula_generation_outputs (planId,requestId,scriptKey,scriptNumber,copyIndex,slotsJson)
          VALUES (?,?,?,?,?,?)`).run(planId, id, script.key, script.scriptNumber, copyIndex, JSON.stringify(slots));
        if (document) insertFormulaLineMatch(db, { planId, projectId, batchId, requestId: id, scriptKey: script.key,
          inputFingerprint: document.inputFingerprint,
          modelIdentityJson: document.modelIdentity ? JSON.stringify(document.modelIdentity) : null,
          document });
      }
    }
    db.prepare("UPDATE live_mixcut_production_versions SET inputState='frozen',frozenAt=? WHERE id=?").run(now, batchVersionId);
    reactivateBatchForStart(db, projectId, batchId);
    queueFormulaSelection(db, projectId, batchId, id);
    updateBatchProductionStatus(db, projectId, batchId, 'running');
    return readFormulaGenerationRequest(db, projectId, batchId, id);
  }).immediate();
}
