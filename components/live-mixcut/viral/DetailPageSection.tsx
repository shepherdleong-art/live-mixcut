'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

interface DetailImageView {
  id: string; sourceName: string; width: number; height: number; contentFingerprint: string;
  sortOrder: number; createdAt: string; url: string;
}
interface DetailPagesView { images: DetailImageView[]; sourceFingerprint: string }

async function read<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作失败，请重试');
  return body;
}

/** 详情页导入：任务级（projectId），换批次看到同一份，按导入顺序读。 */
export default function DetailPageSection({ projectId, readOnly, onChanged, resultVersion, action, children }: {
  projectId: string; readOnly: boolean; onChanged: (fingerprint: string) => void;
  resultVersion?: number;
  action: ReactNode;
  children: ReactNode;
}) {
  const [view, setView] = useState<DetailPagesView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [failures, setFailures] = useState<Array<{ name: string; message: string }>>([]);
  const [previewImage, setPreviewImage] = useState<DetailImageView | null>(null);
  const previewRef = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    const dialog = previewRef.current;
    if (!dialog) return;
    if (previewImage && !dialog.open) dialog.showModal();
    else if (!previewImage && dialog.open) dialog.close();
  }, [previewImage]);
  const controllerRef = useRef<AbortController | null>(null);
  const url = `/api/live-mixcut/viral/detail-pages?projectId=${encodeURIComponent(projectId)}`;
  const announceChanged = (fingerprint: string) => {
    onChanged(fingerprint);
    window.dispatchEvent(new CustomEvent('live-mixcut:detail-pages-changed', { detail: { projectId } }));
  };

  useEffect(() => {
    const controller = new AbortController();
    void fetch(url, { cache: 'no-store', signal: controller.signal }).then(read<DetailPagesView>).then(next => {
      if (controller.signal.aborted) return;
      setView(next);
      onChanged(next.sourceFingerprint);
    }).catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取详情页失败'); });
    return () => controller.abort();
  }, [url, onChanged]);

  async function upload(files: File[]) {
    if (!files.length || busy || readOnly) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true); setError(''); setMessage(''); setFailures([]);
    try {
      const data = new FormData();
      for (const file of files) data.append('files', file, file.name);
      const result = await read<DetailPagesView & {
        receipts: Array<{ index: number; reused?: boolean }>;
        errors: Array<{ index: number; message: string }>;
      }>(await fetch(url, { method: 'POST', body: data, signal: controller.signal }));
      setView(result);
      announceChanged(result.sourceFingerprint);
      const reused = result.receipts.filter(receipt => receipt.reused).length;
      const imported = result.receipts.length - reused;
      setMessage(`本次导入 ${imported} 张${reused ? `，复用 ${reused} 张` : ''}，当前共 ${result.images.length} 张`);
      setFailures(result.errors.map(item => ({ name: files[item.index]?.name ?? `第 ${item.index + 1} 张`, message: item.message })));
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      controllerRef.current = null;
      setBusy(false);
    }
  }

  async function remove(image: DetailImageView) {
    if (busy || readOnly) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const next = await read<DetailPagesView>(await fetch(`${url}&imageId=${encodeURIComponent(image.id)}`, { method: 'DELETE' }));
      setView(next);
      announceChanged(next.sourceFingerprint);
      setMessage(`已删除「${image.sourceName}」`);
    } catch (err) { setError(err instanceof Error ? err.message : '删除失败'); }
    finally { setBusy(false); }
  }

  /** 调整读取顺序：只保存排列，不读图、不触发任何模型调用。 */
  async function move(image: DetailImageView, delta: -1 | 1) {
    if (!view || busy || readOnly) return;
    const index = view.images.findIndex(item => item.id === image.id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= view.images.length) return;
    setBusy(true); setError(''); setMessage('');
    const order = [...view.images];
    const [moved] = order.splice(index, 1);
    order.splice(target, 0, moved);
    try {
      const next = await read<DetailPagesView>(await fetch(url, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reorder', imageIds: order.map(item => item.id) }),
      }));
      setView(next);
      announceChanged(next.sourceFingerprint);
      setMessage('已调整详情页顺序，后续提取会按新顺序读取。');
    } catch (err) { setError(err instanceof Error ? err.message : '排序保存失败'); await loadView().catch(() => {}); }
    finally { setBusy(false); }
  }
  async function loadView() {
    const next = await read<DetailPagesView>(await fetch(url, { cache: 'no-store' }));
    setView(next);
    return next;
  }

  return <section aria-label="详情页" className="card space-y-3 p-4">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold text-ink">详情页</h2>
        <p className="mt-1 text-sm text-ink-secondary">可按顺序导入多张商品长图，同一任务的各批次共用。</p>
      </div>
      <fieldset disabled={busy} className="flex flex-wrap items-center gap-2">
        <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink focus-within:ring-2 focus-within:ring-accent ${busy || readOnly ? 'opacity-50' : 'hover:bg-surface-subtle'}`}>
          <span>{view?.images.length ? '继续导入详情页图片' : '选择详情页图片'}</span>
          <input type="file" multiple accept=".jpg,.jpeg,.png,.webp" aria-label="选择详情页图片" className="sr-only"
            disabled={busy || readOnly}
            onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
        </label>
        {action}
      </fieldset>
    </div>
    {children}
    {busy && <p role="status" className="text-sm text-ink-secondary">正在处理详情页…</p>}
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
    {failures.length > 0 && <ul className="max-h-32 space-y-1 overflow-auto text-sm text-fail">
      {failures.map((item, index) => <li key={index}>{item.name}：{item.message}</li>)}
    </ul>}
    {view?.images.length ? <details key={resultVersion ?? 'new'} open={!resultVersion}>
      <summary className="w-fit cursor-pointer text-sm text-ink-secondary">已导入的详情页（{view.images.length} 张）</summary>
      <ol className="mt-2 space-y-2">
      {view.images.map(image => <li key={image.id} className="flex items-start gap-3 rounded-lg border border-hairline bg-surface p-2">
        <span className="w-6 shrink-0 pt-1 text-center text-xs text-ink-tertiary">{image.sortOrder + 1}</span>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image.url} alt={`详情页 ${image.sortOrder + 1}`} className="h-24 w-24 shrink-0 rounded object-cover object-top" loading="lazy" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-ink" title={image.sourceName}>{image.sourceName}</p>
          <p className="text-xs text-ink-secondary">{image.width} × {image.height} 像素 · 内容指纹 {image.contentFingerprint.slice(0, 8)}</p>
          <p className="mt-1 text-xs text-ink-tertiary">按顺序读取；长图会自动切片。</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          <button type="button" className="btn-secondary" disabled={busy || readOnly || image.sortOrder === 0}
            aria-label={`上移 ${image.sourceName}`} title="上移一位，改变读取顺序"
            onClick={() => void move(image, -1)}>上移</button>
          <button type="button" className="btn-secondary" disabled={busy || readOnly || image.sortOrder === view.images.length - 1}
            aria-label={`下移 ${image.sourceName}`} title="下移一位，改变读取顺序"
            onClick={() => void move(image, 1)}>下移</button>
          <button type="button" className="btn-secondary" onClick={() => setPreviewImage(image)}
            aria-label={`查看 ${image.sourceName}`} title="查看详情页大图">查看</button>
          <button type="button" className="btn-secondary" disabled={busy || readOnly} onClick={() => void remove(image)}>删除</button>
        </div>
      </li>)}
      </ol>
    </details> : <p className="text-sm text-ink-secondary">支持 JPG、PNG、WebP，每张最多 32 MiB。导入后点「提取卖点」开始读图。</p>}
    <dialog ref={previewRef} aria-label="详情页预览" onClose={() => setPreviewImage(null)}
      className="m-auto max-h-[92vh] max-w-[92vw] overflow-hidden rounded-xl border border-hairline bg-surface p-4 text-ink shadow-xl backdrop:bg-black/50">
      {previewImage && <div className="flex max-h-[86vh] flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-sm font-medium" title={previewImage.sourceName}>{previewImage.sourceName}</p>
          <button type="button" className="btn-secondary shrink-0" onClick={() => setPreviewImage(null)}
            aria-label="关闭详情页预览">关闭</button>
        </div>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={previewImage.url} alt={`详情页预览 ${previewImage.sourceName}`}
          className="mx-auto min-h-0 max-h-[74vh] max-w-full object-contain" />
        <p className="text-xs text-ink-secondary">第 {previewImage.sortOrder + 1} 张 · {previewImage.width} × {previewImage.height} 像素</p>
      </div>}
    </dialog>
  </section>;
}
