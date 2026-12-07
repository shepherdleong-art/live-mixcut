'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormulaExternalNarrationPublicView } from '@/lib/live-mixcut/formula/external-narration';

interface FormulaExternalNarrationPanelProps {
  projectId: string;
  batchId: string;
  selectedScriptKeys: string[];
  scriptsSessionId: string | null;
  disabled: boolean;
  onInputChanged: () => Promise<void>;
  onHasExternalAudioChange: (hasExternalAudio: boolean) => void;
}

async function read<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || '外部配音操作失败，请重试');
  return body as T;
}

export default function FormulaExternalNarrationPanel({
  projectId,
  batchId,
  selectedScriptKeys,
  scriptsSessionId,
  disabled,
  onInputChanged,
  onHasExternalAudioChange,
}: FormulaExternalNarrationPanelProps) {
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/external-narration?projectId=${encodeURIComponent(projectId)}`;
  const selectedSignature = [...selectedScriptKeys].sort().join('\u0000');
  const [view, setView] = useState<FormulaExternalNarrationPublicView | null>(null);
  const [selectedKey, setSelectedKey] = useState('');
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [srtFile, setSrtFile] = useState<File | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const previewUrlRef = useRef('');

  const visibleItems = useMemo(
    () => (view?.items ?? []).filter(item => selectedScriptKeys.includes(item.scriptKey)),
    [view, selectedScriptKeys],
  );
  const effectiveSelectedKey = visibleItems.some(item => item.scriptKey === selectedKey)
    ? selectedKey
    : visibleItems[0]?.scriptKey ?? '';
  const current = visibleItems.find(item => item.scriptKey === effectiveSelectedKey) ?? null;
  // 与服务端就绪判断同一口径：只有真正保存过音频、且文案没变的配音才算「已导入」；
  // 移除后的记录（audio 为空）和过期配音不能强制使用统一配音。
  const hasExternalAudio = visibleItems.some(item => item.saved?.durationUs != null && !item.stale);
  const canEdit = Boolean(scriptsSessionId && view?.editable && !disabled);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await read<FormulaExternalNarrationPublicView>(await fetch(url, { cache: 'no-store', signal }));
      if (signal?.aborted) return;
      setView(next);
      setError('');
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : '读取外部配音失败');
    }
  }, [url]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => { void load(controller.signal); }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [load, selectedSignature]);

  useEffect(() => {
    onHasExternalAudioChange(hasExternalAudio);
  }, [hasExternalAudio, onHasExternalAudioChange]);

  useEffect(() => () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
  }, []);

  function replacePreview(file: File | null) {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = file ? URL.createObjectURL(file) : '';
    setPreviewUrl(previewUrlRef.current);
  }

  function clearDraft() {
    replacePreview(null);
    setAudioFile(null);
    setSrtFile(null);
    setConfirmed(false);
  }

  async function save() {
    if (!view?.scriptsSessionId || !current || busy || disabled) return;
    if (!audioFile || !srtFile) {
      setError('请同时选择音频和 SRT 字幕文件');
      return;
    }
    if (!confirmed) {
      setError('请先核对音频和字幕，再确认导入');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const form = new FormData();
      form.append('metadata', JSON.stringify({
        scriptKey: current.scriptKey,
        scriptsSessionId: view.scriptsSessionId,
        expectedInputRevision: view.inputRevision,
        expectedNarrationRevision: current.saved?.revision ?? 0,
        confirmed: true,
      }));
      form.append('audio', audioFile, audioFile.name);
      form.append('srt', srtFile, srtFile.name);
      const next = await read<FormulaExternalNarrationPublicView>(await fetch(url, { method: 'PUT', body: form }));
      setView(next);
      clearDraft();
      setMessage(`已导入「${current.scriptNumber}」的 WAV/SRT，并切换到统一配音。`);
      await onInputChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '外部配音导入失败');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!view?.scriptsSessionId || !current?.saved || busy || disabled) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const form = new FormData();
      form.append('metadata', JSON.stringify({
        scriptKey: current.scriptKey,
        scriptsSessionId: view.scriptsSessionId,
        expectedInputRevision: view.inputRevision,
        expectedNarrationRevision: current.saved.revision,
        confirmed: true,
        remove: true,
      }));
      const next = await read<FormulaExternalNarrationPublicView>(await fetch(url, { method: 'PUT', body: form }));
      setView(next);
      clearDraft();
      setMessage(`已移除「${current.scriptNumber}」的外部配音。`);
      await onInputChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '外部配音移除失败');
    } finally {
      setBusy(false);
    }
  }

  if (!view) return <section className="card p-4 text-sm text-ink-secondary" aria-label="外部配音">正在读取外部配音…</section>;
  if (visibleItems.length === 0) {
    return <section className="card p-4 text-sm text-ink-secondary" aria-label="外部配音">
      先在脚本表中勾选脚本，才能导入对应的整篇外部配音。
    </section>;
  }

  return <section className="card space-y-3 p-4" aria-label="外部配音">
    <div>
      <h2 className="text-base font-semibold text-ink">整篇外部配音</h2>
      <p className="mt-1 text-sm text-ink-secondary">
        已有 WAV/MP3 和 SRT 时可直接导入。整段录音保持原样，不按文案行切分；导入后会切换到“统一配音”。
      </p>
    </div>
    <label className="block max-w-md space-y-1 text-sm text-ink">选择脚本
      <select className="input-field" value={effectiveSelectedKey} disabled={!canEdit || busy}
        onChange={event => { setSelectedKey(event.target.value); clearDraft(); setError(''); setMessage(''); }}>
        {visibleItems.map(item => <option key={item.scriptKey} value={item.scriptKey}>
          脚本 {item.scriptNumber} · {item.saved ? '已导入' : '未导入'}
        </option>)}
      </select>
    </label>
    {current?.stale && <p className="text-sm text-warn">脚本文案已变化，这份外部配音需要重新导入或移除。</p>}
    {current?.saved && <div className="rounded-xl bg-surface-subtle p-3 text-sm text-ink-secondary">
      <p>已导入：{current.saved.filename || '外部音频'}{current.saved.durationUs ? ` · ${(current.saved.durationUs / 1_000_000).toFixed(2)} 秒` : ''}{current.saved.channels ? ` · ${current.saved.channels} 声道` : ''}</p>
      <p className="mt-1 text-xs">SRT：{current.saved.srt?.split('\n').filter(Boolean).slice(0, 2).join(' / ') || '未保存字幕'}</p>
      <button type="button" className="btn-secondary mt-2 text-xs text-fail" disabled={!canEdit || busy} onClick={() => void remove()}>移除这份外部配音</button>
    </div>}
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block space-y-1 text-sm text-ink">音频文件
        <input type="file" accept=".wav,.mp3,.m4a,.aac,.flac" className="block w-full text-xs text-ink-secondary"
          disabled={!canEdit || busy}
          onChange={event => {
            const file = event.target.files?.[0] ?? null;
            setAudioFile(file);
            replacePreview(file);
            setConfirmed(false);
          }} />
      </label>
      <label className="block space-y-1 text-sm text-ink">SRT 字幕
        <input type="file" accept=".srt,text/plain" className="block w-full text-xs text-ink-secondary"
          disabled={!canEdit || busy}
          onChange={event => { setSrtFile(event.target.files?.[0] ?? null); setConfirmed(false); }} />
      </label>
    </div>
    {previewUrl && <audio controls src={previewUrl} className="w-full" aria-label="外部配音试听" />}
    <label className="flex items-start gap-2 text-sm text-ink">
      <input type="checkbox" className="mt-0.5" checked={confirmed} disabled={!canEdit || busy}
        onChange={event => setConfirmed(event.target.checked)} />
      <span>我已核对音频和 SRT，字幕文字与当前脚本文案一致。</span>
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn-primary text-xs" disabled={!canEdit || busy || !audioFile || !srtFile || !confirmed}
        onClick={() => void save()}>{busy ? '保存中…' : current?.saved ? '替换外部配音' : '导入外部配音'}</button>
      {(!view.editable || disabled) && <span className="text-xs text-ink-tertiary">当前输入已锁定，请先点「修改输入」。</span>}
    </div>
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
  </section>;
}
