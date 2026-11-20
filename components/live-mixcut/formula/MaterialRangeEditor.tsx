'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { FINAL_EDIT_FPS } from '@/lib/media-core/render-contract';
import styles from './material-range-editor.module.css';

const US = 1_000_000;
const FRAME_US = US / FINAL_EDIT_FPS;
const MIN_FRAMES = Math.ceil(0.5 * FINAL_EDIT_FPS);
/** 时间轴最多取几张缩略图；短片段也不能只显示一张，看不出前后变化。 */
const FILMSTRIP_COUNT = 8 as const;
type Edge = 'start' | 'end';
type DragTarget = Edge | 'playhead';

export function materialRangeSeconds(value: number | null | undefined): string {
  return value == null ? '' : (value / US).toFixed(6).replace(/\.?0+$/, '');
}

export function materialRangeMicros(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * US) : null;
}

function timecode(us: number): string {
  const value = Math.max(0, us / US);
  return `${Math.floor(value / 60).toString().padStart(2, '0')}:${(value % 60).toFixed(2).padStart(5, '0')}`;
}

/**
 * 时间轴缩略图来自预览准备时一次性生成好的受控缓存。
 * 拖动只换画面位置，不再按时间点发起取帧请求。
 */
function filmstripUrl(projectId: string, assetId: string, index: number): string {
  return `/api/live-mixcut/assets/${encodeURIComponent(assetId)}/filmstrip?projectId=${encodeURIComponent(projectId)}&index=${index}`;
}

export default function MaterialRangeEditor({ projectId, assetId, sourceLabel, start, end, durationUs, disabled, onChange, onDuration }: {
  projectId: string;
  assetId: string;
  /** 当前预览来源说明；原片离线用代理时显示「代理预览」。 */
  sourceLabel?: string;
  start: string;
  end: string;
  durationUs: number | null;
  disabled: boolean;
  onChange: (edge: Edge, value: string) => void;
  onDuration: (durationUs: number) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const selectionPlayback = useRef(false);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentUs, setCurrentUs] = useState(0);
  const [mediaError, setMediaError] = useState('');
  const [dragging, setDragging] = useState<Edge | null>(null);
  /**
   * 预览来源可能在打开后变化（原片变离线、代理刚就绪）。同一个 URL 的元素
   * 一旦进入解码错误就不会自己恢复，因此用重试计数强制重新挂载并重新请求；
   * 自动重试一次，仍失败才显示错误提示。
   */
  const [reloadToken, setReloadToken] = useState(0);
  const autoRetriedRef = useRef(false);
  const inUs = materialRangeMicros(start);
  const outUs = materialRangeMicros(end);
  const duration = durationUs && durationUs > 0 ? durationUs : 0;
  const valid = inUs !== null && outUs !== null && outUs > inUs && outUs <= duration;
  const editDisabled = disabled || !ready || duration < MIN_FRAMES * FRAME_US;
  const left = Math.max(0, Math.min(duration, inUs ?? 0));
  const right = Math.max(left, Math.min(duration, outUs ?? duration));
  const percent = (us: number) => duration > 0 ? Math.max(0, Math.min(100, us / duration * 100)) : 0;
  // 时间轴取样点：等距铺满原片，拖动时仍有可辨认的画面参照。
  const filmstrip = Array.from({ length: FILMSTRIP_COUNT }, (_, index) => {
    const ratio = index / (FILMSTRIP_COUNT - 1);
    return Math.round(Math.max(0, duration - FRAME_US) * ratio);
  });
  // 已取到的预生成缩略图序号；缺失的格子显示为准备中，不退回逐点取帧。
  // 记录序号所属的素材/时长，换片或时长变化时自动视为未加载。
  const filmstripKey = `${assetId}:${duration}`;
  const [loadedFilmstrip, setLoadedFilmstrip] = useState<{ key: string; indexes: Set<number> }>({
    key: '', indexes: new Set(),
  });
  const readyFilmstrip = loadedFilmstrip.key === filmstripKey ? loadedFilmstrip.indexes : new Set<number>();
  const markFilmstripLoaded = (index: number) => setLoadedFilmstrip(current => {
    const indexes = current.key === filmstripKey ? new Set(current.indexes) : new Set<number>();
    if (indexes.has(index)) return current;
    indexes.add(index);
    return { key: filmstripKey, indexes };
  });
  const nearestFrameIndex = (us: number): number => {
    let best = 0;
    for (let index = 1; index < filmstrip.length; index += 1) {
      if (Math.abs(filmstrip[index] - us) < Math.abs(filmstrip[best] - us)) best = index;
    }
    return best;
  };
  // 按住把手时额外显示该端的目标帧，画面内容与播放器同步。
  const draggedUs = dragging === 'start' ? left : dragging === 'end' ? Math.max(left, right - FRAME_US) : null;

  useEffect(() => {
    const video = videoRef.current;
    return () => {
      video?.pause();
      video?.removeAttribute('src');
      video?.load();
    };
  }, []);
  // 换素材或预览来源变化时允许重新自动重试一次。
  useEffect(() => {
    autoRetriedRef.current = false;
  }, [assetId, sourceLabel]);

  // timeupdate 通常每 250ms 才触发；逐帧检查，避免短选段播放越过出点。
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const video = videoRef.current;
      if (!video) return;
      if (selectionPlayback.current && valid && video.currentTime * US >= outUs! - 5_000) {
        video.pause();
        video.currentTime = Math.max(inUs!, outUs! - FRAME_US) / US;
        setCurrentUs(Math.round(video.currentTime * US));
        return;
      }
      setCurrentUs(Math.round(video.currentTime * US));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, valid, inUs, outUs]);

  function seek(us: number) {
    const video = videoRef.current;
    if (!video || !ready) return;
    selectionPlayback.current = false;
    video.pause();
    const next = Math.max(0, Math.min(Math.max(0, duration - FRAME_US), us));
    video.currentTime = next / US;
    setCurrentUs(Math.round(next));
  }

  function setEdge(edge: Edge, requestedUs: number) {
    if (editDisabled) return;
    // 与保存端一致，选段至少容纳 13 个完整的 25fps 输出帧。
    const minFrame = edge === 'start' ? 0 : Math.ceil(left / FRAME_US) + MIN_FRAMES;
    const maxFrame = edge === 'start' ? Math.floor(right / FRAME_US) - MIN_FRAMES : Math.floor(duration / FRAME_US);
    if (maxFrame < minFrame) return;
    const next = Math.round(Math.min(maxFrame, Math.max(minFrame, Math.round(requestedUs / FRAME_US))) * FRAME_US);
    if (edge === 'start' && outUs === null) onChange('end', materialRangeSeconds(duration));
    if (edge === 'end' && inUs === null) onChange('start', '0');
    onChange(edge, materialRangeSeconds(next));
    seek(edge === 'end' ? next - FRAME_US : next);
  }

  function pointerValue(event: PointerEvent<HTMLElement>) {
    const rect = trackRef.current?.getBoundingClientRect();
    return rect?.width ? (event.clientX - rect.left) / rect.width * duration : 0;
  }
  function movePointer(event: PointerEvent<HTMLElement>, target: DragTarget) {
    if (target === 'playhead') seek(pointerValue(event));
    else setEdge(target, pointerValue(event));
  }
  function beginDrag(event: PointerEvent<HTMLElement>, target: DragTarget) {
    if (event.button !== 0 || !ready || (target !== 'playhead' && editDisabled)) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = target;
    setDragging(target === 'playhead' ? null : target);
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    movePointer(event, target);
  }
  function drag(event: PointerEvent<HTMLElement>) {
    if (dragRef.current && event.currentTarget.hasPointerCapture(event.pointerId)) movePointer(event, dragRef.current);
  }
  function endDrag(event: PointerEvent<HTMLElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    dragRef.current = null;
    setDragging(null);
  }
  function keyboard(event: KeyboardEvent<HTMLElement>, target: DragTarget) {
    const current = target === 'start' ? left : target === 'end' ? right : currentUs;
    const step = FRAME_US * (event.shiftKey ? 10 : 1);
    const next = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? current - step
      : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? current + step
        : event.key === 'Home' ? 0 : event.key === 'End' ? duration : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (target === 'playhead') seek(next);
    else setEdge(target, next);
  }
  async function playSelection() {
    const video = videoRef.current;
    if (!video || !valid || !ready) return;
    if (playing) { video.pause(); return; }
    selectionPlayback.current = true;
    video.currentTime = inUs! / US;
    try { await video.play(); }
    catch { setMediaError('暂时无法播放，请重试或拖动时间轴查看画面。'); }
  }

  return <div className={styles.editor} data-testid="material-range-editor">
    <div className={styles.screen}>
      <video ref={videoRef} data-testid="material-range-preview" aria-label="有效片段编辑预览"
        className={styles.video} playsInline controls preload="metadata"
        src={`/api/live-mixcut/assets/${encodeURIComponent(assetId)}/preview?projectId=${encodeURIComponent(projectId)}`}
        key={`${assetId}:${sourceLabel ?? ''}:${reloadToken}`}
        onLoadedMetadata={event => {
          const video = event.currentTarget;
          if (!Number.isFinite(video.duration) || video.duration <= 0) return;
          const length = Math.round(video.duration * US);
          onDuration(length);
          setReady(true);
          setMediaError('');
          const initial = Math.max(0, Math.min(inUs ?? 0, length - FRAME_US));
          video.currentTime = initial / US;
          setCurrentUs(initial);
        }}
        onTimeUpdate={event => setCurrentUs(Math.round(event.currentTarget.currentTime * US))}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onError={() => {
          setReady(false);
          setPlaying(false);
          if (!autoRetriedRef.current) {
            autoRetriedRef.current = true;
            setMediaError('');
            window.setTimeout(() => setReloadToken(token => token + 1), 300);
            return;
          }
          setMediaError('预览暂时不可用，请检查文件位置后重新打开；也可以点「重新检查预览来源」后再试。');
        }} />
      <span className={styles.screenLabel}>{sourceLabel ?? '原片预览'}</span>
    </div>
    {mediaError && <p role="status" className={styles.error}>{mediaError}</p>}
    <div className={styles.toolbar}>
      <button type="button" className="btn-secondary" disabled={!ready || !valid} onClick={() => void playSelection()}>
        {playing ? '暂停预览' : '播放所选片段'}
      </button>
      <div className={styles.frameControls}>
        <button type="button" aria-label="前一帧" disabled={!ready} onClick={() => seek(currentUs - FRAME_US)}>‹</button>
        <output aria-label="当前预览时间" className={styles.timecode}>{timecode(currentUs)}</output>
        <button type="button" aria-label="后一帧" disabled={!ready} onClick={() => seek(currentUs + FRAME_US)}>›</button>
      </div>
      <span className={styles.length}>已选 {valid ? materialRangeSeconds(outUs! - inUs!) : '—'} 秒</span>
    </div>
    <div className={styles.timeline}>
      <div ref={trackRef} className={styles.track} data-testid="material-range-track">
        <div className={styles.filmstrip} data-testid="material-range-filmstrip" aria-hidden="true">
          {duration > 0 && filmstrip.map((us, index) => (
            // eslint-disable-next-line @next/next/no-img-element -- 预生成缩略图按内容指纹缓存，不走 Next 图片优化
            <img key={`${us}-${index}`} src={filmstripUrl(projectId, assetId, index)} alt=""
              data-frame-us={us} loading="lazy" decoding="async"
              onLoad={() => markFilmstripLoaded(index)} />
          ))}
        </div>
        {duration === 0 && <span className={styles.filmstripPending}>读取原片后显示时间轴画面</span>}
        {duration > 0 && <>
          <span className={styles.dim} style={{ left: 0, width: `${percent(left)}%` }} />
          <span className={styles.dim} style={{ left: `${percent(right)}%`, right: 0 }} />
        </>}
        <div className={styles.scrubber} role="slider" tabIndex={ready ? 0 : -1}
          aria-label="预览播放头" aria-valuemin={0} aria-valuemax={duration / US} aria-valuenow={currentUs / US}
          aria-valuetext={timecode(currentUs)} aria-disabled={!ready}
          onPointerDown={event => beginDrag(event, 'playhead')} onPointerMove={drag}
          onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={event => keyboard(event, 'playhead')} />
        <div className={styles.selection} style={{ left: `${percent(left)}%`, width: `${percent(right) - percent(left)}%` }} />
        <span className={styles.playhead} style={{ left: `${percent(currentUs)}%` }} />
        {draggedUs !== null && readyFilmstrip.has(nearestFrameIndex(draggedUs))
          // eslint-disable-next-line @next/next/no-img-element -- 预生成缩略图按内容指纹缓存，不走 Next 图片优化
          && <img className={`${styles.edgeFrame} ${dragging === 'start' ? styles.edgeFrameStart : styles.edgeFrameEnd}`}
            style={{ left: `${percent(dragging === 'start' ? left : right)}%` }}
            src={filmstripUrl(projectId, assetId, nearestFrameIndex(draggedUs))} alt=""
            data-testid="material-range-edge-frame" />}
        {draggedUs !== null && <span className={styles.edgeHint}
          style={{ left: `${percent(dragging === 'start' ? left : right)}%` }}>
          {dragging === 'start' ? '首个保留帧' : '最后保留帧'} {timecode(draggedUs)}
        </span>}
        {(['start', 'end'] as const).map(edge => <button key={edge} type="button" role="slider"
          className={`${styles.handle} ${edge === 'start' ? styles.startHandle : styles.endHandle}`}
          style={{ left: `${percent(edge === 'start' ? left : right)}%` }} disabled={editDisabled}
          aria-label={edge === 'start' ? '拖动有效片段入点' : '拖动有效片段出点'}
          aria-valuemin={edge === 'start' ? 0 : (Math.ceil(left / FRAME_US) + MIN_FRAMES) * FRAME_US / US}
          aria-valuemax={edge === 'start' ? Math.max(0, (Math.floor(right / FRAME_US) - MIN_FRAMES) * FRAME_US / US) : duration / US}
          aria-valuenow={(edge === 'start' ? left : right) / US}
          aria-valuetext={`${edge === 'start' ? '入点' : '出点'} ${timecode(edge === 'start' ? left : right)}`}
          onPointerDown={event => beginDrag(event, edge)} onPointerMove={drag}
          onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={event => keyboard(event, edge)}>
          <span aria-hidden="true">Ⅱ</span>
        </button>)}
      </div>
      <div className={styles.ruler}><span>00:00.00</span><span>拖动两侧手柄设置入点 / 出点</span><span>{timecode(duration)}</span></div>
    </div>
    <div className={styles.inputs}>
      {(['start', 'end'] as const).map(edge => <div key={edge} className={styles.endpoint}>
        <p>{edge === 'start' ? '入点' : '出点'}
          <output aria-label={`有效片段${edge === 'start' ? '起点' : '终点'}时间码`}
            className={styles.endpointValue} data-testid={`material-range-${edge}-timecode`}>
            {timecode(edge === 'start' ? left : right)}
          </output>
        </p>
        <p className={styles.endpointNote}>
          {edge === 'start' ? '含首帧；出点是排他的结束边界' : '最后一个保留帧'}
          {' · '}{edge === 'start' ? materialRangeSeconds(left) : materialRangeSeconds(right)} 秒
        </p>
        <button type="button" disabled={editDisabled} onClick={() => setEdge(edge, edge === 'end' ? currentUs + FRAME_US : currentUs)}>
          {edge === 'start' ? '当前画面作为入点' : '当前画面作为末帧'}
        </button>
      </div>)}
    </div>
    <p className={styles.hint}>按住任一把手拖动时，播放器实时显示目标位置的画面；时间轴缩略图显示全片内容。
      点时间轴可查看全片，方向键逐帧微调，Shift + 方向键移动 10 帧。出点预览显示保留的最后一帧。</p>
  </div>;
}
