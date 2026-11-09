/**
 * 实拍混剪 v11：工单 04「爆文模板库」的追加迁移。
 *
 * 爆文模板的源表带「脚本编号」（如 J327），导入时要识别并让剪辑师按编号查找；
 * v10 的模板条目表只存了模板 ID 与文案字段，没有脚本编号列，因此这里只追加一列。
 * 新增列有默认值，已有库原地升级即可，不重建表、不改已合入的 v10。
 */
export const LIVE_MIXCUT_SCHEMA_V11_SQL = `
ALTER TABLE live_mixcut_viral_template_entries
  ADD COLUMN scriptCode TEXT NOT NULL DEFAULT '';
`;
