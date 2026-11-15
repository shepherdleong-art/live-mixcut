/**
 * 素材用途的位置偏好：开头用途集合、结尾用途集合和共用的位置适配排序。
 *
 * 纯定义，不读数据库、不调模型、不碰文件。配镜（首镜、最后一行）和排时间
 * （结尾镜头）都从这里取同一套语义，避免两处各自演化。
 *
 * 用途是软偏好：只在够贴、平台可用且满足同片不重复、开场全批不重复、查重等
 * 硬条件的候选之间改变先后；没有匹配时不硬配，仍走原有放宽链和兜底。
 */
import { type FormulaMaterialFolder } from './material-folders.ts';

export type FormulaMaterialPlacement = 'opening' | 'ending';

/** 开头用途：钩子、痛点、口播和氛围开头。 */
export const FORMULA_OPENING_FOLDERS = [
  'hook_opening',
  'pain_opening',
  'speech_opening',
  'atmosphere_opening',
] as const satisfies readonly FormulaMaterialFolder[];

/** 结尾用途：促销结尾和氛围结尾。 */
export const FORMULA_ENDING_FOLDERS = [
  'promo_ending',
  'atmosphere_ending',
] as const satisfies readonly FormulaMaterialFolder[];

const OPENING_FOLDERS: ReadonlySet<FormulaMaterialFolder> = new Set(FORMULA_OPENING_FOLDERS);
const ENDING_FOLDERS: ReadonlySet<FormulaMaterialFolder> = new Set(FORMULA_ENDING_FOLDERS);

export interface FormulaPlacementFacts {
  folders?: readonly FormulaMaterialFolder[] | null;
  /** 全景展示仍是结尾适配事实，但排在结尾用途之后。 */
  wide?: boolean;
  /** 全景体验同上。 */
  wideExperience?: boolean;
}

/** 这组用途是否适合放在指定位置。 */
export function hasFormulaPlacement(
  folders: readonly FormulaMaterialFolder[] | null | undefined,
  placement: FormulaMaterialPlacement,
): boolean {
  if (!folders?.length) return false;
  const table = placement === 'opening' ? OPENING_FOLDERS : ENDING_FOLDERS;
  return folders.some(folder => table.has(folder));
}

/**
 * 位置适配层级，数字越小越优先：
 * - 0：具有该位置的用途；
 * - 1：结尾位置的全景展示；
 * - 2：结尾位置的全景体验；
 * - 3：其余素材。
 *
 * 开头位置只有 0 和 3；全景只在结尾表达适配性。这个排序不改变任何贴合分、
 * 使用次数或重合度计数。
 */
export function formulaPlacementTier(facts: FormulaPlacementFacts, placement: FormulaMaterialPlacement): number {
  if (hasFormulaPlacement(facts.folders, placement)) return 0;
  if (placement === 'ending') {
    if (facts.wide) return 1;
    if (facts.wideExperience) return 2;
  }
  return 3;
}

/** 按位置层级稳定排序；同层保持调用方原来的顺序。 */
export function orderByFormulaPlacement<T>(
  items: readonly T[],
  placement: FormulaMaterialPlacement,
  factsOf: (item: T) => FormulaPlacementFacts,
): T[] {
  return items
    .map((item, index) => ({ item, index, tier: formulaPlacementTier(factsOf(item), placement) }))
    .sort((left, right) => left.tier - right.tier || left.index - right.index)
    .map(entry => entry.item);
}
