Status: ready-for-agent
Execution: resolved
Blocked by: none

# 01 区分成稿与已有编号公式的脚本

依据 [功能规格](../spec.md)。

定义两种入口共用的成稿结构，覆盖保存、重开和生成时的读取。先用一篇无编号成稿与一篇指定镜头的旧稿写最小测试，再决定具体字段与存储方式。

重点读 `lib/live-mixcut/formula/{workbook,workbook-fields,script-rows,script-review}.ts`、`docs/adr/0003*` 的 2026-12-10 修订。保留原六字段校验。区分录入来源与是否需要自动配镜，不要靠整批文件名判定单条稿件。首次保存给新稿分配稳定标识和批次内不冲突的序号。旧数据缺新字段也应可读。

## 验收条件

- [x] 标题、正文只检验非空和既有安全限制，首尾空白与段落原样保留，换行符统一为 LF。空白判断不可回写清洗后的文本。
- [x] 新稿允许暂缺平台、镜头数、时长及编号公式。旧稿指定编号和旧表校验行为保持，AI 写稿入口不变。
- [x] 同名稿可分别编辑，改标题不改变稿件标识。用测试展示三种来源可同时读取，缺标题的历史稿可按首句显示。

## Comments

### 2026-12-15 工单 01 实现与验证

- 契约：`lib/live-mixcut/formula/script-contract.ts` 定义逐稿 `origin`、`requiresLineMatching`、`scriptId`、可选独立 `title`、`displayTitle` 与序号分配；`workbook.ts`/`script-rows.ts` 统一新旧行结构，`FormulaScriptInput` 保留原六字段校验与编辑记录。
- 保存、重开与改稿：`import-store.ts` 新增成稿会话保存和标题/正文独立编辑；首次保存分配 `manuscript:<uuid>` 稳定标识及批次内不冲突序号，修订确认后标识、序号和另一篇同名稿保持不变；旧数据缺少新字段时由读取层补齐默认契约。
- 生成读取：`generation.ts` 的 `matchingScripts` 改为按单稿 `requiresLineMatching` 决定是否进入逐句配镜，旧冻结请求才回退到历史 AI 会话识别；AI 确认通过元数据保留逐行来源与独立标题，生成脚本快照读取独立标题，不把标题拼入正文。

测试命令与结果：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-contract.test.ts scripts/live-mixcut-workbook.test.ts scripts/live-mixcut-workbook-mapping.test.ts scripts/live-mixcut-import.test.ts scripts/live-mixcut-script-editing.test.ts scripts/live-mixcut-script-review.test.ts scripts/live-mixcut-script-readiness.test.ts scripts/live-mixcut-script-rewrite.test.ts scripts/live-mixcut-automatic-detail-shots.test.ts scripts/live-mixcut-generation.test.ts scripts/live-mixcut-input-revision.test.ts scripts/viral-review-confirm.test.ts scripts/live-mixcut-script-selection.test.ts scripts/live-mixcut-script-line-align.test.ts scripts/live-mixcut-script-line-shots.test.ts scripts/live-mixcut-material-readiness.test.ts scripts/live-mixcut-replacement.test.ts scripts/live-mixcut-security.test.ts`
  结果：`18/18 通过`。
- `npm run typecheck`
  结果：退出码 0，`tsc --noEmit` 无错误。

关键证据：

- 空白与段落：`live-mixcut-script-contract.test.ts` 验证 `title` 首尾空白、正文首尾空白/空段/制表符保留，`CRLF`/`CR` 仅统一为 LF；纯空白、控制字符、超过 65,536 字被拒绝，空白判断使用规范化副本而不回写清洗值。
- 新稿暂缺字段与旧稿兼容：保存后读取到 `platform`/`shotCount`/`targetDurationSec`/`formula` 为 `undefined`、`codes=[]`；旧六列解析仍要求平台、正整数镜头数、大于零时长与完整公式，缺平台行继续产生“平台和脚本文案不能为空”；剥离新增字段的历史预览重开后得到 `scriptId=key`、`origin=formula_table`、`requiresLineMatching=false`、`displayTitle=旧稿第一句。`。
- 标识与同名稿：两篇同名成稿首次保存得到互异 `manuscript:<uuid>` 和序号 `1`/`2`；仅改第一篇标题后其标识、序号和正文不变，第二篇内容不变；再改第一篇正文并确认修订，关闭重开仍保持一致；同批再次保存新稿得到序号 `2` 且不冲突。
- 三种来源：混合 `formula_table`、`ai_script`、`manuscript` 行同时规范化读取；生成匹配保留旧稿 `codes=['G1','P1']`，仅对 AI 与无编号成稿移除旧 `codes` 以进入自动配镜。真实 AI 写稿确认与修订回归验证 `origin='ai_script'`、`requiresLineMatching=true`、`title='标题'` 及原六列工作簿流程不变。

未决问题（范围外）：

- 相邻既有 `scripts/live-mixcut-script-handoff.test.ts` 独立复跑两次均在未由本工单修改的 AI 配镜阶段第 409 行失败（`xhsFilm` 为 `undefined`）；未越过工单修改该链路，也不将其计入本工单通过项。
