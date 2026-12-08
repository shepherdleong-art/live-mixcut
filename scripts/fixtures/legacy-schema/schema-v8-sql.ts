/**
 * 实拍混剪 v8：一次「分析素材」的运行进度与所用服务。
 *
 * 追加两列，不动旧列：progressJson 记整理/画面/口播三个计数与失败摘要，
 * providersJson 冻结这次用的画面模型和原声识别服务。选中范围存在 inputJson 里。
 */
export const LIVE_MIXCUT_SCHEMA_V8_SQL = `
ALTER TABLE live_mixcut_formula_material_organize_runs ADD COLUMN progressJson TEXT NOT NULL DEFAULT '{}';
ALTER TABLE live_mixcut_formula_material_organize_runs ADD COLUMN providersJson TEXT NOT NULL DEFAULT '{}';
`;
