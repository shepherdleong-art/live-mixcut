/**
 * 素材文件夹（用途分类）的稳定词表与公开查询类型。
 *
 * 这里是纯定义，客户端和服务端都可以安全导入。「全部素材」和「未分类」
 * 是查询入口，不是存储用途；实际可保存的只有下面八类。
 */
export const FORMULA_MATERIAL_FOLDERS = [
  { id: 'hook_opening', label: '钩子开头', description: '开头用来抓住注意力的强冲突、反差或悬念画面' },
  { id: 'pain_opening', label: '痛点开头', description: '开头直接呈现用户痛点、麻烦或不满意场景' },
  { id: 'speech_opening', label: '口播开头', description: '开头有人对镜头说话，适合用口播抓住注意力' },
  { id: 'atmosphere_opening', label: '氛围开头', description: '适合开场的整体外观、空间氛围、人物状态或产品就位画面；不要求强冲突、痛点或卖点验证' },
  { id: 'selling_process', label: '卖点过程验证', description: '演示产品功能、材质、效果或使用过程的卖点画面' },
  { id: 'experience_process', label: '体验过程验证', description: '人物实际体验、试坐、试用产品并给出真实反应的过程' },
  { id: 'promo_ending', label: '促销结尾', description: '适合放在结尾的促销、价格、优惠或行动号召画面' },
  { id: 'atmosphere_ending', label: '氛围结尾', description: '适合放在结尾的氛围、收束或品牌感画面' },
] as const;

/**
 * 用途词表与归类提示的独立版本。词表或提示结构变化时递增；旧版本的
 * assigned/empty/unknown 不再算完成，显式分析时按已有观察重新判断。
 */
export const FORMULA_MATERIAL_FOLDER_METHOD = 'folders/2';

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

/** 模型提示词和界面共用的固定用途说明；不是查询入口。 */
export function formulaMaterialFolderPrompt(): string {
  return FORMULA_MATERIAL_FOLDERS.map(folder => `- ${folder.id}（${folder.label}）：${folder.description}`).join('\n');
}

export type FormulaMaterialFolderClassificationStatus =
  | 'assigned'
  | 'empty'
  | 'unknown'
  | 'invalid'
  | 'failed'
  /** 只用于视图：人工用途（包括明确清空）优先，AI 不再覆盖。 */
  | 'manual';

export interface FormulaMaterialFolderClassificationView {
  status: FormulaMaterialFolderClassificationStatus;
  /** 保存的用途；只有 assigned 非空。 */
  folders: FormulaMaterialFolder[];
  /** 词表外或格式错误里被丢弃的原值；排查用。 */
  rejected: string[];
  reason: string | null;
  /** 这次归类使用的词表/提示版本；旧版本在显式分析时会重新判断。 */
  method: string;
  source: 'vision' | 'cached_observation';
  analysisId: string | null;
  provider: { id: string; name: string; model: string } | null;
  updatedAt: string;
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
