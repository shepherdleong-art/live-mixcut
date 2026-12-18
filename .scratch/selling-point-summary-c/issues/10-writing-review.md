Status: ready-for-agent
Execution: claimed
Blocked by: 09

# 按选题写稿，自动进入审脚本表并保护人工修改

[实施规格](../spec.md) · [流程说明](../全流程说明.md) · [正式剪辑保护](../editor-regression.md)

把 09 保存的计划接入现有正式写稿、审稿和确认路径。按 ADR 0011 复用首稿与局部修补。保留文风和节奏，提升每条稿件对真实使用场景与购买顾虑的解释。保留旧稿兼容入口及现有写稿试验，避免同一用户输入同时跑两套计划。

优先检查 lib/live-mixcut/viral/ 下的 copywriter.ts、copy-plan.ts、copy-run.ts、copy-check.ts、confirm.ts、review-edit.ts，WriteScriptPanel.tsx、FormulaScriptReviewPanel.tsx、FormulaImportPanel.tsx。根据当前分支核对实际位置，原型只用来理解用户操作。

## 验收

- [ ] 点击「AI 写脚本」才提交计划及已选事实快照。请求实际包含指定场景、痛点、购买理由、镜头依据、声音方式和模板。人群推测不会冒充真实顾客经历，平铺规格、仅替换称呼或虚构效果有具体提示。
- [ ] 同一模板和床头置物分别生成三种针对性文案，能回答不同问题，不能只改开头称呼。允许原模板非痛点开场。沿用口播台词、原声、字数、重合度和既有黄标／硬性检查，不增加串行全文重写。
- [ ] 写稿显示逐条状态和整体进度，完成后当前批次自动打开审脚本表；部分成功可先审成功稿，只重试失败项。全失败、取消与切批不丢稿、不跳错页面、不会重复计费。
- [ ] 左侧按序号和首句勾选，右侧读改连续全文和标题，展开可追溯本稿选题依据。单条重写可撤销；返回改策划不覆盖手改稿，整批覆盖前明确范围，失败保留旧稿。不得在审脚本表塞入时间轴和逐句换镜。
- [ ] 保留追加、历史脚本、外部稿与手动脚本路径。勾选、份数、修订和换行在返回或重启后按既有保存语义恢复。空正文、冲突、保存失败不误送生成。

在 scripts/ 下优先扩展 viral-copy-single-pass.test.ts、viral-copywriter.test.ts、viral-review-confirm.test.ts、live-mixcut-script-review-edit.playwright.test.mjs 和写稿中断场景。记录命令、使用的隔离数据和未覆盖范围。

## Comments
