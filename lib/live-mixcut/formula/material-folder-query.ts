import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { assertFormulaBatch } from './collection-store.ts';
import {
  FORMULA_MATERIAL_FOLDERS,
  normalizeFormulaMaterialFolder,
  type FormulaMaterialFolderCounts,
  type FormulaMaterialFolderQuery,
  type FormulaMaterialFolderQueryResult,
} from './material-folders.ts';
import { readFormulaMaterialView, type FormulaMaterialViewItem } from './material-view.ts';

export interface FormulaMaterialFolderSearch {
  folder?: string | null;
  query?: string | null;
}

function normalizedSearch(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKC').toLocaleLowerCase('zh-CN').trim();
}

function matchesSearch(item: FormulaMaterialViewItem, query: string): boolean {
  if (!query) return true;
  const haystacks = [item.description, ...item.sources.map(source => source.sourceName)];
  return haystacks.some(value => normalizedSearch(value).includes(query));
}

/**
 * 按当前文件夹返回完整结果集与全量计数。计数遍历整个资料集合，不依赖
 * 当前查询命中了多少卡片，也不依赖界面已渲染多少项。
 */
export function queryFormulaMaterialFolders(
  db: Database.Database,
  projectId: string,
  batchId: string,
  search: FormulaMaterialFolderSearch = {},
): FormulaMaterialFolderQueryResult<FormulaMaterialViewItem> {
  assertFormulaBatch(db, projectId, batchId);
  let folder: FormulaMaterialFolderQuery;
  try {
    folder = normalizeFormulaMaterialFolder(search.folder);
  } catch {
    throw new BatchDomainError('invalid_input', '素材文件夹无效');
  }
  const query = (search.query ?? '').trim();
  const view = readFormulaMaterialView(db, projectId, batchId);
  const counts: FormulaMaterialFolderCounts = {
    all: view.items.length,
    uncategorized: view.items.filter(item => item.folders.length === 0).length,
    folders: Object.fromEntries(FORMULA_MATERIAL_FOLDERS.map(({ id }) =>
      [id, view.items.filter(item => item.folders.includes(id)).length])) as FormulaMaterialFolderCounts['folders'],
  };
  const needle = normalizedSearch(query);
  const inFolder = view.items.filter(item => folder === 'all'
    || (folder === 'uncategorized' ? item.folders.length === 0 : item.folders.includes(folder)));
  const items = inFolder.filter(item => matchesSearch(item, needle));
  return { folder, query, total: items.length, counts, items };
}

export interface FormulaMaterialFolderView {
  assetId: string;
  folders: FormulaMaterialViewItem['folders'];
  foldersRevision: number;
  foldersOrigin: FormulaMaterialViewItem['foldersOrigin'];
  editable: boolean;
}

/** 保存后返回同一条统一资料，客户端能用服务端确认值更新乐观界面。 */
export function readFormulaMaterialFolderItem(
  db: Database.Database,
  projectId: string,
  batchId: string,
  assetId: string,
): FormulaMaterialFolderView {
  const view = readFormulaMaterialView(db, projectId, batchId);
  const item = view.items.find(entry => entry.assetId === assetId);
  if (!item) throw new BatchDomainError('not_found', '素材不在当前资料集合中');
  return {
    assetId: item.assetId,
    folders: item.folders,
    foldersRevision: item.foldersRevision,
    foldersOrigin: item.foldersOrigin,
    editable: view.editable,
  };
}
