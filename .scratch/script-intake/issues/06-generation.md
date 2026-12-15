Status: ready-for-agent
Execution: claimed
Blocked by: 03

# 06 无编号成稿进入逐句配镜，保留旧稿指定镜头

依据 [功能规格](../spec.md)。

先用混合批次做最小生成实验。检查 `lib/live-mixcut/formula/` 下 `script-readiness.ts` 对空 codes 的阻断、`generation.ts` 的 matchingScripts、`analysis-scope.ts` 的素材范围、`line-matching.ts` 与 `components/live-mixcut/formula/FormulaGenerationSettings.tsx`。对齐界面、服务端检查、冻结请求和后台执行。按稿区分已指定镜头与生成时自动配镜。

有有效平台就沿用，没有时在生成设置统一选择，不猜平台，不覆盖旧稿已有平台。仅传正文作为朗读和字幕文本来源。用可复现的配镜模型和合格素材测试实际交接。

## 验收条件

- [ ] 同批勾选旧公式稿和两字段新稿，旧稿仍遵守人工编号顺序，新稿实际进入逐句配镜，未选稿不参与。平台限制生效。
- [ ] 有合格素材时能产生有效配镜结果。无候选、原指定素材失效、匹配失败沿用已有缺口或重试提示，不伪造编号，不放松旧检查。
- [ ] 正文已含标题前缀时原句保留。用独有标记验证标题、钩子、反馈和生成口令没有额外进入朗读与字幕。

## Comments
