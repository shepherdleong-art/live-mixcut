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
import type { FormulaScriptRow } from './workbook.ts';

export interface FormulaAnalysisScope {
  /** null 表示不按编号收窄；分析入口固定为整批可用素材。 */
  codes: string[] | null;
  /** 范围是怎么来的：整批素材 / 全部脚本 / 选中脚本。 */
  basis: 'selected-scripts' | 'all-scripts' | 'all-materials';
}

/** 已保存的生成设置里选中的脚本键；还没保存过设置时为 null（界面上还没选脚本）。 */
function selectedScriptKeys(db: Database.Database, collectionId: string): string[] | null {
  const row = db.prepare('SELECT contentJson FROM live_mixcut_formula_settings WHERE collectionId=? ORDER BY revision DESC LIMIT 1')
    .get(collectionId) as { contentJson: string } | undefined;
  if (!row) return null;
  try {
    const content = JSON.parse(row.contentJson) as { selections?: unknown };
    if (!Array.isArray(content.selections)) return null;
    return content.selections.flatMap(item => {
      const key = (item as { key?: unknown } | null)?.key;
      return typeof key === 'string' ? [key] : [];
    });
  } catch { return null; }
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
  const selected = new Set(collection ? selectedScriptKeys(db, collection.id) ?? [] : []);
  const codes = new Set(rows.filter(row => selected.has(row.key)).flatMap(row => row.codes));
  if (codes.size) return { codes: [...codes], basis: 'selected-scripts' };
  const all = new Set(rows.flatMap(row => row.codes));
  return all.size ? { codes: [...all], basis: 'all-scripts' } : { codes: null, basis: 'all-materials' };
}
