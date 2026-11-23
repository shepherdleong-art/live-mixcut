import type { ViralCopySellingPoint, ViralCopyTemplateInput } from './copywriter.ts';
import { tokenizeViralTemplateMatch } from './templates.ts';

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
