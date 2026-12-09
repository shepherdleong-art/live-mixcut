/**
 * 实拍混剪 v12（任务 05 预留版本）：给卖点表补一列「卖点原文（中性事实句）」。
 *
 * 规格第 6 节的文案检查要区分三样东西：
 * - `factText`：规范化后的中性事实句（完整保留数字、部位、型号/颜色限定），写文案时数字和说法只能对照它；
 * - `detail`：整理后的详解（2～4 句）；
 * - `evidence`：详情页原文逐字引用。
 * v10 建表时只留了后两列，这里只追加一列，历史表结构不动。
 */
export const LIVE_MIXCUT_SCHEMA_V12_SQL = `
ALTER TABLE live_mixcut_viral_selling_points ADD COLUMN factText TEXT NOT NULL DEFAULT '';
`;
