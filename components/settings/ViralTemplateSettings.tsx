'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * 设置页「爆文模板库」：导入爆文模板表（xlsx）、看导入报告与版本、按类目筛选/搜索、
 * 停用或启用单条模板。界面只调用本应用的 /api/viral-templates/**，运行时不读 creative studio。
 */

interface ImportIssue { code: string; message: string }

interface ImportReport {
  sheetName: string;
  sheetCounts: Record<string, number>;
  mergedCategorySheets: boolean;
  totalRows: number;
  usableRows: number;
  unusableRows: number;
  needsCheckRows: number;
  statusCounts: { usable: number; unusable: number; needs_check: number };
  issues: ImportIssue[];
}

interface LibraryView {
  id: string;
  revision: number;
  sourceFilename: string;
  sourceFingerprint: string;
  importedAt: string;
  report: ImportReport;
}

interface VersionSummary {
  id: string;
  revision: number;
  sourceFilename: string;
  importedAt: string;
  totalRows: number;
  usableRows: number;
  disabledRows: number;
  current: boolean;
}

interface Overview {
  library: LibraryView | null;
  counts: { total: number; usable: number; unusable: number; needsCheck: number; disabled: number };
  categories: Array<{ category: string; count: number }>;
  versions: VersionSummary[];
}

interface TemplateEntry {
  id: string;
  libraryId: string;
  sourceRow: number;
  sourceTemplateId: string;
  scriptCode: string;
  category: string;
  subCategory: string;
  name: string;
  title: string;
  refText: string;
  structureText: string;
  structureSummary: string;
  status: 'usable' | 'unusable' | 'needs_check';
  statusReason: string;
  disabled: boolean;
  contentFingerprint: string;
}

interface EntryList {
  libraryId: string | null;
  entries: TemplateEntry[];
  total: number;
  page: number;
  pageSize: number;
}

const PAGE_SIZE = 20;

const STATUS_META: Record<TemplateEntry['status'], { label: string; className: string }> = {
  usable: { label: '可用', className: 'bg-ok/10 text-ok' },
  unusable: { label: '不可用', className: 'bg-fail/10 text-fail' },
  needs_check: { label: '待检查', className: 'bg-warn/10 text-warn' },
};

function formatTime(value: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string') {
    return (body as { message: string }).message;
  }
  return fallback;
}

export default function ViralTemplateSettings() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [entries, setEntries] = useState<TemplateEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyEntryId, setBusyEntryId] = useState('');
  const [message, setMessage] = useState('');
  const [report, setReport] = useState<ImportReport | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const response = await fetch('/api/viral-templates', { cache: 'no-store' });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorMessage(body, '读取爆文模板库失败'));
      setOverview(body as Overview);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadEntries = useCallback(async (params: { page: number; category: string; status: string; q: string }) => {
    setListLoading(true);
    try {
      const search = new URLSearchParams();
      search.set('page', String(params.page));
      search.set('pageSize', String(PAGE_SIZE));
      if (params.category) search.set('category', params.category);
      if (params.status !== 'all') search.set('status', params.status);
      if (params.q) search.set('q', params.q);
      const response = await fetch(`/api/viral-templates/entries?${search.toString()}`, { cache: 'no-store' });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorMessage(body, '读取模板列表失败'));
      const result = body as EntryList;
      setEntries(result.entries);
      setTotal(result.total);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setListLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadOverview(), 0);
    return () => window.clearTimeout(timer);
  }, [loadOverview]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadEntries({ page, category, status, q: query }), 0);
    return () => window.clearTimeout(timer);
  }, [loadEntries, page, category, status, query]);

  const importFile = async (file: File) => {
    setUploading(true);
    setMessage('');
    try {
      const response = await fetch(`/api/viral-templates?filename=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        body: file,
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorMessage(body, '模板表导入失败'));
      const result = body as { revision: number; report: ImportReport };
      setReport(result.report);
      setMessage(`已导入第 ${result.revision} 版，共 ${result.report.totalRows} 条`);
      setCategory('');
      setStatus('all');
      setSearchInput('');
      setQuery('');
      setPage(1);
      await loadOverview();
      await loadEntries({ page: 1, category: '', status: 'all', q: '' });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
    }
  };

  const toggleEntry = async (entry: TemplateEntry) => {
    setBusyEntryId(entry.id);
    setMessage('');
    try {
      const response = await fetch(`/api/viral-templates/entries/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ disabled: !entry.disabled }),
      });
      const body: unknown = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorMessage(body, entry.disabled ? '启用模板失败' : '停用模板失败'));
      const updated = (body as { entry: TemplateEntry }).entry;
      setEntries((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      await loadOverview();
      setMessage(updated.disabled ? `已停用「${updated.name || updated.sourceTemplateId}」` : `已启用「${updated.name || updated.sourceTemplateId}」`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyEntryId('');
    }
  };

  const submitSearch = () => {
    setPage(1);
    setQuery(searchInput.trim());
  };

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const library = overview?.library ?? null;
  const counts = overview?.counts;

  return (
    <section className="space-y-4" aria-label="爆文模板库">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.01em]">爆文模板库</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            导入爆文模板表（xlsx），按类目查看、搜索和停用模板。AI 写脚本时只从可用且未停用的模板里按品类自动挑。
          </p>
        </div>
      </div>

      {message && (
        <p className="rounded-xl bg-surface-subtle px-4 py-2 text-sm text-ink-secondary" role="status">
          {message}
        </p>
      )}

      <div className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold">导入模板表</p>
            <p className="mt-1 text-xs text-ink-tertiary">
              识别列：脚本编号、类目、子类目、模板名称、标题、参考文案、结构拆解、结构摘要（支持「子类」「名称」「文案」等别名）。
              每次导入生成新版本，旧版本与已写好的脚本不受影响。
            </p>
          </div>
          <label className={`btn-secondary btn-sm cursor-pointer ${uploading ? 'opacity-45' : ''}`}>
            {uploading ? '正在导入…' : '选择模板表（xlsx）'}
            <input
              type="file"
              accept=".xlsx"
              className="sr-only"
              data-testid="viral-template-import-input"
              aria-label="选择爆文模板表"
              disabled={uploading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void importFile(file);
              }}
            />
          </label>
        </div>

        {report && (
          <div className="mt-4 rounded-[14px] bg-surface-subtle p-4" data-testid="viral-template-report">
            <p className="text-sm font-semibold">上次导入报告</p>
            <p className="mt-1 text-sm text-ink-secondary" data-testid="viral-template-report-counts">
              共 {report.totalRows} 行：可用 {report.usableRows} 条，不可用 {report.unusableRows} 条，待检查 {report.needsCheckRows} 条
            </p>
            {report.mergedCategorySheets && (
              <p className="mt-1 text-xs text-warn">未找到「全部模板」主表，已合并分类表并按模板 ID 去重。</p>
            )}
            {report.issues.length > 0 && (
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-ink-secondary">
                  查看 {report.issues.length} 条导入说明
                </summary>
                <ul className="mt-2 space-y-1 text-xs text-ink-secondary">
                  {report.issues.map((issue, index) => (
                    <li key={`${issue.code}-${index}`}>{issue.message}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>

      {loading && <div className="card p-8 text-center text-sm text-ink-tertiary">正在加载爆文模板库…</div>}

      {!loading && !library && (
        <div className="card p-8 text-center" data-testid="viral-template-empty">
          <p className="text-sm text-ink-secondary">还没有导入爆文模板表。选择上面那份 xlsx 就能开始。</p>
        </div>
      )}

      {library && counts && (
        <>
          <div className="card p-5" data-testid="viral-template-library">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold">当前版本 v{library.revision}</p>
              <p className="text-xs text-ink-tertiary">导入时间：{formatTime(library.importedAt)}</p>
            </div>
            <p className="mt-1 break-all text-xs text-ink-tertiary">来源文件：{library.sourceFilename}</p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <span className="rounded-full bg-surface-subtle px-2.5 py-1">共 {counts.total} 条</span>
              <span className="rounded-full bg-ok/10 px-2.5 py-1 text-ok">可用 {counts.usable}</span>
              <span className="rounded-full bg-fail/10 px-2.5 py-1 text-fail">不可用 {counts.unusable}</span>
              <span className="rounded-full bg-warn/10 px-2.5 py-1 text-warn">待检查 {counts.needsCheck}</span>
              <span className="rounded-full bg-surface-subtle px-2.5 py-1 text-ink-secondary">已停用 {counts.disabled}</span>
            </div>
            {overview.versions.length > 1 && (
              <details className="mt-3">
                <summary className="cursor-pointer text-xs text-ink-secondary">
                  版本历史（共 {overview.versions.length} 版，当前 v{library.revision}）
                </summary>
                <ul className="mt-2 space-y-1 text-xs text-ink-secondary">
                  {overview.versions.map((version) => (
                    <li key={version.id}>
                      v{version.revision} · {version.totalRows} 条（可用 {version.usableRows}，已停用 {version.disabledRows}）
                      {' · '}{formatTime(version.importedAt)}
                      {version.current ? ' · 当前版本' : ''}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          <div className="card p-5">
            <div className="flex flex-wrap items-end gap-3">
              <label className="block">
                <span className="label">类目</span>
                <select
                  className="input-field"
                  data-testid="viral-template-category"
                  aria-label="按类目筛选"
                  value={category}
                  onChange={(event) => { setCategory(event.target.value); setPage(1); }}
                >
                  <option value="">全部类目</option>
                  {overview.categories.map((item) => (
                    <option key={item.category} value={item.category}>
                      {item.category || '未分类'}（{item.count}）
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="label">状态</span>
                <select
                  className="input-field"
                  aria-label="按状态筛选"
                  value={status}
                  onChange={(event) => { setStatus(event.target.value); setPage(1); }}
                >
                  <option value="all">全部状态</option>
                  <option value="usable">可用</option>
                  <option value="unusable">不可用</option>
                  <option value="needs_check">待检查</option>
                </select>
              </label>
              <form
                className="flex items-end gap-2"
                onSubmit={(event) => { event.preventDefault(); submitSearch(); }}
              >
                <label className="block">
                  <span className="label">搜索</span>
                  <input
                    type="search"
                    className="input-field w-64"
                    placeholder="编号、名称、标题或文案"
                    aria-label="搜索模板"
                    data-testid="viral-template-search"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                  />
                </label>
                <button type="submit" className="btn-secondary btn-sm">搜索</button>
              </form>
            </div>

            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm" data-testid="viral-template-list">
                <thead className="text-xs text-ink-tertiary">
                  <tr>
                    <th className="py-2 pr-3 font-medium">编号</th>
                    <th className="py-2 pr-3 font-medium">类目</th>
                    <th className="py-2 pr-3 font-medium">模板</th>
                    <th className="py-2 pr-3 font-medium">状态</th>
                    <th className="py-2 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => {
                    const meta = STATUS_META[entry.status];
                    return (
                      <tr
                        key={entry.id}
                        className="border-t border-hairline align-top"
                        data-testid="viral-template-row"
                        data-entry-id={entry.id}
                        data-disabled={entry.disabled ? '1' : '0'}
                      >
                        <td className="py-3 pr-3 text-xs text-ink-secondary">
                          {entry.scriptCode || entry.sourceTemplateId || '—'}
                        </td>
                        <td className="py-3 pr-3 text-xs text-ink-secondary">
                          <span className="block">{entry.category || '未分类'}</span>
                          {entry.subCategory && <span className="block text-ink-tertiary">{entry.subCategory}</span>}
                        </td>
                        <td className="py-3 pr-3">
                          <span className="font-medium">{entry.name || entry.title || '（未命名模板）'}</span>
                          {entry.title && entry.title !== entry.name && (
                            <span className="mt-0.5 block text-xs text-ink-tertiary">{entry.title}</span>
                          )}
                          <details className="mt-1">
                            <summary className="cursor-pointer text-xs text-ink-tertiary">参考文案</summary>
                            <p className="mt-1 max-w-2xl whitespace-pre-wrap text-xs leading-5 text-ink-secondary">
                              {entry.refText || '（空）'}
                            </p>
                          </details>
                        </td>
                        <td className="py-3 pr-3 text-xs">
                          <span className={`inline-block rounded-full px-2 py-0.5 ${meta.className}`}>{meta.label}</span>
                          {entry.disabled && (
                            <span className="ml-1 inline-block rounded-full bg-surface-subtle px-2 py-0.5 text-ink-secondary">已停用</span>
                          )}
                          {entry.statusReason && (
                            <span className="mt-1 block text-ink-tertiary">{entry.statusReason}</span>
                          )}
                        </td>
                        <td className="py-3 text-right">
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            aria-label={`${entry.disabled ? '启用' : '停用'} ${entry.name || entry.sourceTemplateId}`}
                            disabled={busyEntryId === entry.id}
                            onClick={() => void toggleEntry(entry)}
                          >
                            {busyEntryId === entry.id ? '处理中…' : entry.disabled ? '启用' : '停用'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {entries.length === 0 && (
              <p className="py-8 text-center text-sm text-ink-tertiary">
                {listLoading ? '正在加载模板…' : '没有符合筛选条件的模板。'}
              </p>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary">
              <span data-testid="viral-template-total">共 {total} 条，第 {page} / {pageCount} 页</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={page <= 1 || listLoading}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className="btn-secondary btn-sm"
                  disabled={page >= pageCount || listLoading}
                  onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
                >
                  下一页
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
