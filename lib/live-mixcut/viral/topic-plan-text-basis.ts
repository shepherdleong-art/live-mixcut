/**
 * 选题计划「是否已有可用文字事实依据」的纯规则（无 Node/数据库/模型依赖）。
 *
 * 单独放在此文件，供浏览器端 `topic-planning-model` 与服务端 `topic-plan` / `topic-write` 共用，
 * 避免客户端仅为这一判断而引入服务端依赖（如 tiling → sharp）。
 * 仅文字写稿要求至少主卖点（或任一已选事实）带可引用的原文/事实句/说明；
 * 只有标题、没有事实文字，或已选事实为空时不足以立题，写稿入口必须明确拦截。
 */
export interface ViralTopicTextBasisPlan {
  primaryPointId?: string | null;
  selectedFacts?: ReadonlyArray<{ factId: string; factText?: string; evidenceQuote?: string; detail?: string }>;
}

export function viralTopicPlanHasTextBasis(plan: ViralTopicTextBasisPlan): boolean {
  const facts = plan.selectedFacts ?? [];
  if (!facts.length) return false;
  const primary = facts.find(fact => fact.factId === plan.primaryPointId) ?? facts[0];
  if (!primary) return false;
  return [primary.factText, primary.evidenceQuote, primary.detail]
    .some(value => typeof value === 'string' && value.trim().length > 0);
}
