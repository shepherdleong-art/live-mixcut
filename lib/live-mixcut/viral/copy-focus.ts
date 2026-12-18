import type { ViralCopySellingPoint, ViralCopyTemplateInput } from './copywriter.ts';
import type { ViralMaterialItem } from './material-catalog.ts';
import { isViralPlatformUsable, type ViralPlatform } from './platforms.ts';
import { tokenizeViralTemplateMatch } from './templates.ts';

/** 将卖点的对照结果限定到写作使用的平台和素材版本。 */
export function copyPointsForPlatform(points: readonly ViralCopySellingPoint[],
  materials: readonly ViralMaterialItem[], platform: ViralPlatform): ViralCopySellingPoint[] {
  const usableCodes = new Set(materials.filter(item =>
    !item.voiceOver && item.missing.length === 0 && isViralPlatformUsable(item.platforms, platform))
    .map(item => item.logicalCode));
  return points.map(point => ({
    ...point,
    // 旧快照只有全平台的布尔值。它能证明缺镜头，不能证明当前平台有镜头。
    hasFootage: point.materialCodes
      ? (point.materialCodes.length
        ? point.materialCodes.some(code => usableCodes.has(code))
        // 空数组 + 显式 null 表示确定性对照尚不确定（待对照/待确认），不能冒充缺镜；旧数据仍是 false。
        : point.hasFootage === null || point.hasFootage === undefined ? null : false)
      : point.hasFootage === false ? false : null,
  }));
}

/** 同批先覆盖不同卖点，同样少用时按模板内容与卖点的相关度挑选。 */
export function assignViralCopyFocus(points: readonly ViralCopySellingPoint[],
  template: ViralCopyTemplateInput, uses: Map<string, number>): string | undefined {
  const eligible = points.filter(point => point.hasFootage !== false && Boolean(point.title.trim()));
  const matchingFootage = eligible.filter(point => point.hasFootage === true);
  const candidates = matchingFootage.length ? matchingFootage : eligible;
  const templateTokens = tokenizeViralTemplateMatch(`${template.title} ${template.refText}`);
  const ranked = candidates.map(point => {
    const titleTokens = tokenizeViralTemplateMatch(point.title);
    const factTokens = tokenizeViralTemplateMatch(point.factText ?? '');
    const hits = (tokens: Set<string>) => [...tokens].filter(token => templateTokens.has(token)).length;
    return { id: point.id, used: uses.get(point.id) ?? 0, score: hits(titleTokens) * 3 + hits(factTokens) };
  }).sort((left, right) => left.used - right.used || right.score - left.score);
  const selected = ranked[0];
  if (!selected) return undefined;
  uses.set(selected.id, selected.used + 1);
  return selected.id;
}
