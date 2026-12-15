Status: ready-for-agent
Execution: resolved
Blocked by: 01

# 02 识别两列并提供无副作用的 XLSX 预览

依据 [功能规格](../spec.md)。

复用 `lib/live-mixcut/formula/workbook-budget.ts` 的压缩包检查与 `workbook.ts` 的 ExcelJS 读取能力。对照 `app/api/live-mixcut/batches/[id]/formula/imports/`，增加只读预览及手选工作表、表头行和两列的能力。提供前端需要的样例、原行号、错误与计数，不把未选列作为成稿字段。解析器测试参考 `scripts/live-mixcut-workbook*.test.ts`。

比较精确列名和规范化别名匹配，记录正确、错选、需人工选择的次数。只清理表头。所选列出现计算公式或错误值要明确定位，不取缓存值替代原稿。

## 验收条件

- [x] 样表仅匹配「40条抖音脚本」B、C 列。无关页、重复的无关列名或无关列公式不导致导入失败。
- [x] 交换列、表头移至第 3 行、使用别名可正确识别。两页均匹配、两列都像正文或无法匹配时均可人工指定，禁止两字段指向同列或越界。
- [x] 空行跳过，单项缺失定位原行，不错配后续稿件。预览、换列或取消后，批次修订和待确认草稿均不变。

## Comments

### 2026-12-15 工单 02 实现与验证

- 实现：`lib/live-mixcut/formula/script-intake-preview.ts` 增加无状态纯解析器，复用 `workbook-budget.ts` 与 ExcelJS；`app/api/live-mixcut/batches/[id]/formula/script-intake/preview/route.ts` 提供只读 `POST` 预览，沿用 `projectId` 归属校验、受限正文读取与 `no-store` 路由约定，不创建会话或写入批次。
- 识别：扫描每个工作表前 20 行，表头仅做 NFKC 与两端清理，精确别名集合为标题「标题、视频标题、发布标题」、文案「文案、脚本文案、口播文案、正文」；不按最长列猜测。跨页或同页只剩一个明确配对才自动预览，多候选/无匹配返回工作表、可选表头行、列范围与原始样例供手选。结果以 `matchCounts` 区分字段级的 `exact`、`normalized`、`manual`，候选也各自携带匹配类型。
- 样例实测（P 盘 XM1A 样表，仅只读、未提交文件和正文）：唯一自动匹配「40条抖音脚本」第 1 行表头，「视频标题」B 列、「脚本文案」C 列，`importableRows=40`，异常/缺项/公式/错误均为 0，`candidates=1`，前三条原行号为 2、3、4；另外两页未参与。
- 匹配策略对照（同一批 8 组自动识别场景：精确/别名、需清理表头、多页同匹配、双正文列、空行缺项、无关公式、同页双正文、原始别名）：字面别名不清理表头时 4 组正确、0 组错选、4 组需人工；规范化别名 5 组正确、0 组错选、3 组需人工（两页同匹配、两列都像正文、同页「文案」与「口播文案」）；多候选/无匹配均未被猜测。字段计数断言覆盖 `exact=2`、`normalized=2`、`manual=2`。
- 行提取：空行跳过；缺标题、缺文案分别返回工作表、列、原行号、字段与稳定 `code`，不移动后续样例行号；只保留标题/正文原始空白与段落，仅将 CRLF/CR 统一为 LF。仅检查所选两列的数据单元格：公式和错误值分别定位到单元格/字段并计入 `formulaCells`、`errorCells`，不读取缓存结果；无关页、无关列、重复的无关表头及公式缓存不触发失败或泄漏。手选拒绝同列、越界、超出前 20 行、非整数及不存在的工作表。
- 无副作用：路由测试在隔离 SQLite 批次中先有 1 份已确认成稿、1 份待确认草稿和 revision=1，再依次执行自动预览、人工选列、换列、同列/越界/参数不全/坏文件/错误项目请求。全部调用后 `revision`、已确认 `scripts`、`drafts` 与 `materials` 深度相等，路由仅导出 `POST`；取消无需服务端会话，因此不留可恢复草稿。

测试命令与结果：

- `node scripts/live-mixcut-port/run-tests.mjs scripts/live-mixcut-script-intake-preview.test.ts scripts/live-mixcut-script-intake-preview-api.test.ts scripts/live-mixcut-workbook.test.ts scripts/live-mixcut-workbook-mapping.test.ts scripts/live-mixcut-script-contract.test.ts`
  结果：`5/5 通过`。
- `npm run typecheck`
  结果：退出码 0，`tsc --noEmit` 无错误。
- `node ..\..\..\..\node_modules\eslint\bin\eslint.js "lib/live-mixcut/formula/script-intake-preview.ts" "app/api/live-mixcut/batches/[id]/formula/script-intake/preview/route.ts" "scripts/live-mixcut-script-intake-preview.test.ts" "scripts/live-mixcut-script-intake-preview-api.test.ts"`
  结果：退出码 0，无告警。

范围说明：本单未实现工单 03 的追加持久化或工单 04 的 UI；自动测试不依赖也不提交真实样表内容。
