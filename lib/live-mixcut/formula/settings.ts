/** 浏览器与服务端共用的生成设置；保存设置不会启动制作。 */
import { parseFormulaProductionSettings, type FormulaProductionSettings } from './production-settings.ts';
import { parseFormulaTimingSettings, type FormulaTimingSettings } from './timing-settings.ts';
import { formulaScriptRequiresLineMatching, type FormulaScriptOrigin } from './script-contract.ts';
import {
  isViralPlatform, normalizeViralPlatforms, type ViralPlatform,
} from '../viral/platforms.ts';
export const FORMULA_MAX_OUTPUTS = 1_000;
export type FormulaBgmMode = 'none' | 'auto' | 'manual';
export interface FormulaSettings {
  selections: Array<{ key: string; copies: number }>;
  /** 缺少平台的新稿统一使用的平台；已有有效平台的旧稿保持自己的平台。 */
  platform?: ViralPlatform;
  bgm: { mode: FormulaBgmMode; trackIds: string[] };
  production: FormulaProductionSettings;
  timing?: FormulaTimingSettings;
}
export const FORMULA_DEFAULT_BGM: FormulaSettings['bgm'] = { mode: 'none', trackIds: [] };

/** 一条脚本在导入资料里写明的有效平台；缺失或不可识别时返回 null，绝不猜平台。 */
export function formulaScriptOwnPlatform(platform: string | null | undefined): ViralPlatform | null {
  return normalizeViralPlatforms(platform)[0] ?? null;
}

type ScriptPlatform = { platform?: string | null; requiresLineMatching?: boolean; origin?: FormulaScriptOrigin };

/** 旧公式表的非空历史值表示不限平台，不跟随同批新稿的统一选择。 */
function hasLegacyPlatform(script: ScriptPlatform): boolean {
  return !formulaScriptRequiresLineMatching(script) && Boolean(script.platform?.trim());
}

export function effectiveFormulaPlatform(
  script: ScriptPlatform,
  selected?: string | null,
): ViralPlatform | null {
  const own = formulaScriptOwnPlatform(script.platform);
  if (own || hasLegacyPlatform(script)) return own;
  return isViralPlatform(selected) ? selected : null;
}

/**
 * 旧六列表允许非空但未列入四个平台的历史值（例如格式验收的“本地验收”）。
 * 它们不进入自动配镜，继续按旧读法当作不限平台，不能被新稿必填平台检查误拦。
 */
export function formulaScriptPlatformReady(
  script: ScriptPlatform,
  selected?: string | null,
): boolean {
  return hasLegacyPlatform(script) || Boolean(effectiveFormulaPlatform(script, selected));
}

export function parseFormulaSettings(value: unknown, scriptKeys: readonly string[], previousLutId?: string | null): FormulaSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('生成设置格式不正确');
  const settings = value as Record<string, unknown>;
  if (Object.keys(settings).some(key => !['selections', 'platform', 'bgm', 'production', 'timing'].includes(key))) throw new Error('包含不支持的生成设置');
  if (!Array.isArray(settings.selections) || !settings.selections.length) throw new Error('请至少选择一条脚本');
  if (settings.selections.length > FORMULA_MAX_OUTPUTS) throw new Error('每批最多制作 1,000 条成片，请拆批');
  const keys = new Set(scriptKeys);
  const counts = new Map<string, number>();
  let total = 0;
  for (const entry of settings.selections) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).some(key => !['key', 'copies'].includes(key))
      || typeof entry.key !== 'string' || !keys.has(entry.key)) throw new Error('所选脚本不属于当前已确认资料，请重新选择');
    if (counts.has(entry.key)) throw new Error('同一脚本不能重复选择');
    if (!Number.isSafeInteger(entry.copies) || entry.copies < 1) throw new Error('每条脚本的份数须为正整数');
    total += entry.copies;
    if (total > FORMULA_MAX_OUTPUTS) throw new Error('每批最多制作 1,000 条成片，请减少份数或拆批');
    counts.set(entry.key, entry.copies);
  }
  const music = settings.bgm as Record<string, unknown> | undefined;
  if (!music || typeof music !== 'object' || Array.isArray(music) || Object.keys(music).some(key => !['mode', 'trackIds'].includes(key))
    || !['none', 'auto', 'manual'].includes(String(music.mode)) || !Array.isArray(music.trackIds)
    || music.trackIds.some(id => typeof id !== 'string' || !id || id.length > 200) || music.trackIds.length > 1_000) throw new Error('请选择有效的背景音乐方式');
  const trackIds = [...new Set(music.trackIds as string[])].sort();
  if (music.mode !== 'manual' && trackIds.length) throw new Error('仅手动选音乐时可以指定曲目');
  if (music.mode === 'manual' && !trackIds.length) throw new Error('请至少选择一首音乐，或改为不加音乐');
  const rawPlatform = settings.platform;
  if (rawPlatform !== undefined && rawPlatform !== null && rawPlatform !== '' && !isViralPlatform(rawPlatform)) {
    throw new Error('请选择有效的平台');
  }
  const platform = rawPlatform === undefined || rawPlatform === null || rawPlatform === '' ? undefined : rawPlatform;
  return { selections: scriptKeys.filter(key => counts.has(key)).map(key => ({ key, copies: counts.get(key)! })),
    ...(platform ? { platform } : {}),
    bgm: { mode: music.mode as FormulaBgmMode, trackIds }, production: parseFormulaProductionSettings(settings.production, previousLutId),
    timing: parseFormulaTimingSettings(settings.timing) };
}
