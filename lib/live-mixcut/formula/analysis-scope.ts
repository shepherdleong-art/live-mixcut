/**
 * 「分析素材」和「生成前检查」各自的范围。
 *
 * 分析入口从票 05 起默认覆盖当前素材池中所有可用、非预览原片：没有脚本、
 * 没有旧编号、没被公式引用也照样补齐资料。生成前检查仍按这次要生成的
 * 脚本用到的编号收窄，不会因为分析范围变宽就多看别的脚本文案。
 */
import type Database from 'better-sqlite3';
import { getFormulaCollection } from './collection-store.ts';
import { readFormulaInputs } from './import-store.ts';
import { readFormulaMaterialView } from './material-view.ts';
import type { FormulaScriptRow } from './workbook.ts';
import { formulaScriptRequiresLineMatching } from './script-contract.ts';
import { effectiveFormulaPlatform } from './settings.ts';
import { isViralPlatformUsable, type ViralPlatform } from '../viral/platforms.ts';

export interface FormulaAnalysisScope {
  /** null 表示不按编号收窄；分析入口固定为整批可用素材。 */
  codes: string[] | null;
  /** 范围是怎么来的：整批素材 / 全部脚本 / 选中脚本。 */
  basis: 'selected-scripts' | 'all-scripts' | 'all-materials';
}

/** 已保存的生成设置里选中的脚本键与统一平台；还没保存过设置时为 null（界面上还没选脚本）。 */
function selectedScriptSettings(db: Database.Database, collectionId: string): { keys: string[]; platform: string | null } | null {
  const row = db.prepare('SELECT contentJson FROM live_mixcut_formula_settings WHERE collectionId=? ORDER BY revision DESC LIMIT 1')
    .get(collectionId) as { contentJson: string } | undefined;
  if (!row) return null;
  try {
    const content = JSON.parse(row.contentJson) as { selections?: unknown; platform?: unknown };
    if (!Array.isArray(content.selections)) return null;
    const keys = content.selections.flatMap(item => {
      const key = (item as { key?: unknown } | null)?.key;
      return typeof key === 'string' ? [key] : [];
    });
    return { keys, platform: typeof content.platform === 'string' ? content.platform : null };
  } catch { return null; }
}

function platformCandidateCodes(db: Database.Database, projectId: string, batchId: string,
  platforms: readonly ViralPlatform[]): string[] {
  if (!platforms.length) return [];
  const codes = new Set<string>();
  for (const item of readFormulaMaterialView(db, projectId, batchId).items) {
    if (!item.available || item.disabled) continue;
    for (const source of item.sources) {
      if (!source.logicalCode || !source.available || source.excluded) continue;
      if (platforms.some(platform => isViralPlatformUsable(source.platforms, platform))) codes.add(source.logicalCode);
    }
  }
  return [...codes];
}

/**
 * 「分析素材」的默认范围：整批素材。界面再按 available/excluded 过滤；
 * 已分析、已归类的结果按缓存复用，不影响这里仍列出全部可补资料的原片。
 */
export function readFormulaAnalysisScope(): FormulaAnalysisScope {
  return { codes: null, basis: 'all-materials' };
}

/** 分析入口不按编号收窄；保留函数是为了调用方统一判断。 */
export function inFormulaAnalysisScope(): boolean {
  return true;
}

/**
 * 生成前检查的范围：这次要生成的脚本用到的编号。选中脚本、全部脚本、
 * 整批素材依次退回；formulaMaterialAnalysisGap 只在有脚本引用时算缺口。
 */
export function readFormulaScriptScope(db: Database.Database, projectId: string, batchId: string,
  scripts?: readonly FormulaScriptRow[]): FormulaAnalysisScope {
  const collection = getFormulaCollection(db, projectId, batchId);
  const rows = scripts ?? (readFormulaInputs(db, projectId, batchId).scripts?.rows ?? [])
    .filter((row): row is FormulaScriptRow => 'scriptNumber' in row);
  const selectedSettings = collection ? selectedScriptSettings(db, collection.id) : null;
  const selected = new Set(selectedSettings?.keys ?? []);
  const selectedRows = selected.size ? rows.filter(row => selected.has(row.key)) : rows;
  const autoRows = selectedRows.filter(row => formulaScriptRequiresLineMatching(row));
  const codes = new Set(selectedRows.filter(row => !formulaScriptRequiresLineMatching(row)).flatMap(row => row.codes));
  if (autoRows.length) {
    const platforms = [...new Set(autoRows.flatMap(row => {
      const platform = effectiveFormulaPlatform(row, selectedSettings?.platform ?? null);
      return platform ? [platform] : [];
    }))];
    // 自动配镜只看这个平台真正可用的候选池；缺平台时不猜，保持整批范围等界面选择。
    if (platforms.length !== autoRows.length) return { codes: null, basis: 'all-materials' };
    for (const code of platformCandidateCodes(db, projectId, batchId, platforms)) codes.add(code);
  }
  if (codes.size || autoRows.length) return { codes: [...codes], basis: selected.size ? 'selected-scripts' : 'all-scripts' };
  return { codes: null, basis: 'all-materials' };
}
