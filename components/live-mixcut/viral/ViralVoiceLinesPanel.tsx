'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import type { ViralVoiceLineGroupView, ViralVoiceTakeView } from '@/lib/live-mixcut/viral/comparisons';

function VoiceTakePreview({ projectId, take }: { projectId: string; take: ViralVoiceTakeView }) {
  const [failed, setFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const src = `/api/live-mixcut/assets/${encodeURIComponent(take.assetId)}/preview?projectId=${encodeURIComponent(projectId)}`;
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.src = src;
    return () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [src]);

  return <div id={`voice-preview-${take.assetId}`} className="mt-2 overflow-hidden rounded-lg border border-hairline bg-surface-subtle">
    {failed
      ? <p role="alert" className="px-3 py-2 text-sm text-fail">暂时无法预览这条素材。请检查原片是否可读。</p>
      : <video ref={videoRef} aria-label={`播放素材 ${take.fileName}`}
        controls autoPlay playsInline preload="metadata" onError={() => setFailed(true)}
        className="mx-auto block max-h-[50dvh] w-full max-w-lg bg-black object-contain" />}
  </div>;
}

export default function ViralVoiceLinesPanel({ projectId, groups, readOnly, loadError, onCorrect }: {
  projectId: string;
  groups: ViralVoiceLineGroupView[] | undefined;
  readOnly: boolean;
  loadError: string;
  onCorrect: (take: ViralVoiceTakeView) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [previewAssetId, setPreviewAssetId] = useState<string | null>(null);
  const [savingAssetId, setSavingAssetId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const takeCount = groups?.reduce((total, group) => total + group.takes.length, 0) ?? 0;
  const decideCount = groups?.filter(group => group.requiresDecision).length ?? 0;

  async function correct(take: ViralVoiceTakeView) {
    if (savingAssetId || readOnly) return;
    setSavingAssetId(take.assetId);
    setMessage('');
    setError('');
    try {
      await onCorrect(take);
      setPreviewAssetId(current => current === take.assetId ? null : current);
      setMessage(`已将 ${take.logicalCode} 改为画面镜头。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '镜头类型保存失败，请重试');
    } finally {
      setSavingAssetId(null);
    }
  }

  return <section className="card space-y-3 p-4" aria-label="口播台词">
    <button type="button" aria-expanded={expanded} aria-controls="viral-voice-content"
      className="flex w-full flex-wrap items-center gap-2 text-left"
      onClick={() => { setExpanded(!expanded); setPreviewAssetId(null); }}>
      <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={16} />
      <span className="text-sm font-medium text-ink">口播台词</span>
      {groups && groups.length > 0 && <span className="ml-auto text-xs text-ink-secondary">
        {groups.length} 句 · 原声 {takeCount} 条
        {decideCount > 0 && <span className="text-warn"> · {decideCount} 句要你定</span>}
      </span>}
    </button>
    {expanded && <div id="viral-voice-content" className="space-y-3">
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {loadError && <p role="alert" className="text-sm text-fail">{loadError}</p>}
    {!groups && !loadError && <p className="text-sm text-ink-secondary">正在读取口播台词…</p>}
    {groups?.length === 0 && <p className="text-sm text-ink-secondary">当前批次没有可用的口播台词。</p>}
    {groups && groups.length > 0 && <ul className="divide-y divide-hairline overflow-hidden rounded-lg border border-hairline">
      {groups.map(group => <li key={group.line} className="bg-surface">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-hairline bg-surface-subtle px-3 py-2">
          <h3 className="min-w-0 break-words text-sm font-medium text-ink">{group.line}</h3>
          <span className="shrink-0 text-xs text-ink-secondary">原声 {group.takes.length} 条</span>
          {group.requiresDecision && <p className="w-full break-words text-xs text-warn">
            <span className="mr-1 rounded bg-warn/10 px-1.5 py-0.5 text-[11px]">要你定</span>
            {group.suggests.join('；')}
          </p>}
        </div>
        <ul className="divide-y divide-hairline">
          {group.takes.map(take => {
            const open = previewAssetId === take.assetId;
            return <li key={take.assetId} className="px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 basis-full sm:flex-1">
                  <button type="button" title={take.fileName}
                    aria-label={`${open ? '收起预览' : '预览'} ${take.fileName}`} aria-expanded={open}
                    aria-controls={open ? `voice-preview-${take.assetId}` : undefined}
                    onClick={() => setPreviewAssetId(open ? null : take.assetId)}
                    className="inline-flex max-w-full items-start gap-2 rounded text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                    <Icon name={open ? 'chevron-down' : 'play-circle'} className="mt-0.5 shrink-0 text-accent" size={16} />
                    <span className="min-w-0 break-all text-accent">{take.fileName}</span>
                  </button>
                  {group.line !== take.text && <p className="mt-0.5 break-words pl-6 text-xs text-ink-secondary">原声：{take.text}</p>}
                </div>
                {!readOnly && <button type="button" className="btn-secondary shrink-0"
                  aria-label={`将 ${take.fileName} 改为画面镜头`}
                  disabled={savingAssetId !== null} onClick={() => void correct(take)}>
                  {savingAssetId === take.assetId ? '正在保存…' : '改为画面镜头'}
                </button>}
              </div>
              {open && <VoiceTakePreview projectId={projectId} take={take} />}
            </li>;
          })}
        </ul>
      </li>)}
    </ul>}
    </div>}
  </section>;
}
