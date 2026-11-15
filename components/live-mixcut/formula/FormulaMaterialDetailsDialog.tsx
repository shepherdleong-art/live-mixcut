'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormulaMaterialNoteItem } from '@/lib/live-mixcut/formula/material-notes';
import type { FormulaMaterialViewItem } from '@/lib/live-mixcut/formula/material-view';
import type {
  FormulaMaterialDetailsInput,
  FormulaMaterialSavedDetailChange,
} from '@/lib/live-mixcut/formula/material-details-contract';
import { FORMULA_MATERIAL_FOLDERS } from '@/lib/live-mixcut/formula/material-folders';
import { VIRAL_PLATFORMS, type ViralPlatform } from '@/lib/live-mixcut/viral/platforms';

type PreparedSave = {
  view: { revision: number; items: FormulaMaterialViewItem[] };
  change: FormulaMaterialSavedDetailChange | null;
};

function seconds(value: number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return (value / 1_000_000).toFixed(3).replace(/\.?0+$/, '');
}

function frameCoverageText(coverage: {
  frameCount: number; firstFrameUs: number; lastFrameUs: number;
  coversFirst: boolean; coversLast: boolean; problems: string[];
}): string {
  const at = (value: number) => `${(value / 1_000_000).toFixed(2)} 秒`;
  return `${coverage.frameCount} 张 · ${at(coverage.firstFrameUs)}–${at(coverage.lastFrameUs)}`
    + ` · 首帧${coverage.coversFirst ? '已覆盖' : '未覆盖'}、末帧${coverage.coversLast ? '已覆盖' : '未覆盖'}`
    + (coverage.problems.length ? ` · ${coverage.problems.join('；')}` : '');
}

function micros(value: string): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 1_000_000) : null;
}

function splitList(value: string): string[] {
  return [...new Set(value.split(/[，,\n]/).map(item => item.trim()).filter(Boolean))];
}

function joinList(values: readonly string[]): string {
  return values.join('，');
}

function samePlatforms(left: readonly ViralPlatform[], right: readonly ViralPlatform[]): boolean {
  return left.length === right.length && VIRAL_PLATFORMS.every(platform =>
    left.includes(platform) === right.includes(platform));
}

function noteRange(note: FormulaMaterialNoteItem): { inUs: number; outUs: number } | null {
  const speech = note.speech;
  return speech?.status === 'transcribed' && speech.inUs !== null && speech.outUs !== null
    && speech.outUs > speech.inUs ? { inUs: speech.inUs, outUs: speech.outUs } : null;
}

const VOICE_TYPE_LABELS = { yes: '口播镜头', no: '画面镜头', unknown: '类型待分析' } as const;
const VOICE_SOURCE_LABELS: Record<string, string> = {
  manual: '人工指定',
  planned_line: '计划台词',
  legacy_code: '旧编号兼容资料',
  vision: '画面观察',
  audio: '真实音轨',
  vision_audio: '画面观察＋真实音轨',
};
const REFERENCE_SOURCE_LABELS = { planned_line: '计划口播台词', source_speech: '清洗后的实际原声' } as const;
const SPEECH_STATUS_LABELS = {
  transcribed: '已识别可用原声',
  no_speech: '没有检测到人声',
  no_audio_stream: '没有音轨',
  unconfigured: '原声识别服务未配置',
  failed: '原声识别失败',
  pending: '等待识别',
} as const;

export default function FormulaMaterialDetailsDialog({
  projectId,
  batchId,
  item,
  note,
  readOnly,
  onSaved,
  onClose,
}: {
  projectId: string;
  batchId: string;
  item: FormulaMaterialViewItem;
  note: FormulaMaterialNoteItem;
  readOnly: boolean;
  onSaved: (change: FormulaMaterialSavedDetailChange | null, item: FormulaMaterialViewItem) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const initialBinding = item.sources.find(source => source.bindingId === item.descriptionBindingId)
    ?? item.sources[0];
  const firstRange = item.range?.ranges[0] ?? null;
  const initialStart = seconds(firstRange?.inUs ?? item.usableInUs);
  const initialEnd = seconds(firstRange?.outUs ?? item.usableOutUs);
  const [bindingId, setBindingId] = useState(initialBinding?.bindingId ?? '');
  const [code, setCode] = useState(initialBinding?.logicalCode ?? '');
  const [description, setDescription] = useState(item.description);
  const [category, setCategory] = useState(item.category);
  const [sellingPoints, setSellingPoints] = useState(joinList(item.sellingPoints));
  const [actions, setActions] = useState(joinList(item.actions));
  const [typeChoice, setTypeChoice] = useState<'auto' | 'yes' | 'no'>(
    item.voiceOverOrigin === 'manual' ? (item.voiceOver ? 'yes' : 'no') : 'auto',
  );
  const [platforms, setPlatforms] = useState<ViralPlatform[]>([...item.platforms]);
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'saving' | 'error' | 'conflict'>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const timer = window.setTimeout(() => closeRef.current?.focus(), 0);
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ) ?? [])].filter(element => element.getClientRects().length > 0);
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        dialogRef.current?.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', keydown);
      previousFocus?.focus();
    };
  }, [busy, onClose]);

  const selectedSource = item.sources.find(source => source.bindingId === bindingId) ?? item.sources[0];
  // 人工区间和原声按原片实际时长校验；画面分析的时长只到视频流末尾，音轨可能更长。
  const durationUs = item.range?.mediaDurationUs ?? note.speech?.durationUs
    ?? item.analysis?.durationUs ?? null;
  const action = item.analysis?.action;
  const boundary = item.analysis?.boundary;
  const boundaryLabel = boundary
    ? boundary.status === 'incomplete' ? '边界未完成'
      : boundary.status === 'model_entire' ? '整段有效（模型判断）'
        : boundary.status === 'reviewed_entire' ? '整段有效（复核确认）'
          : boundary.status === 'reviewed_partial' ? '部分有效（已复核）'
            : '部分有效'
    : null;
  const actionRange = action && (action.doneUs ?? action.endUs) > action.startUs
    ? { inUs: action.startUs, outUs: action.doneUs ?? action.endUs } : null;
  const speechRange = noteRange(note);
  const speechReference = item.speechReference;
  const plannedLine = item.plannedLine ?? note.plannedLine;
  const classification = item.classification;
  const classificationLabels = classification?.folders.map(id =>
    FORMULA_MATERIAL_FOLDERS.find(folder => folder.id === id)?.label ?? id) ?? [];
  const profileDirty = description !== item.description || category !== item.category
    || joinList(splitList(sellingPoints)) !== joinList(item.sellingPoints)
    || joinList(splitList(actions)) !== joinList(item.actions);
  const codeDirty = code.trim().toUpperCase() !== (selectedSource?.logicalCode ?? '');
  const rangeDirty = start !== initialStart || end !== initialEnd;
  const platformsDirty = !samePlatforms(platforms, item.platforms);
  const typeDirty = typeChoice !== (item.voiceOverOrigin === 'manual' ? (item.voiceOver ? 'yes' : 'no') : 'auto');
  const dirty = profileDirty || codeDirty || rangeDirty || platformsDirty || typeDirty;

  const analysisGap = useMemo(() => {
    const gaps: string[] = [];
    if (!item.analysis) gaps.push('画面分析尚未完成；保存说明不会代替分析，关闭后可用「分析素材」补齐');
    else if (item.analysis.legacy) gaps.push('旧方法的有效片段已停用；说明和缓存观察仍保留，关闭后可用「分析素材」补正片边界');
    else if (item.analysis.boundary?.status === 'incomplete') {
      gaps.push('正片边界未完成；生成前会视为缺分析。其他说明、用途和原声资料已保留，可重新分析补齐边界');
    }
    if (item.voiceType !== 'no' && !note.speech) gaps.push('这段素材还没有原声检查结果；保存类型不会启动转写，关闭后可用「分析素材」补齐');
    else if (item.voiceType !== 'no' && note.speech?.status !== 'transcribed') {
      gaps.push(`${note.speech?.message ?? '原声尚未识别'}；保存类型不会伪造转写或完成状态，补分析仍需显式点「分析素材」`);
    }
    if (!speechReference && item.folders.includes('speech_opening')) {
      gaps.push('放进「口播开头」只表示用途，不会制造原声；没有清洗后的实际人声时不会生成原声引用');
    }
    return gaps;
  }, [item.analysis, item.folders, item.voiceType, note.speech, speechReference]);

  function chooseBinding(next: string) {
    setBindingId(next);
    setCode(item.sources.find(source => source.bindingId === next)?.logicalCode ?? '');
  }

  function togglePlatform(platform: ViralPlatform, checked: boolean) {
    setPlatforms(current => checked
      ? VIRAL_PLATFORMS.filter(value => value === platform || current.includes(value))
      : current.filter(value => value !== platform));
  }

  async function save() {
    if (busy || readOnly || !dirty) return;
    if (rangeDirty) {
      const inUs = micros(start);
      const outUs = micros(end);
      if (inUs === null || outUs === null) {
        setError('请填写有效的片段起点和终点（秒）');
        setPhase('error');
        return;
      }
      if (inUs >= outUs) {
        setError('有效片段起点必须小于终点；输入已保留，请修正后再保存');
        setPhase('error');
        return;
      }
      if (durationUs !== null && outUs > durationUs) {
        setError(`有效片段终点超出原片实际时长（${seconds(durationUs)} 秒）；输入已保留`);
        setPhase('error');
        return;
      }
      if (outUs - inUs < 500_000) {
        setError('有效片段至少需要 0.5 秒；输入已保留');
        setPhase('error');
        return;
      }
    }
    if (profileDirty && !description.trim()) {
      setError('画面说明不能为空；不需要人工说明时请取消修改');
      setPhase('error');
      return;
    }
    const payload: FormulaMaterialDetailsInput = { assetId: item.assetId };
    if (profileDirty) {
      payload.profile = {
        bindingId: note.bindingId,
        expectedProfileId: item.descriptionProfileId,
        description,
        category,
        sellingPoints: splitList(sellingPoints),
        actions: splitList(actions),
      };
    }
    if (rangeDirty) {
      payload.range = {
        expectedRevision: item.range?.revision ?? 0,
        inUs: micros(start)!,
        outUs: micros(end)!,
      };
    }
    if (platformsDirty) {
      payload.platforms = {
        expectedRevision: item.detailsRevision,
        value: VIRAL_PLATFORMS.filter(platform => platforms.includes(platform)),
      };
    }
    if (typeDirty) {
      payload.voiceOver = {
        expectedRevision: item.detailsRevision,
        value: typeChoice === 'auto' ? null : typeChoice === 'yes',
      };
    }
    if (codeDirty && selectedSource) {
      payload.logicalCode = {
        bindingId: selectedSource.bindingId,
        expected: selectedSource.logicalCode,
        value: code.trim(),
      };
    }
    setBusy(true);
    setError('');
    setPhase('saving');
    try {
      const response = await fetch(
        `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/material-details?projectId=${encodeURIComponent(projectId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const body = await response.json() as PreparedSave & { code?: string; message?: string };
      if (!response.ok) {
        const conflict = response.status === 409 && body.code === 'conflict'
          && !body.message?.includes('冻结');
        setPhase(conflict ? 'conflict' : 'error');
        setError(body.message || '片段或说明未保存，请重试');
        return;
      }
      const savedItem = body.view.items.find(candidate => candidate.assetId === item.assetId);
      if (!savedItem) throw new Error('已保存，但刷新素材资料时没有找到这条素材');
      onSaved(body.change, savedItem);
      onClose();
    } catch (saveError) {
      setPhase('error');
      setError(saveError instanceof Error ? saveError.message : '片段或说明未保存，请重试');
    } finally {
      setBusy(false);
    }
  }

  return <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 p-3"
    onPointerDown={event => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="material-details-title"
      aria-describedby="material-details-help" aria-busy={busy} tabIndex={-1}
      className="max-h-[min(860px,calc(100dvh-24px))] w-full max-w-4xl overflow-auto rounded-xl border border-hairline bg-surface shadow-2xl">
      <div className="sticky top-0 z-10 flex items-start gap-3 border-b border-hairline bg-surface p-4">
        <div className="min-w-0 flex-1">
          <h2 id="material-details-title" className="text-base font-semibold text-ink">片段／说明与资料修正</h2>
          <p className="mt-1 break-all text-xs text-ink-secondary">
            {item.sources.map(source => source.sourceName).join('、')}
            {item.sources.length > 1 ? ` · 同一素材 ${item.sources.length} 个来源共享片段、说明、平台与类型` : ''}
          </p>
        </div>
        <button ref={closeRef} type="button" className="btn-secondary" disabled={busy}
          aria-label="关闭片段说明" onClick={onClose}>关闭</button>
      </div>

      <div className="space-y-4 p-4">
        <p id="material-details-help" className="rounded-lg border border-hairline bg-surface-subtle p-3 text-xs leading-5 text-ink-secondary">
          这里只修改这条素材的有效片段和已有资料；不会改变用途文件夹、素材身份或来源，也不发起画面分析或原声识别。
          保存后原片预览、搜索结果和后续资料读取使用同一份值。
        </p>
        {readOnly && <p role="note" className="rounded-lg border border-warn/30 bg-warn/5 p-3 text-sm text-warn">
          当前批次已冻结，只能查看；要从新输入版本开始修改。
        </p>}

        <section className="space-y-3 rounded-lg border border-hairline p-3" aria-labelledby="material-range-title">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="material-range-title" className="text-sm font-semibold text-ink">有效片段</h3>
            <p className="text-xs text-ink-secondary">
              {item.range?.ranges.length ? `人工片段版本 ${item.range.revision}` : '当前沿用分析区间'}
              {durationUs !== null ? ` · 原片 ${seconds(durationUs)} 秒` : ''}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-ink-secondary">起点（秒）
              <input aria-label="有效片段起点（秒）" type="number" min="0" step="0.001" value={start}
                disabled={readOnly || busy} onChange={event => setStart(event.target.value)}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink" />
            </label>
            <label className="text-xs text-ink-secondary">终点（秒）
              <input aria-label="有效片段终点（秒）" type="number" min="0" step="0.001" value={end}
                disabled={readOnly || busy} onChange={event => setEnd(event.target.value)}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink" />
            </label>
          </div>
          <div className="grid gap-2 rounded-lg bg-surface-subtle p-2 text-xs leading-5 text-ink-secondary sm:grid-cols-2">
            <p>正片边界：{boundaryLabel ?? '尚无边界依据'}{boundary && boundary.startUs !== null && boundary.endUs !== null
              ? `（${seconds(boundary.startUs)} – ${seconds(boundary.endUs)} 秒）` : ''}</p>
            <p>{boundary ? `${boundary.evidence.reviewed ? '已复核' : '未复核'} · ${boundary.evidence.usedAudioEvidence ? '使用了声音证据' : '仅画面证据'}` : '视觉边界依据尚未生成'}</p>
            {boundary?.evidence.startReason && <p className="sm:col-span-2">起点：{boundary.evidence.startReason}</p>}
            {boundary?.evidence.endReason && <p className="sm:col-span-2">终点：{boundary.evidence.endReason}</p>}
            {item.analysis?.frameCoverage && <p className="sm:col-span-2" data-testid="material-frame-coverage">
              全片抽帧：{frameCoverageText(item.analysis.frameCoverage)}
            </p>}
            <p>动作打点：{actionRange ? `${seconds(actionRange.inUs)} – ${seconds(actionRange.outUs)} 秒` : '没有可用动作打点'}</p>
            <p>原声清洗：{speechRange ? `${seconds(speechRange.inUs)} – ${seconds(speechRange.outUs)} 秒` : '没有已识别的清洗区间'}</p>
            {boundary?.review && <>
              <p className="sm:col-span-2" data-testid="material-boundary-review">
                复核：{boundary.review.status === 'reviewed' ? '已复核'
                  : boundary.review.status === 'uncertain' ? '复核无法确定' : '复核失败'}
                {' · '}{boundary.review.audio.used
                  ? `使用声音证据（首尾 ${boundary.review.audio.cueCount} 个词）` : '未使用声音证据'}
              </p>
              <p className="sm:col-span-2">复核前：{boundary.review.before.startUs !== null && boundary.review.before.endUs !== null
                ? `${seconds(boundary.review.before.startUs)} – ${seconds(boundary.review.before.endUs)} 秒` : '未完成'}
                {' → '}复核后：{boundary.review.after
                  ? boundary.review.after.startUs !== null && boundary.review.after.endUs !== null
                    ? `${seconds(boundary.review.after.startUs)} – ${seconds(boundary.review.after.endUs)} 秒`
                    : '未完成'
                  : boundary.review.status === 'failed' ? '维持初步边界（未复核）' : '未完成'}</p>
              {boundary.review.evidence.startReason && <p className="sm:col-span-2">复核起点：{boundary.review.evidence.startReason}</p>}
              {boundary.review.evidence.endReason && <p className="sm:col-span-2">复核终点：{boundary.review.evidence.endReason}</p>}
              {boundary.review.reason && <p className="sm:col-span-2">复核依据：{boundary.review.reason}</p>}
              {boundary.review.request?.coverage && <p className="sm:col-span-2" data-testid="material-review-coverage">
                复核抽帧：{frameCoverageText(boundary.review.request.coverage)}
              </p>}
              {boundary.review.status === 'failed' && boundary.review.message
                && <p className="sm:col-span-2">复核失败：{boundary.review.message}</p>}
            </>}
            {boundary?.status === 'incomplete' && boundary.corrections.length > 0 && <p className="sm:col-span-2 text-warn">
              未完成原因：{boundary.corrections.join('；')}
            </p>}
          </div>
          <p className="text-xs leading-5 text-ink-tertiary">
            保存时会重新核验真实媒体时长。片段必须完整包含已有动作打点和原声清洗边界；非法值会保留在输入框并说明原因。
          </p>
        </section>

        <section className="space-y-3 rounded-lg border border-hairline p-3" aria-labelledby="material-note-title">
          <h3 id="material-note-title" className="text-sm font-semibold text-ink">画面说明与已有资料</h3>
          <label className="block text-xs text-ink-secondary">画面说明
            <textarea aria-label="素材内容说明" value={description} maxLength={400} rows={3}
              disabled={readOnly || busy} onChange={event => setDescription(event.target.value)}
              className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm leading-5 text-ink" />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-ink-secondary">类别
              <input aria-label="素材类别" value={category} maxLength={100} disabled={readOnly || busy}
                onChange={event => setCategory(event.target.value)}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink" />
            </label>
            <label className="text-xs text-ink-secondary">镜头类型
              <select aria-label="素材口播标记" value={typeChoice} disabled={readOnly || busy}
                onChange={event => setTypeChoice(event.target.value as 'auto' | 'yes' | 'no')}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink">
                <option value="auto">自动（沿用当前判断）</option>
                <option value="yes">口播镜头</option>
                <option value="no">画面镜头</option>
              </select>
            </label>
            <label className="text-xs text-ink-secondary">卖点（用逗号分隔）
              <input aria-label="素材卖点" value={sellingPoints} maxLength={1440} disabled={readOnly || busy}
                onChange={event => setSellingPoints(event.target.value)}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink" />
            </label>
            <label className="text-xs text-ink-secondary">动作（用逗号分隔）
              <input aria-label="素材动作" value={actions} maxLength={1440} disabled={readOnly || busy}
                onChange={event => setActions(event.target.value)}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink" />
            </label>
          </div>
          {analysisGap.length > 0 && <div className="space-y-1 rounded-lg border border-warn/30 bg-warn/5 p-2">
            {analysisGap.map((message, index) => <p key={index} className="text-xs leading-5 text-warn">{message}</p>)}
          </div>}
        </section>

        <section className="space-y-3 rounded-lg border border-hairline p-3"
          aria-labelledby="material-speech-title" data-testid="material-speech-facts">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="material-speech-title" className="text-sm font-semibold text-ink">口播判断与实际原声</h3>
            <p className="text-xs text-ink-secondary">
              {VOICE_TYPE_LABELS[item.voiceType]} · 依据：{VOICE_SOURCE_LABELS[item.voiceTypeSource] ?? item.voiceTypeSource}
            </p>
          </div>
          <div className="grid gap-2 rounded-lg bg-surface-subtle p-3 text-xs leading-5 text-ink-secondary sm:grid-cols-2">
            <div>
              <p className="font-medium text-ink">计划口播台词</p>
              <p data-testid="material-planned-line" className="break-words">{plannedLine || '没有预写台词'}</p>
              <p className="text-ink-tertiary">拍摄前计划让演员说的话；不会被识别结果覆盖。</p>
            </div>
            <div>
              <p className="font-medium text-ink">清洗后的实际原声</p>
              <p data-testid="material-actual-speech" className="break-words">{note.speech?.text || '没有可用实际原声'}</p>
              <p className="text-ink-tertiary">
                {note.speech ? SPEECH_STATUS_LABELS[note.speech.status] : '没有原声检查记录'}
                {note.speech?.message ? `；${note.speech.message}` : ''}
              </p>
            </div>
            <div>
              <p className="font-medium text-ink">可用原声范围</p>
              <p data-testid="material-speech-range">
                {speechReference ? `${seconds(speechReference.inUs)} – ${seconds(speechReference.outUs)} 秒` : '没有可用范围'}
              </p>
              <p className="text-ink-tertiary">沿用开头倒数、结尾口令清洗后的实际说话边界。</p>
            </div>
            <div>
              <p className="font-medium text-ink">统一原声引用</p>
              {speechReference ? <>
                <p data-testid="material-speech-reference" className="break-words">{speechReference.text}</p>
                <p className="text-ink-tertiary">
                  来源：{REFERENCE_SOURCE_LABELS[speechReference.source]} · 版本 {speechReference.revision}
                  （{speechReference.algorithmVersion}）
                </p>
              </> : <p data-testid="material-speech-reference">尚未生成。没有清洗后的实际人声时不会补写引用。</p>}
            </div>
          </div>
          {note.speech?.status === 'transcribed' && item.voiceType === 'no' && !speechReference && (
            <p className="text-xs leading-5 text-warn">
              音轨里有人声，但画面明确不是对镜口播；这段文字只作背景人声事实，不作为口播原声引用。
            </p>
          )}
          {note.speech?.status === 'no_audio_stream' && (
            <p className="text-xs leading-5 text-warn">这段素材没有音轨；人物画面仍按画面用途取用，不会生成原声引用。</p>
          )}
          {note.speech?.status === 'unconfigured' && (
            <p className="text-xs leading-5 text-warn">原声服务未配置，画面与用途分析仍已保留；引用缺口会在需要原声时继续提示。</p>
          )}
          <p className="text-xs leading-5 text-ink-tertiary">
            类型、用途、计划和原声分别保存。勾选文件夹或改镜头类型不会制造原声；修改用途也不会阻止同一轮已完成的实际原声落库。
          </p>
        </section>

        <section className="space-y-2 rounded-lg border border-hairline p-3" aria-labelledby="material-classification-title">
          <h3 id="material-classification-title" className="text-sm font-semibold text-ink">自动归类结果</h3>
          {!classification
            ? <p className="text-xs leading-5 text-ink-secondary">还没开始自动归类；关闭后用「分析素材」补齐。</p>
            : classification.status === 'manual'
              ? <p className="text-xs leading-5 text-ink-secondary">人工用途优先（{classificationLabels.join('、') || '未分类'}），AI 不会覆盖。</p>
              : classification.status === 'assigned'
                ? <p className="text-xs leading-5 text-ink-secondary">已自动归入：{classificationLabels.join('、')}
                  {classification.reason ? `。${classification.reason}` : ''}</p>
                : classification.status === 'empty'
                  ? <p className="text-xs leading-5 text-ink-secondary">未分类：{classification.reason || '没有适用八类用途'}。未分类仍可取用。</p>
                  : classification.status === 'unknown'
                    ? <p className="text-xs leading-5 text-warn">候选用途不在固定词表：{classification.reason || '未识别'}。未分类仍可取用。</p>
                    : <p className="text-xs leading-5 text-fail">自动归类失败：{classification.reason || '可重新分析重试'}。画面资料已保留，关闭后用「分析素材」重试。</p>}
          {classification && classification.rejected.length > 0
            && <p className="break-words text-xs leading-5 text-ink-tertiary">未采用值：{classification.rejected.join('、')}</p>}
          <p className="text-xs leading-5 text-ink-tertiary">用途只在左侧文件夹勾选修改；这里不会启动第二次分类，也不会因归类失败删除画面资料。</p>
        </section>

        <section className="space-y-3 rounded-lg border border-hairline p-3" aria-labelledby="material-identity-title">
          <h3 id="material-identity-title" className="text-sm font-semibold text-ink">编号与平台限制</h3>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
            <label className="text-xs text-ink-secondary">编号对应来源
              <select aria-label="编号对应来源" value={bindingId} disabled={readOnly || busy}
                onChange={event => chooseBinding(event.target.value)}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink">
                {item.sources.map(source => <option key={source.bindingId} value={source.bindingId}>
                  {source.sourceName} · {source.logicalCode ?? '未编号'}
                </option>)}
              </select>
            </label>
            <label className="text-xs text-ink-secondary">素材编号
              <input aria-label="素材编号" value={code} maxLength={64} disabled={readOnly || busy}
                onChange={event => setCode(event.target.value)}
                className="mt-1 w-full rounded border border-hairline bg-surface px-2 py-2 text-sm text-ink" />
            </label>
          </div>
          <fieldset>
            <legend className="text-xs text-ink-secondary">平台限制（全不选表示不限）</legend>
            <div className="mt-2 flex flex-wrap gap-3">
              {VIRAL_PLATFORMS.map(platform => <label key={platform}
                className="inline-flex min-h-9 items-center gap-2 rounded border border-hairline px-2 text-sm text-ink">
                <input type="checkbox" checked={platforms.includes(platform)} disabled={readOnly || busy}
                  aria-label={`平台限制 ${platform}`} onChange={event => togglePlatform(platform, event.target.checked)} />
                {platform}
              </label>)}
            </div>
          </fieldset>
          <p className="text-xs leading-5 text-ink-tertiary">
            平台和镜头类型按素材身份生效，同素材其他来源读取同一个值。修改这里不会按文件夹或画面风格自动改编号、平台或类型。
          </p>
        </section>

      </div>

      <div className="sticky bottom-0 border-t border-hairline bg-surface p-4">
        {error && <div role="alert" data-testid="material-details-error"
          className={`mb-3 rounded-lg border p-3 text-sm ${phase === 'conflict'
            ? 'border-warn/30 bg-warn/5 text-warn' : 'border-fail/30 bg-fail/5 text-fail'}`}>
          <p>{phase === 'conflict' ? `跨窗口冲突：${error}` : error}</p>
          {phase === 'conflict' && <button type="button" className="btn-secondary mt-2" disabled={busy}
            onClick={onClose}>关闭并重新读取资料</button>}
        </div>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-xs text-ink-secondary">
            {busy ? '正在保存…' : dirty ? '修改只影响这条素材的对应字段' : '没有改动'}
          </span>
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>取消修改</button>
          <button type="button" className="btn-primary" disabled={busy || readOnly || !dirty}
            onClick={() => void save()}>
            {phase === 'saving' ? '保存中…' : phase === 'error' ? '重试保存' : '保存素材说明'}
          </button>
        </div>
      </div>
    </div>
  </div>;
}
