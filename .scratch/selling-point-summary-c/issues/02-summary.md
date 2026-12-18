Status: ready-for-agent
Execution: resolved
Blocked by: 01

# 跨批归纳核心卖点并保留事实依据

[实施规格](../spec.md) · [交互基线](../prototype.md)

在事实核验后完成跨组归纳，保存产品概括、主题、可见画面要求、事实引用和仅资料分类。组 ID 与版本绑定，保留可单独勾选的事实、限定和证据位置，不能只存展示字符串。先确定旧版本只读回退、失败续跑和脚本快照兼容的数据方案。

优先检查 `lib/live-mixcut/viral/{selling-point-rules,extract-model,selling-points}.ts、lib/db.ts 及现有迁移入口`。文件位置用于导航，实施前核对当前分支。

## 验收

- [x] 在首次生产改动前提取当前分支基线，按[完整剪辑回归清单](../editor-regression.md)记录版本、原工作区状态、隔离夹具、既有功能可用性和测试证据。若有原有失败，记录复现条件。基线交 12 复测。
- [x] 产品概括、核心卖点、事实和可见画面要求能被分开读取。产品事实保留版本及证据；后续的人群假设、痛点和文案不能反写为商品事实。

- [x] 超过 25 条事实、同一理由在不同提取批次出现时，跨批归为一个标题；保留全部依据，无重复或失联引用。
- [x] XC2A 的加高软包与肩颈承托归到同一主题，波浪床头不重复列。不同款排骨架、搭配床头柜、数字冲突不串用。数量不写死。
- [x] 模型漏项、越界、截断或中断时可恢复。未成功前旧版仍可用，旧库无摘要可正常浏览，无自动付费重提。
- [x] 仅勾选原部分资料时升级后不隐式全选。摘要不产生未核验的数字、功效或型号。

回归重点为 scripts/viral-selling-points.test.ts。优先扩展现有夹具，记录新增测试、命令、结论及未覆盖项。

## Comments

2026-12-18 实施完成（impl-t02，分支 `summary-c/t02`）。提交：`4e504a1` 领取（Execution claimed）；`9a547c5` 改前基线（仅 docs/verification，早于任何生产代码改动）；`7bebd94` 实现与测试；随后本次文档/工单证据提交。**未推送远程、未建 PR、未部署。**

### 改前基线

- 落点：[baseline.md](../../../docs/verification/selling-point-summary-c/baseline.md)、`docs/verification/selling-point-summary-c/baseline/`（原始日志与失败截图）。以 `4e504a1` 为起点（`integration/selling-point-summary-c = a52d823`，祖先检查退出 0）；Windows 10 19045、Node v22.22.3、npm 10.9.8、git 2.53.0；worktree 以 gitignore 目录联接补齐主仓库 `node_modules`、`packaging/{node_modules,runtime}`；单测用 `os.tmpdir()/live-mixcut-test-*` 独立数据根（删除 `LIVE_MIXCUT_DATA_ROOT`），Playwright 自建临时数据根 + 127.0.0.1 固定响应假模型；未访问真实库/用户素材/收费模型。
- 基线真实结果：`build:desktop` 退出 0；`npm run build` 先因缺忽略依赖失败、目录联接补齐后退出 0（92.9 s）；`viral-selling-points.test.ts` PASS；下游三套单测 PASS；schema 两套 PASS；schema 生成校验通过。**既有失败**：`npm run lint` 76 problems（32 errors、44 warnings）；`viral-selling-points.playwright.test.mjs` 在 1426×900 对「生成脚本」`toBeInViewport({ratio:1})` 失败（实际 0.5625，脚本原 342 行）。R01–R15 逐项登记于 baseline.md；本轮未执行编辑器/导出实操的条目明确标「未验证」，交 12 按清单首尾同输入复测。

### 实现与接口（不建第二套体系）

- 事实仍是每版本 `live_mixcut_viral_selling_points` 行（独立 `checked`/`factText`/`limitsJson`/`evidence`，`ViralSellingPointView` 新增暴露 `evidenceRefs` 页码+切片，旧记录按 `pageIndexes` 兜底）。只有 `selling-points.ts` 写事实行（提取插入、勾选更新）；人群/痛点/文案无写回接口。
- 摘要只写入该版本既有 `reportJson.summary`（**不新增表/列，不改 `schema-v1-sql.ts`**，ADR 0012 收敛与单文件备份不受影响），`version: "viral-selling-point-summary/1"`，含 `productSummary`、`themes[{id,ordinal,title,detail,kind:'core'|'info_only',factIds[],visibleRequirements[{id,text,factIds[]}]}]`、`generatedAt`、`model`。主题/要求 ID 为版本内 UUID；`factIds` 指向本版本已保存事实；旧库无摘要 `summary = null` 只读浏览，读取不写库不调模型。
- 新模块 `lib/live-mixcut/viral/selling-point-summary.ts`：类型、模型草稿宽容归一化、确定性校验、UUID 物化、已存摘要严格回读。`selling-points.ts`：提取/续提在整理后执行全局归纳（模型可选 `summarize` 能力，生产适配器始终提供；旧替身无此方法保持 summary null）；新增 `summarizeSellingPointLibrary()` 显式给已有版本补/换摘要（只改 reportJson.summary，不重提/不动勾选/证据，失败不改库）；导出 `checkedSellingPointFacts`、`checkedSellingPointThemes`、`sellingPointWriteContext`、`listSellingPointVisibleRequirements` 供 03/04/08。`extract-model.ts` 新增纯文本 `summarize_product_selling_points`（仅发送组编号/简短标题/事实编号/限定，不带图片、不复送事实长文；沿用模型一致性检查）。详见 [implementation.md](../../../docs/verification/selling-point-summary-c/implementation.md)。
- 校验：组编号必须全覆盖且仅一次（漏项/越界/重复引用拒绝）；核心主题须有可见要求、仅资料不得有；标题/详解/要求/概括中的数字（完整 token）、材质/认证/功效/绝对化词、型号必须在本主题已核验事实原文/限定中可找到；同主题同单位多个不同数字时必须并列写清适用条件或全不写。失败带具体 issue 反馈重试至多 3 次，仍失败不发布新版本；截断/鉴权等终止错误一次失败；取消中止在飞请求并保留断点；显式 `resume` 复用页面/批次检查点恢复。**仅部分事实已勾选时，补摘要/升级不改 `checked`；`sellingPointWriteContext` 只返回已勾选事实与全部事实均已勾选的主题，部分勾选主题整组不返回，存在未勾选事实时 `productSummary` 为 null**，未勾选同组内容不会被摘要带回。

### 改后验证（代码提交 `7bebd94`，日志在 docs/verification/selling-point-summary-c/after/）

- `npm run typecheck` 退出 0（4.4 s）；改动 4 个 TS 文件 `npx eslint` 退出 0（空输出）；`npm run build:desktop` 退出 0（1.7 s）；`build-lean-schema-sql.ts --check` 退出 0「精简结构已是最新」。
- `node scripts/live-mixcut-port/run-tests.mjs scripts/viral-selling-points.test.ts` → PASS 1/1，22 s；新增测试 19–22 全部通过且原有用例未删弱。
  - 19：30 条事实按 15+15 两批整理后仅 1 次全局归纳（输入 30 组标题/事实编号/限定，无图）；保存 `summary` 5 主题、3 条可见要求；30 条事实引用全覆盖、无重复/失联；「加高软包+肩颈承托+靠背高度资料」同主题，「波浪床头」只列一主题并保留两处引用；两款排骨架文本/限定（147 mm 11 根 / 100 mm 15 根）分别保留；XC1B-A 搭配床头柜为独立 `info_only` 且不并入床架；事实 `evidenceRefs`、勾选、限定保留；调用数精确 9。
  - 20：取消 1/4 事实后摘要/事实保留；写稿上下文 3 条事实、排除部分勾选主题、`productSummary=null`、序列化不含未勾选内容、返回副本不可反写；旧库删 summary 后 `null` 可浏览且 0 模型调用/0 写库；补摘要失败不改库/勾选；显式补摘要只发 1 次归纳、不重提、仍为 3/4 勾选、`pointMeta` 保留；第二版摘要主题 UUID 与旧版不同、旧版本摘要/勾选回看不变。
  - 21：漏项、未知 G99 越界、未核验数字（20 年）、未核验功效（抑菌）、未核验型号（XC9Z）各带反馈 3 次后 failed、草案不发布、旧版完整；消息含具体 issue；`output_truncated` 1 次即失败；摘要中 `cancelSellingPointExtraction` → cancelled 保留断点；显式续提不重看图（extract 0 次）只重做整理+归纳并发布新版、旧版可回看；数字冲突 104 cm/108 cm 只写一个被拒、并列写清后通过且两套限定分别保留。
  - 22：真实适配器 summarize 请求 `imageParts=0`，只带 `id/title/factIds/limits`、无事实长文；别名响应归一化通过；组编号映射到已保存事实；共 3 次调用。
- 下游/兼容：`viral-comparisons.test.ts`、`viral-copy-plan.test.ts`、`viral-copy-run.test.ts` PASS 3/3（7/1/16 s）；`live-mixcut-schema-compaction.test.ts`、`live-mixcut-schema-backup.test.ts` PASS 2/2（7/1 s）。`npm run build` 退出 0（85.7 s）。`viral-comparisons.playwright.test.mjs` PASS（19.5 s，真实构建+假模型覆盖 summarize）。`viral-selling-points.playwright.test.mjs` 仍退出 1（18.6 s），停在基线的同一「生成脚本」视口断言（因夹具 +9 行现为 351 行，ratio 0.5625），其前初始提取/重新提取含 summarize 均走通；属既有失败，未冒充通过。全仓 `npm run lint` 仍为 76 problems（32 errors、44 warnings），与基线一致；改动文件 eslint 0。

### 已知风险 / 未覆盖

- 真实模型语义质量未在线验收（全部固定模型响应、未调用收费模型）：同义归并、仅资料判定、可见要求是否可拍依赖生产提示词与真实模型；确定性校验保证覆盖/引用/原文有据/冲突处理，不能判语义相似度。留给 12/用户真实合规样本验收。
- 每次成功提取（含 ≤25 条单批）在适配器支持时多一次纯文本归纳调用；未做「单批并入原整理请求」的省调用优化。
- 同主题同单位数字冲突规则偏保守（不同测量同单位也须并列或全不写），可能增加模型重试；提示词与反馈已说明。
- UI 展示/筛选/定位不在本工单（06/07）；现有 `SellingPointPanel` 未改为摘要展示，仍按原事实列表显示。R01–R15 的改后逐项实操、原生桌面/导出/备份还原全流程交 12 复测。
