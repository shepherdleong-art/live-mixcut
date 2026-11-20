'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import SellingPointPanel from './SellingPointPanel';
import WriteScriptPanel from './WriteScriptPanel';
import ScriptReviewTable from './ScriptReviewTable';

/** 第一步脚本区的两种来源：导入脚本表（现有流程） / AI 写脚本（本功能）。 */
export type ViralScriptSource = 'import' | 'viral';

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
function DetailPageSection({ projectId, readOnly, onChanged }: {
  projectId: string; readOnly: boolean; onChanged: (fingerprint: string) => void;
}) {
  const [view, setView] = useState<DetailPagesView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [failures, setFailures] = useState<Array<{ name: string; message: string }>>([]);
  const controllerRef = useRef<AbortController | null>(null);
  const url = `/api/live-mixcut/viral/detail-pages?projectId=${encodeURIComponent(projectId)}`;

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
      onChanged(result.sourceFingerprint);
      const reused = result.receipts.filter(receipt => receipt.reused).length;
      const imported = result.receipts.length - reused;
      setMessage(`已导入 ${imported} 张${reused ? `，${reused} 张内容相同已复用` : ''}`);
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
      onChanged(next.sourceFingerprint);
      setMessage(`已删除「${image.sourceName}」`);
    } catch (err) { setError(err instanceof Error ? err.message : '删除失败'); }
    finally { setBusy(false); }
  }

  return <div className="card space-y-3 p-4">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold text-ink">详情页</h2>
        <p className="mt-1 text-sm text-ink-secondary">导入这个任务的详情页：可以是一整张长图，也可以按顺序导入几张。详情页属于任务，换批次能复用。</p>
      </div>
      <label className={`inline-flex cursor-pointer items-center rounded-lg border border-hairline bg-surface px-3 py-2 text-sm text-ink focus-within:ring-2 focus-within:ring-accent ${busy || readOnly ? 'opacity-50' : 'hover:bg-surface-subtle'}`}>
        <span>{view?.images.length ? '继续导入详情页图片' : '选择详情页图片'}</span>
        <input type="file" multiple accept=".jpg,.jpeg,.png,.webp" aria-label="选择详情页图片" className="sr-only"
          disabled={busy || readOnly}
          onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void upload(files); }} />
      </label>
    </div>
    {busy && <p role="status" className="text-sm text-ink-secondary">正在处理详情页…</p>}
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
    {failures.length > 0 && <ul className="max-h-32 space-y-1 overflow-auto text-sm text-fail">
      {failures.map((item, index) => <li key={index}>{item.name}：{item.message}</li>)}
    </ul>}
    {view?.images.length ? <ol className="space-y-2">
      {view.images.map(image => <li key={image.id} className="flex items-start gap-3 rounded-lg border border-hairline bg-surface p-2">
        <span className="w-6 shrink-0 pt-1 text-center text-xs text-ink-tertiary">{image.sortOrder + 1}</span>
        <img src={image.url} alt={`详情页 ${image.sortOrder + 1}`} className="h-24 w-24 shrink-0 rounded object-cover object-top" loading="lazy" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-ink" title={image.sourceName}>{image.sourceName}</p>
          <p className="text-xs text-ink-secondary">{image.width} × {image.height} 像素 · 内容指纹 {image.contentFingerprint.slice(0, 8)}</p>
          <p className="mt-1 text-xs text-ink-tertiary">按顺序读取；长图会自动切片。</p>
        </div>
        <button type="button" className="btn-secondary shrink-0" disabled={busy || readOnly} onClick={() => void remove(image)}>删除</button>
      </li>)}
    </ol> : <p className="text-sm text-ink-secondary">还没有详情页。导入后点「提取卖点」才会读图，导入本身不调用模型、不花钱。</p>}
    <p className="text-xs text-ink-tertiary">支持 JPG、PNG、WebP，单张不超过 32 MiB；超过 50 张切片时会自动加大切片高度。</p>
  </div>;
}

/**
 * 第一步「脚本来源」外壳：二选一 + AI 写脚本的分区。
 *
 * 现有导入脚本表流程原样放在 `importView` 里；06/07/08 在 `viralExtras` 里挂自己的区块，
 * 不用改这层结构，也不用碰导入脚本表的代码。
 */
export default function ViralScriptPanel({ projectId, batchId, source, onSourceChange, readOnly, importView, viralExtras, onInputChanged,
  materialRevision, aiModelId, onModelLock }: {
  projectId: string;
  batchId: string;
  source: ViralScriptSource;
  onSourceChange: (source: ViralScriptSource) => void;
  readOnly: boolean;
  importView: ReactNode;
  /** 后续工单的区块（06 卖点对照素材、07 写脚本、08 审脚本表）。 */
  viralExtras?: ReactNode;
  materialRevision: number;
  /** 确认脚本或修改素材使用状态后通知外层刷新输入。 */
  onInputChanged?: () => void | Promise<void>;
  /** 页面最上面选的「AI 模型」（工单 13）；提卖点、对照、写文案、配镜、改文案都用它。空字符串表示还没选。 */
  aiModelId: string;
  /** 某一步开始或停止运行时通知外层，运行中不能换模型。 */
  onModelLock?: (source: string, locked: boolean) => void;
}) {
  const [fingerprint, setFingerprint] = useState('');
  const handleDetailChanged = useCallback((next: string) => setFingerprint(next), []);
  const choice = (value: ViralScriptSource, title: string, hint: string) => {
    const selected = source === value;
    return <label className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${selected ? 'border-accent bg-accent/5' : 'border-hairline bg-surface hover:bg-surface-subtle'} ${readOnly ? 'cursor-not-allowed opacity-60' : ''}`}>
      <input type="radio" name="viral-script-source" value={value} checked={selected} disabled={readOnly}
        aria-label={title} onChange={() => onSourceChange(value)} className="mt-1" />
      <span>
        <span className="block font-medium text-ink">{title}</span>
        <span className="mt-1 block text-xs text-ink-secondary">{hint}</span>
      </span>
    </label>;
  };
  return <div className="space-y-4" data-batch-id={batchId}>
    <div className="card space-y-3 p-4">
      <h2 className="text-base font-semibold text-ink">脚本来源</h2>
      <div className="grid gap-2 sm:grid-cols-2">
        {choice('import', '导入脚本表', '沿用现有脚本表：导入 xlsx，按表里的脚本和镜头顺序制作。')}
        {choice('viral', 'AI 写脚本', '从详情页提卖点，按爆文模板改写文案，再逐行配镜。')}
      </div>
      {source === 'viral' && <p className="text-xs text-ink-tertiary">先导入详情页并提取卖点；写脚本、配镜和审脚本表都在下面。</p>}
    </div>
    {source === 'import' ? importView : <>
      <DetailPageSection projectId={projectId} readOnly={readOnly} onChanged={handleDetailChanged} />
      <SellingPointPanel projectId={projectId} batchId={batchId} sourceFingerprint={fingerprint} readOnly={readOnly}
        materialRevision={materialRevision} aiModelId={aiModelId} onModelLock={onModelLock} onMaterialChanged={onInputChanged} />
      {/* 06/07/08 的区块插槽：写脚本、审脚本表都挂在这里，避免改外壳结构。 */}
      <div data-viral-slot="selling-point-comparison" />
      <div data-viral-slot="write-script"><WriteScriptPanel projectId={projectId} batchId={batchId} readOnly={readOnly}
        materialRevision={materialRevision} aiModelId={aiModelId} onModelLock={onModelLock} onMaterialUsageChanged={onInputChanged} /></div>
      <div data-viral-slot="script-review">
        <ScriptReviewTable projectId={projectId} batchId={batchId} readOnly={readOnly} onInputChanged={onInputChanged}
          aiModelId={aiModelId} onModelLock={onModelLock} />
      </div>
      {viralExtras}
    </>}
  </div>;
}
