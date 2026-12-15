Status: ready-for-agent
Execution: claimed
Blocked by: 03

# 05 贯通标题搜索、改稿和重新打开

依据 [功能规格](../spec.md)。

检查 `lib/live-mixcut/formula/script-review.ts`、`script-rewrite.ts`、`app/api/live-mixcut/batches/[id]/formula/script-rewrite/route.ts` 及 `components/live-mixcut/formula/FormulaScriptReviewPanel.tsx`。贯穿类型、接口、保存和显示。处理切换页签时尚未保存的选择，不静默丢失用户修改。

## 验收条件

- [ ] 列表优先显示独立标题，旧稿回退正文首句。序号、标题、正文均能检索。两条同名稿可独立选中和修改。
- [ ] 保存标题或正文后重开仍一致。仅改标题不改变正文、已有镜头和配音依据。正文修改遵守相应稿件的配镜策略。
- [ ] 分别通过 Excel 和批量窗口录入同一篇，审稿全文、换行和标题一致。旧六列表改稿、AI 稿审阅回归通过。

## Comments
