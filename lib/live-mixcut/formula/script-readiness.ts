/**
 * 逐条脚本可生成判断（工单 06）。
 *
 * 和整批素材就绪共用同一套生成侧边界判断：按脚本最新编号公式、真实绑定和有效片段
 * 判断每条脚本能不能做；同一绑定被多条脚本引用只算一段缺口，另报受影响脚本数。
 * 只读、不调模型、不创建任务。
 */
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { formulaVoiceoverSpeechGap } from './speech-cache.ts';
import { readFormulaSettings } from './settings-store.ts';
import { formulaExternalNarrationCoverage, readFormulaExternalNarrations } from './external-narration.ts';
import { formulaMaterialGapLabel, readFormulaMaterialReadiness, type FormulaMaterialReadinessBinding, type FormulaMaterialGapKind } from './material-readiness.ts';
import { readFormulaScriptReview, saveFormulaScriptSelection, type FormulaScriptReviewView } from './script-review.ts';
import { readSavedFormulaScriptLineMap } from './script-rewrite.ts';
import { FORMULA_MAX_OUTPUTS, effectiveFormulaPlatform, formulaScriptPlatformReady } from './settings.ts';
import { formulaScriptRequiresLineMatching } from './script-contract.ts';
import { isViralPlatformUsable } from '../viral/platforms.ts';

export type FormulaScriptReadinessState = 'ready' | 'blocked';

export interface FormulaScriptGap {
  code: string;
  kind: FormulaMaterialGapKind;
  label: string;
  reasons: string[];
  /** 该编号实际绑定的素材身份，供界面直接跳到那一段。 */
  assetIds: string[];
  sourceNames: string[];
}

export interface FormulaScriptReadiness {
  key: string;
  scriptNumber: string;
  platform: string;
  state: FormulaScriptReadinessState;
  gaps: FormulaScriptGap[];
  /** 该脚本自己的原因（例如尚缺配镜），不是素材原因。 */
  scriptReasons: string[];
  /** 这条脚本总共几份；只影响总数，不影响「一条算一条」。 */
  copies: number;
}

export interface FormulaScriptReadinessView {
  inputRevision: number;
  scriptsSessionId: string | null;
  editable: boolean;
  selectionSaved: boolean;
  selected: string[];
  scripts: FormulaScriptReadiness[];
  counts: {
    selected: number;
    selectedCopies: number;
    ready: number;
    blocked: number;
  };
  /** 当前勾选里所有缺口素材：按绑定计段，另报受影响脚本数。 */
  missingSources: number;
  affectedScripts: number;
  /** 与选择无关的全局问题。 */
  globalIssues: string[];
}

function globalIssues(db: Database.Database, projectId: string, batchId: string,
  view: FormulaScriptReviewView, selectedKeys: readonly string[],
  selectedScripts: readonly FormulaScriptReviewView['scripts'][number][], chosenPlatform: string | null,
  voiceSelected?: boolean): string[] {
  const issues: string[] = [];
  if (!view.editable) issues.push('当前批次已锁定；要调整输入请走「修改输入」');
  if (!view.scriptsSessionId) issues.push('还没有确认的脚本表');
  if (view.hasPendingScripts) issues.push('还有待确认的脚本预览，请先确认整表');
  if (view.stale) issues.push('脚本修订已变化，请重新核对选择');
  if (selectedScripts.length && selectedScripts.some(script => !effectiveFormulaPlatform(script, chosenPlatform))) {
    issues.push('所选脚本缺少平台，请在生成设置中统一选择平台后再生成');
  }
  // 配音设置缺失属于全局问题，单独提示；供应商临时失效由提交时的正式校验再拦。
  // 界面已经选了音色但还没保存时，按界面上的当前选择判断，不能因为「已存设置」里
  // 还没有音色就把「生成」挡住（生成会先保存本次输入再制作）。
  // 整篇外部配音本身就是成片声音：本批勾选的脚本都有保存且未过期的外部配音时，
  // 不再要求 TTS 音色；只覆盖一部分时说明还差几条，空选择也不能当成全部覆盖。
  const audio = readFormulaSettings(db, projectId, batchId).saved?.settings.production.audio;
  const hasVoice = voiceSelected ?? Boolean(audio?.tts);
  if (audio && audio.mode !== 'original' && !hasVoice) {
    const coverage = formulaExternalNarrationCoverage(
      readFormulaExternalNarrations(db, projectId, batchId), selectedKeys);
    if (!coverage.selected || !coverage.covered) issues.push('配音音色未选择，暂时不能生成');
    else if (coverage.missing) issues.push(`还有 ${coverage.missing} 条脚本没有外部配音，请先确认或选择配音音色`);
  }
  return issues;
}

/**
 * 按当前勾选逐条判断。
 *
 * `selection` 不传时读已保存选择；界面刚改过勾选时应把即时勾选传进来，
 * 不能只看上一次保存的结果。
 */
export function readFormulaScriptReadiness(db: Database.Database, projectId: string, batchId: string,
  selection?: readonly string[], options: { voiceSelected?: boolean; platformSelected?: string | null } = {}): FormulaScriptReadinessView {
  const review = readFormulaScriptReview(db, projectId, batchId);
  const settings = readFormulaSettings(db, projectId, batchId);
  const chosen = new Set(selection ?? review.selection.items.map(item => item.key));
  const copiesByKey = new Map(review.selection.items.map(item => [item.key, item.copies]));
  const mode = settings.saved?.settings.production.audio.mode ?? 'mixed';
  const selectedScripts = review.scripts.filter(script => chosen.has(script.key));
  const chosenPlatform = options.platformSelected !== undefined
    ? options.platformSelected : settings.saved?.settings.platform ?? null;
  const fixedScripts = selectedScripts.filter(script => !formulaScriptRequiresLineMatching(script));
  const codes = [...new Set(fixedScripts.flatMap(script => script.codes))];
  const readiness = readFormulaMaterialReadiness(db, projectId, batchId, codes);
  const missingSpeech = new Map(Object.entries(mode === 'mixed'
    ? formulaVoiceoverSpeechGap(db, projectId, batchId, codes).reasonsByBindingId : {}));
  const byCode = new Map<string, Array<FormulaMaterialReadinessBinding & { assetId: string }>>();
  for (const asset of readiness.assets) {
    for (const binding of asset.bindings) {
      if (!binding.logicalCode) continue;
      const group = byCode.get(binding.logicalCode) ?? [];
      group.push({ ...binding, assetId: asset.assetId });
      byCode.set(binding.logicalCode, group);
    }
  }
  const missingBindings = new Set<string>();
  const unboundCodes = new Set<string>();
  const scripts: FormulaScriptReadiness[] = selectedScripts.map(script => {
    const gaps: FormulaScriptGap[] = [];
    const scriptReasons: string[] = [];
    const requiresLineMatching = formulaScriptRequiresLineMatching(script);
    const platform = effectiveFormulaPlatform(script, chosenPlatform);
    if (!formulaScriptPlatformReady(script, chosenPlatform)) scriptReasons.push('缺少平台，请在生成设置中统一选择平台');
    if (!requiresLineMatching && !script.codes.length) scriptReasons.push('缺少固定编号公式，不能自动配镜');
    // 改稿后还有待配镜的句子：这条稿在配好前不能开工，其他已就绪稿不受影响。
    const lineMap = review.scriptsSessionId
      ? readSavedFormulaScriptLineMap(db,
        review.draft?.sessionId ?? review.scriptsSessionId, script.key) : null;
    const pending = lineMap?.lines.filter(line => line.pendingShot) ?? [];
    if (pending.length) {
      scriptReasons.push(`${pending.length} 句待配镜：${pending.map(line => line.text).join('；')}`);
    }
    for (const code of requiresLineMatching ? [] : [...new Set(script.codes)]) {
      const candidates = byCode.get(code) ?? [];
      let available = candidates.filter(binding => binding.available && !binding.disabled);
      if (available.length && platform) {
        const onPlatform = available.filter(binding => isViralPlatformUsable(binding.platforms, platform));
        if (!onPlatform.length) {
          for (const binding of available) missingBindings.add(binding.bindingId);
          gaps.push({ code, kind: 'unavailable', label: '平台不符',
            reasons: [`这个编号的素材平台标注不允许用在这个平台（${platform}）`],
            assetIds: [...new Set(available.map(binding => binding.assetId))],
            sourceNames: [...new Set(available.map(binding => binding.sourceName))] });
          continue;
        }
        available = onPlatform;
      }
      const reported = available.length
        ? available.filter(binding => binding.kind !== 'ready' || missingSpeech.has(binding.bindingId))
        : candidates;
      if (available.length && !reported.length) continue;
      if (!reported.length) {
        unboundCodes.add(code);
        gaps.push({ code, kind: 'unavailable', label: '原片不可用', reasons: ['本批次没有这个编号的可用素材'], assetIds: [], sourceNames: [] });
        continue;
      }
      for (const binding of reported) missingBindings.add(binding.bindingId);
      const kind = reported[0]!.kind === 'ready' ? 'speech_pending' : reported[0]!.kind;
      const reasons = new Set(reported.flatMap(binding => binding.reasons));
      for (const binding of reported) {
        const speechReason = missingSpeech.get(binding.bindingId);
        if (speechReason) reasons.add(speechReason);
      }
      gaps.push({ code, kind, label: formulaMaterialGapLabel(kind), reasons: [...reasons],
        assetIds: [...new Set(reported.map(binding => binding.assetId))],
        sourceNames: [...new Set(reported.map(binding => binding.sourceName))] });
    }
    return {
      key: script.key,
      scriptNumber: script.scriptNumber,
      platform: platform ?? '',
      state: gaps.length || scriptReasons.length ? 'blocked' : 'ready',
      gaps,
      scriptReasons,
      copies: copiesByKey.get(script.key) ?? 1,
    };
  });
  const ready = scripts.filter(script => script.state === 'ready');
  const missingSources = missingBindings.size + unboundCodes.size;
  const affectedScripts = scripts.filter(script => script.gaps.length || script.scriptReasons.length).length;
  return {
    inputRevision: review.inputRevision,
    scriptsSessionId: review.scriptsSessionId,
    editable: review.editable,
    selectionSaved: review.selection.saved,
    selected: [...chosen],
    scripts,
    counts: {
      selected: scripts.length,
      selectedCopies: scripts.reduce((total, script) => total + script.copies, 0),
      ready: ready.length,
      blocked: scripts.length - ready.length,
    },
    missingSources,
    affectedScripts,
    globalIssues: globalIssues(db, projectId, batchId, review,
      selectedScripts.map(script => script.key), selectedScripts, chosenPlatform, options.voiceSelected),
  };
}

export interface FormulaOnlyReadyResult {
  view: FormulaScriptReviewView;
  /** 只保留原来已勾选、且这次可生成的脚本。 */
  kept: string[];
  removed: string[];
  message: string;
}

/**
 * 「只选可生成的 N 条」：只调整勾选，保留下来的脚本沿用原份数与设置；
 * 不补入原先没勾的脚本，也不启动制作。
 */
export async function selectOnlyReadyScripts(db: Database.Database, projectId: string, batchId: string, input: {
  expectedInputRevision: number; expectedSettingsRevision: number; scriptsSessionId: string;
  selected: readonly string[];
}): Promise<FormulaOnlyReadyResult> {
  const readiness = readFormulaScriptReadiness(db, projectId, batchId, input.selected);
  const readyKeys = new Set(readiness.scripts.filter(script => script.state === 'ready').map(script => script.key));
  const review = readFormulaScriptReview(db, projectId, batchId);
  const copies = new Map(review.selection.items.map(item => [item.key, item.copies]));
  const kept = input.selected.filter(key => readyKeys.has(key));
  const removed = input.selected.filter(key => !readyKeys.has(key));
  if (!kept.length) {
    throw new BatchDomainError('invalid_input', '当前勾选里没有可生成的脚本；请先处理素材或改稿，不能一键缩小到空。');
  }
  const total = kept.reduce((sum, key) => sum + (copies.get(key) ?? 1), 0);
  if (total > FORMULA_MAX_OUTPUTS) throw new BatchDomainError('invalid_input', '保留下来的份数超过每批 1,000 份，请先减少份数');
  const view = await saveFormulaScriptSelection(db, projectId, batchId, {
    expectedInputRevision: input.expectedInputRevision,
    expectedSettingsRevision: input.expectedSettingsRevision,
    scriptsSessionId: input.scriptsSessionId,
    items: kept.map(key => ({ key, copies: copies.get(key) ?? 1 })),
  });
  return {
    view,
    kept,
    removed,
    message: `已只勾选可生成的 ${kept.length} 条，保留原份数与设置；还没有开始制作。`,
  };
}
