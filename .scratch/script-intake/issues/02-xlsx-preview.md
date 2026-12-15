Status: ready-for-agent
Execution: claimed
Blocked by: 01

# 02 识别两列并提供无副作用的 XLSX 预览

依据 [功能规格](../spec.md)。

复用 `lib/live-mixcut/formula/workbook-budget.ts` 的压缩包检查与 `workbook.ts` 的 ExcelJS 读取能力。对照 `app/api/live-mixcut/batches/[id]/formula/imports/`，增加只读预览及手选工作表、表头行和两列的能力。提供前端需要的样例、原行号、错误与计数，不把未选列作为成稿字段。解析器测试参考 `scripts/live-mixcut-workbook*.test.ts`。

比较精确列名和规范化别名匹配，记录正确、错选、需人工选择的次数。只清理表头。所选列出现计算公式或错误值要明确定位，不取缓存值替代原稿。

## 验收条件

- [ ] 样表仅匹配「40条抖音脚本」B、C 列。无关页、重复的无关列名或无关列公式不导致导入失败。
- [ ] 交换列、表头移至第 3 行、使用别名可正确识别。两页均匹配、两列都像正文或无法匹配时均可人工指定，禁止两字段指向同列或越界。
- [ ] 空行跳过，单项缺失定位原行，不错配后续稿件。预览、换列或取消后，批次修订和待确认草稿均不变。

## Comments
