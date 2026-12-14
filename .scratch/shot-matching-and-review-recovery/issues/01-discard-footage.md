Status: ready-for-agent
Execution: resolved

# 01 废片标记与恢复

## What to build

剪辑师在「素材状态」直接剔除用不上的原片，恢复时接回已经完成的整理工作。

## Acceptance criteria

- [x] 待处理、就绪和全部素材卡片都可标为废片；支持批量标记待处理素材，无法整段使用或缺少分析的素材同样可选。批量保存明确告知成功范围。
- [x] 复用本批次停用记录，旧停用素材可在废片清单恢复。标记与恢复按原片作用于关联绑定，不删除源文件，不改用途文件夹；恢复后保留分析和人工有效片段。
- [x] 保存后同步更新待处理计数、补分析范围、写稿和剪辑候选。用一个含废片的批次生成，主镜头、替代和补镜均不会使用废片。
- [x] 若已指定素材编号还有合格原片，仍可使用该编号；若已无合格原片，列出受影响脚本和编号。已锁定输入时从素材页直接进入下一轮修改，旧成片可读回。

## Comments

- 2026-12-10 实现：`live_mixcut_formula_disabled_materials` 仍是唯一真相（按 assetId 生效），新增事务版 `setFormulaMaterialDisabledBatch`（`lib/live-mixcut/formula/material-bindings.ts`），API `PATCH .../formula/materials` 增加 `action:'set-usage-batch'`：共用 `expectedRevision`、全成或全败、只 bump 一次 revision、逐项返回 `changed`；单条写入走同一原语。旧的「本批次已停用」入口保留可读，文案统一为「废片 / 恢复使用」。
- 2026-12-10 入口：素材状态面板四区（待处理 / 就绪 / 已标废片 / 全部）卡片都有「标为废片」或「恢复使用」，批量选择用 `canMarkDiscarded` 而不是 `canUseFullClip`，所以暂时无法分析、无法整段使用的素材也能勾选；保存提示写明成功 N 条与已跳过条目名。`FormulaMaterialReadinessPanel.tsx`、`use-material-usage.ts`、`FormulaVideoImportPanel.tsx`、`WriteScriptPanel.tsx` 同步。
- 2026-12-10 传播：修掉定声音的判断池/补镜替代池在脚本平台为空时回落到 `item.sources[0]`、绕过停用的漏洞（`formula/pipeline-v2.ts` 抽出 `usableMaterialSource`）；写稿清单、逐句配镜、自动替代、补镜、分析范围、待处理/就绪计数都只计可用项。测试 `live-mixcut-material-readiness.test.ts`、`live-mixcut-script-readiness.test.ts`：停用后统计即时变化，生成侧主镜头/替代/补镜都不取废片，恢复后 `note.analysis.description` 与人工有效片段 `400000–2800000` 原样读回；全源停用时缺口为 `kind:'disabled'`、`affectedScripts=1`，同编号补一份合格原片后缺口消失。
- 2026-12-10 锁定输入：素材状态页常驻锁定提示与「修改下一轮输入」，复用 `POST .../formula/input-revisions`（`beginFormulaInputRevision`），旧版本与导出记录仍可查看；`live-mixcut-input-revision.test.ts` 覆盖。
- 证据：`node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-material-readiness.test.ts scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-material-bulk-undo.test.ts scripts/live-mixcut-input-revision.test.ts scripts/viral-copy-run.test.ts` 全部通过；`npx tsc --noEmit` 通过。
- 未做：批量是整批全成或全败（只要有一条素材只剩预览代理，整批不保存并列出文件名），界面据此提示。
