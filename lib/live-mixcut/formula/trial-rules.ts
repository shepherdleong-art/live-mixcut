/**
 * 02/04/06 新规则试验启用与退路：默认关闭、显式开启、只作用于新请求/新分析。
 *
 * - 生成请求可带三个冻结版本；缺省保持旧行为，旧设置/旧请求回读仍按未启用。
 * - 素材分析只多传 actionEvidence 布尔开关（02 已有选项名），不污染原设置。
 * - 统一配音失败后的「回退逐行配音」是显式按钮入口，绝不自动回退。
 */
import {
  EDITORIAL_RULES_VERSION, isEditorialRulesVersion, type EditorialRulesVersion,
} from '../editorial/action-state-policy.ts';
import { CUT_FIT_VERSION, isCutFitVersion, type CutFitVersion } from '../scheduling/types.ts';
import {
  UNIFIED_NARRATION_VERSION, isUnifiedNarrationVersion, type UnifiedNarrationVersion,
} from './unified-narration-align.ts';

export interface GenerationTrialVersions {
  editorialRulesVersion?: EditorialRulesVersion;
  cutFitVersion?: CutFitVersion;
  unifiedNarrationVersion?: UnifiedNarrationVersion;
}

/** 前端显式试验开关打开时随新生成请求体发送的三个版本（缺省不发）。 */
export const FORMULA_TRIAL_VERSIONS: Readonly<Required<GenerationTrialVersions>> = {
  editorialRulesVersion: EDITORIAL_RULES_VERSION,
  cutFitVersion: CUT_FIT_VERSION,
  unifiedNarrationVersion: UNIFIED_NARRATION_VERSION,
};

export const FORMULA_TRIAL_RULES_LABEL = '启用新规则试验（动作/状态证据 · 统一配音 · 切点对齐；仅对之后的新请求生效）';
export const MATERIAL_ACTION_EVIDENCE_LABEL = '动作/状态证据试验（仅本次新分析，默认关闭）';
export const NARRATION_FALLBACK_LABEL = '回退逐行配音';
export const NARRATION_FALLBACK_CONFIRM = '只回退这一条成片为逐行配音，不自动重试统一配音；确定继续吗？';

export type GenerationTrialParse =
  | { ok: true; versions: GenerationTrialVersions }
  | { ok: false; message: string };

/** 后端请求体校验并只透传三个已支持的版本字段；类型/值不合法要报错而不是静默忽略。 */
export function parseGenerationTrialVersions(input: Record<string, unknown>): GenerationTrialParse {
  const versions: GenerationTrialVersions = {};
  if (input.editorialRulesVersion !== undefined) {
    if (!isEditorialRulesVersion(input.editorialRulesVersion)) {
      return { ok: false, message: '不支持这次生成的动作/状态证据规则版本' };
    }
    versions.editorialRulesVersion = input.editorialRulesVersion;
  }
  if (input.cutFitVersion !== undefined) {
    if (!isCutFitVersion(input.cutFitVersion)) return { ok: false, message: '不支持这次生成的切点规则版本' };
    versions.cutFitVersion = input.cutFitVersion;
  }
  if (input.unifiedNarrationVersion !== undefined) {
    if (!isUnifiedNarrationVersion(input.unifiedNarrationVersion)) {
      return { ok: false, message: '不支持这次生成的整稿配音版本' };
    }
    versions.unifiedNarrationVersion = input.unifiedNarrationVersion;
  }
  return { ok: true, versions };
}

/** material-notes 的 02 选项是 actionEvidence: boolean；缺省/旧前端保持 false。 */
export function parseMaterialActionEvidence(value: unknown): { ok: true; actionEvidence?: true } | { ok: false; message: string } {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== 'boolean') return { ok: false, message: '动作/状态证据试验开关格式无效' };
  return value ? { ok: true, actionEvidence: true } : { ok: true };
}

/** 打开试验开关的新请求用不同的 requestKey，旧请求沿用旧键；仅新请求生效，不覆盖旧冻结。 */
export function generationRequestKey(baseKey: string, trialEnabled: boolean): string {
  return trialEnabled ? `${baseKey}:trial-rule` : baseKey;
}

/** 统一配音阶段失败/取消时，进度面板才出现显式回退按钮；不做任何自动回退。 */
export function showsNarrationFallbackAction(item: { phase: string; status: string }): boolean {
  return item.phase === '生成配音' && item.status === 'needs_attention';
}
