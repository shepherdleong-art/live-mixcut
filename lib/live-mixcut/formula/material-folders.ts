/**
 * 素材文件夹（用途分类）的稳定词表与公开查询类型。
 *
 * 这里是纯定义，客户端和服务端都可以安全导入。「全部素材」和「未分类」
 * 是查询入口，不是存储用途；实际可保存的只有下面七类。
 */
export const FORMULA_MATERIAL_FOLDERS = [
  { id: 'hook_opening', label: '钩子开头' },
  { id: 'pain_opening', label: '痛点开头' },
  { id: 'speech_opening', label: '口播开头' },
  { id: 'selling_process', label: '卖点过程验证' },
  { id: 'experience_process', label: '体验过程验证' },
  { id: 'promo_ending', label: '促销结尾' },
  { id: 'atmosphere_ending', label: '氛围结尾' },
] as const;

export type FormulaMaterialFolder = typeof FORMULA_MATERIAL_FOLDERS[number]['id'];
export type FormulaMaterialFolderQuery = 'all' | 'uncategorized' | FormulaMaterialFolder;

export const FORMULA_MATERIAL_FOLDER_IDS = FORMULA_MATERIAL_FOLDERS.map(folder => folder.id) as FormulaMaterialFolder[];
const FOLDER_ID_SET = new Set<string>(FORMULA_MATERIAL_FOLDER_IDS);

export function isFormulaMaterialFolder(value: unknown): value is FormulaMaterialFolder {
  return typeof value === 'string' && FOLDER_ID_SET.has(value);
}

export function formulaMaterialFolderLabel(folder: FormulaMaterialFolderQuery): string {
  if (folder === 'all') return '全部素材';
  if (folder === 'uncategorized') return '未分类';
  return FORMULA_MATERIAL_FOLDERS.find(item => item.id === folder)?.label ?? folder;
}

export function normalizeFormulaMaterialFolder(value: string | null | undefined): FormulaMaterialFolderQuery {
  if (!value) return 'all';
  if (value === 'all' || value === 'uncategorized' || isFormulaMaterialFolder(value)) return value;
  throw new Error('素材文件夹无效');
}

/** 用途集合按词表顺序保存和展示，任何输入重复都先去重。 */
export function normalizeFormulaMaterialFolders(values: readonly unknown[]): FormulaMaterialFolder[] {
  if (values.some(value => !isFormulaMaterialFolder(value))) throw new Error('素材文件夹包含未知用途');
  const selected = new Set(values as FormulaMaterialFolder[]);
  return FORMULA_MATERIAL_FOLDER_IDS.filter(folder => selected.has(folder));
}

export interface FormulaMaterialFolderCounts {
  all: number;
  uncategorized: number;
  folders: Record<FormulaMaterialFolder, number>;
}

export interface FormulaMaterialFolderQueryResult<T> {
  folder: FormulaMaterialFolderQuery;
  query: string;
  total: number;
  counts: FormulaMaterialFolderCounts;
  items: T[];
}

/**
 * 用途字段的统一写入／撤销契约。服务端用 expectedRevision 保护同字段，
 * 客户端保留本次会话的前后值；新增其他字段时应沿用同样的字段级版本与
 * 受影响素材边界，不能用整份素材或整库快照回滚。
 */
export interface FormulaMaterialFolderWriteIntent {
  assetId: string;
  folders: FormulaMaterialFolder[];
  expectedRevision: number;
}

export interface FormulaMaterialFolderWriteChange {
  assetId: string;
  beforeFolders: FormulaMaterialFolder[];
  beforeRevision: number;
  folders: FormulaMaterialFolder[];
  foldersRevision: number;
  changed: boolean;
}

export interface FormulaMaterialFolderBatchResult {
  items: FormulaMaterialFolderWriteChange[];
}

export interface FormulaMaterialFolderUndoChange {
  assetId: string;
  beforeFolders: FormulaMaterialFolder[];
  afterFolders: FormulaMaterialFolder[];
  expectedRevision: number;
}

export interface FormulaMaterialFolderUndoResult {
  items: Array<{
    assetId: string;
    folders: FormulaMaterialFolder[];
    foldersRevision: number;
    changed: boolean;
  }>;
}
