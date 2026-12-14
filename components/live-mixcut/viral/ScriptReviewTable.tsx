'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * 审脚本表（工单 08 建立）：查看配镜结果、整批重合度报告，并确认进第二步。
 * 工单 09 在这个表上加上修改：只看有标记、改文案（保存后重检查、标需要重配）、
 * 重配一行、从候选换镜头、删除某份/整条、补写几条；确认后只读，可以开新修订。
 */

interface ReviewFlagView { level: 'red' | 'yellow' | 'gray'; kind: string; text: string }
interface CandidateView { code: string; score: number; rank: number; group: string; wide: boolean; wideExperience: boolean }
interface SlotView {
  index: number; lineIndex: number; text: string; paragraph: string;
  sellingPointIds: string[]; sellingPointTitles: string[];
  kind: 'vo' | 'shot'; code: string; group: string;
  description: string; fileName: string; assetId: string; usableSeconds: number | null;
  estimatedSeconds: number; score: number | null; rank: number | null; pick: string;
  flags: ReviewFlagView[]; candidates: CandidateView[]; thumbnailUrl: string; previewUrl: string;
}
interface FilmView {
  id: string; scriptId: string; copyIndex: number; ordinal: number; copy: number; platform: string;
  templateName: string | null; status: 'planned' | 'skipped'; formula: string; codes: string[];
  estimatedSeconds: number; avgFit: number | null; flags: ReviewFlagView[]; slots: SlotView[];
  needsRerank: boolean; skipReason: string | null; skipLineIndex: number | null;
}
interface BucketView { shared: number; count: number; pct: number }
interface PairView { a: string; b: string; sameScript: boolean; overlapPct: number; sharedNonVo: number }
interface ReportView {
  filmCount: number; scriptCount: number; sharedNonVoDistribution: BucketView[]; sharedNonVoPairCount: number;
  maxSharedNonVo: number; capViolations: number; sameScriptViolations: number; openingKinds: number;
  maxShotUses: number; shotUsage: Array<{ code: string; uses: number }>; closestPairs: PairView[];
  overlapWarnings: string[]; overlapNotes: string[]; flagCounts: { red: number; yellow: number; gray: number };
}
interface BaselineView {
  filename: string; sessionId: string; filmCount: number; sharedNonVoDistribution: BucketView[];
  sharedNonVoPairCount: number; maxSharedNonVo: number; openingKinds: number; maxShotUses: number;
  closestPairs: PairView[];
}
interface ConfirmationView { id: string; sessionId: string; revision: number; confirmedAt: string }
interface ReviewWarningView {
  copyIndex: number; ordinal: number; code: string; message: string; level: 'yellow' | 'gray';
}
interface EditOptionsView {
  canEdit: boolean; canRevise: boolean; rerankCopyIndexes: number[]; platforms: string[];
  copies: number; unusedTemplatesByPlatform: Partial<Record<string, number>>;
}
interface ReviewView {
  runId: string | null;
  state: 'empty' | 'needs_schedule' | 'scheduled' | 'stale' | 'confirmed';
  readyScriptCount: number; readyCopyCount: number; scheduledAt: string | null;
  model: { id: string; name: string; model: string } | null;
  films: FilmView[]; report: ReportView | null; importedBaseline: BaselineView | null;
  confirmation: ConfirmationView | null; canSchedule: boolean; canConfirm: boolean;
  /** 写稿验稿留下的黄/灰提示：「口播＋后文」断裂、撤下口播等，带行号和原因。 */
  warnings?: ReviewWarningView[];
  edit: EditOptionsView | null; message: string;
  calls?: number; cachedScripts?: number;
}
type ModelView = { id: string; name: string; model: string };
interface ReviewResponse extends ReviewView { models?: ModelView[] }
interface EditResponse {
  view: ReviewResponse;
  message?: string;
  models?: ModelView[];
  calls?: number;
  cachedScripts?: number;
  written?: number;
  revisionSessionId?: string;
}

interface Props {
  embeddedEditor?: boolean;
  projectId: string;
  batchId: string;
  readOnly: boolean;
  /** 确认后通知外壳重新读资料版本，第二步的脚本列表才能刷新出来。 */
  onInputChanged?: () => void;
  /** 页面最上面选的「AI 模型」（工单 13）；配镜、重配、补写都用它。空字符串表示还没选。 */
  aiModelId: string;
  /** 配镜或修改进行中时锁住「AI 模型」，停了才能换。 */
  onModelLock?: (source: string, locked: boolean) => void;
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { message?: string }).message || '操作失败，请重试');
  return body as T;
}

function flagClass(level: ReviewFlagView['level']): string {
  if (level === 'red') return 'text-fail';
  if (level === 'yellow') return 'text-warn';
  return 'text-ink-tertiary';
}

function flagLabel(level: ReviewFlagView['level']): string {
  if (level === 'red') return '红';
  if (level === 'yellow') return '黄';
  return '灰';
}

function bucketText(buckets: readonly BucketView[]): string {
  return buckets.map(bucket => `${bucket.shared === 3 ? '3+' : bucket.shared} 个 ${bucket.pct}%`).join(' · ');
}

function formatSeconds(seconds: number): string {
  return `${Math.round(seconds * 10) / 10} 秒`;
}

/** 有任一档标记（红/黄/灰）就算「有标记」。 */
function hasFlags(film: FilmView): boolean {
  return film.flags.length > 0 || film.slots.some(slot => slot.flags.length > 0);
}

function ReportBlock({ report, baseline }: { report: ReportView; baseline: BaselineView | null }) {
  return <div className="rounded-lg border border-hairline bg-surface-subtle p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-ink">整批重合度报告</h3>
      <span className="text-xs text-ink-tertiary">重合度不等于平台查重结果</span>
    </div>
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      <div className="rounded border border-hairline bg-surface p-2">
        <p className="text-xs font-medium text-ink">本批 AI 脚本</p>
        <p className="mt-1 text-ink-secondary">
          成片 {report.filmCount} 条（{report.scriptCount} 条文案）· 不同文案两两 {report.sharedNonVoPairCount} 对
        </p>
        <p className="text-ink-secondary">共用非口播镜头分布：{bucketText(report.sharedNonVoDistribution)}</p>
        <p className="text-ink-secondary">
          最多共用 {report.maxSharedNonVo} 个 · 开场 {report.openingKinds} 种 · 单个镜头最多 {report.maxShotUses} 次
        </p>
        {(report.capViolations > 0 || report.sameScriptViolations > 0) && <p className="text-fail">
          {report.capViolations > 0 ? `超出查重上限 ${report.capViolations} 对` : ''}
          {report.capViolations > 0 && report.sameScriptViolations > 0 ? '；' : ''}
          {report.sameScriptViolations > 0 ? `同文案份次共用超过一半 ${report.sameScriptViolations} 对` : ''}
        </p>}
        <p className="mt-1 text-xs text-ink-tertiary">
          标记：红 {report.flagCounts.red} · 黄 {report.flagCounts.yellow} · 灰 {report.flagCounts.gray}
        </p>
      </div>
      {baseline ? <div className="rounded border border-hairline bg-surface p-2">
        <p className="text-xs font-medium text-ink">导入脚本表（{baseline.filename}）</p>
        <p className="mt-1 text-ink-secondary">
          成片 {baseline.filmCount} 条 · 不同文案两两 {baseline.sharedNonVoPairCount} 对
        </p>
        <p className="text-ink-secondary">共用非口播镜头分布：{bucketText(baseline.sharedNonVoDistribution)}</p>
        <p className="text-ink-secondary">
          最多共用 {baseline.maxSharedNonVo} 个 · 开场 {baseline.openingKinds} 种 · 单个镜头最多 {baseline.maxShotUses} 次
        </p>
      </div> : <div className="rounded border border-dashed border-hairline bg-surface p-2 text-xs text-ink-tertiary">
        这个批次没有导入过脚本表，没有可并列的基线数字。
      </div>}
    </div>
    {report.overlapWarnings.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-warn">
      {report.overlapWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
    </ul>}
    {report.overlapNotes.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-ink-tertiary">
      {report.overlapNotes.map((note, index) => <li key={index}>{note}</li>)}
    </ul>}
  </div>;
}

function FilmCard({ film, editable, busy, hasModel, onSaveLine, onRerank, onSwap, onDelete }: {
  film: FilmView;
  editable: boolean;
  busy: boolean;
  hasModel: boolean;
  onSaveLine: (copyIndex: number, lineIndex: number, text: string) => Promise<boolean>;
  onRerank: (copyIndex: number) => void;
  onSwap: (copyIndex: number, ordinal: number, lineIndex: number, code: string) => void;
  onDelete: (copyIndex: number, ordinal?: number) => void;
}) {
  const [editing, setEditing] = useState<{ lineIndex: number; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [swapChoice, setSwapChoice] = useState<Record<number, string>>({});
  const canEdit = editable && film.status === 'planned';

  async function save() {
    if (!editing || saving || busy) return;
    setSaving(true);
    const saved = await onSaveLine(film.copyIndex, editing.lineIndex, editing.text);
    setSaving(false);
    if (saved) setEditing(null);
  }

  return <section className="rounded-lg border border-hairline bg-surface" data-film-id={film.id}
    data-copy-index={film.copyIndex} data-copy={film.copy}>
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hairline px-3 py-2 text-xs text-ink-tertiary">
      <span className="text-sm font-medium text-ink">第 {film.copyIndex} 条 · 第 {film.copy} 份</span>
      <span>{film.platform}</span>
      <span>模板：{film.templateName || '—'}</span>
      <span>预估 {formatSeconds(film.estimatedSeconds)}</span>
      <span>公式：<code className="text-ink">{film.formula || '—'}</code></span>
      {film.avgFit !== null && <span>平均贴合 {film.avgFit}</span>}
      {film.needsRerank && <span className="rounded border border-warn px-1 text-warn">需要重新配镜</span>}
      {film.flags.map((flag, index) => <span key={index} className={flagClass(flag.level)}>{flagLabel(flag.level)}：{flag.text}</span>)}
      {canEdit && <span className="flex-1" />}
      {canEdit && film.needsRerank && <button type="button" className="btn-secondary"
        aria-label={`重新配镜第 ${film.copyIndex} 条第 ${film.copy} 份`}
        disabled={busy || !hasModel} onClick={() => onRerank(film.copyIndex)}>重新配镜这一行</button>}
      {canEdit && <button type="button" className="btn-secondary"
        aria-label={`删除第 ${film.copyIndex} 条第 ${film.copy} 份`}
        disabled={busy} onClick={() => onDelete(film.copyIndex, film.ordinal)}>删除这一份</button>}
      {canEdit && film.ordinal === 0 && <button type="button" className="btn-secondary"
        aria-label={`删除第 ${film.copyIndex} 条整条文案`}
        disabled={busy} onClick={() => onDelete(film.copyIndex)}>删除整条文案</button>}
    </header>
    {film.status === 'skipped' ? <p className="px-3 py-3 text-sm text-warn">
      这一份少出：{film.skipReason ?? '没有配出满足规矩的镜头'}
      {film.skipLineIndex !== null ? `（卡在第 ${film.skipLineIndex + 1} 行）` : ''}
    </p> : <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead><tr className="border-b border-hairline text-xs text-ink-secondary">
          <th className="w-10 p-2">行</th><th className="min-w-48 p-2">文案</th>
          <th className="min-w-56 p-2">配的镜头</th><th className="w-24 p-2">贴合分</th><th className="min-w-40 p-2">标记</th>
        </tr></thead>
        <tbody>
          {film.slots.map(slot => <tr key={slot.index} className="border-b border-hairline align-top">
            <td className="p-2 text-xs text-ink-tertiary">{slot.index + 1}</td>
            <td className="p-2">
              {editing?.lineIndex === slot.lineIndex ? <div className="space-y-1">
                <textarea aria-label={`第 ${film.copyIndex} 条文案第 ${slot.index + 1} 行`}
                  value={editing.text} rows={2} maxLength={300} disabled={saving || busy}
                  onChange={event => setEditing({ lineIndex: slot.lineIndex, text: event.target.value })}
                  className="w-full rounded border border-hairline bg-surface px-2 py-1 text-sm text-ink" />
                <div className="flex gap-2">
                  <button type="button" className="btn-primary" disabled={saving || busy || !editing.text.trim()}
                    onClick={() => void save()}>保存文案</button>
                  <button type="button" className="btn-secondary" disabled={saving || busy}
                    onClick={() => setEditing(null)}>取消</button>
                </div>
              </div> : <>
                <p className="whitespace-pre-wrap break-words text-ink">{slot.text}</p>
                <p className="mt-1 text-xs text-ink-secondary">
                  卖点依据：{slot.sellingPointTitles.length ? slot.sellingPointTitles.join('、') : '无'}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-tertiary">
                  <span>{slot.paragraph}{slot.kind === 'vo' ? ' · 口播台词' : ''}</span>
                  {canEdit && <button type="button" className="text-accent underline"
                    aria-label={`改第 ${film.copyIndex} 条第 ${film.copy} 份第 ${slot.index + 1} 行文案`}
                    disabled={busy} onClick={() => setEditing({ lineIndex: slot.lineIndex, text: slot.text })}>改文案</button>}
                </p>
              </>}
            </td>
            <td className="p-2">
              <div className="flex items-start gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- 本地缩略图走现有素材接口，不用 Next 图片优化 */}
                <img src={slot.thumbnailUrl} alt={`镜头 ${slot.code} 缩略图`} loading="lazy"
                  className="h-14 w-20 shrink-0 rounded object-cover" />
                <div className="min-w-0">
                  <p className="font-medium text-ink">
                    {slot.code}
                    {slot.group && <span className="ml-1 rounded bg-surface-subtle px-1 text-xs text-ink-secondary">{slot.group}</span>}
                  </p>
                  <p className="truncate text-xs text-ink-secondary" title={slot.description}>{slot.description || '（无画面描述）'}</p>
                  <p className="text-xs text-ink-tertiary">
                    有效片段 {slot.usableSeconds === null ? '未知' : formatSeconds(slot.usableSeconds)} · 配音约 {formatSeconds(slot.estimatedSeconds)}
                  </p>
                  <a href={slot.previewUrl} target="_blank" rel="noreferrer" className="text-xs text-accent underline">预览</a>
                  {canEdit && slot.kind === 'shot' && slot.candidates.length > 0 && <div className="mt-1 flex flex-wrap items-center gap-1">
                    <select aria-label={`第 ${film.copyIndex} 条第 ${film.copy} 份第 ${slot.index + 1} 行的候选镜头`}
                      className="max-w-40 rounded border border-hairline bg-surface px-1 py-0.5 text-xs text-ink"
                      value={swapChoice[slot.index] ?? ''} disabled={busy}
                      onChange={event => setSwapChoice(current => ({ ...current, [slot.index]: event.target.value }))}>
                      <option value="">候选镜头</option>
                      {slot.candidates.map(candidate => <option key={candidate.code} value={candidate.code}>
                        {candidate.code} · {candidate.score} 分
                      </option>)}
                    </select>
                    <button type="button" className="text-xs text-accent underline"
                      aria-label={`换第 ${film.copyIndex} 条第 ${film.copy} 份第 ${slot.index + 1} 行的镜头`}
                      disabled={busy || !swapChoice[slot.index] || swapChoice[slot.index] === slot.code}
                      onClick={() => onSwap(film.copyIndex, film.ordinal, slot.lineIndex, swapChoice[slot.index]!)}>换镜头</button>
                  </div>}
                </div>
              </div>
            </td>
            <td className="p-2 text-xs text-ink-secondary">
              {slot.kind === 'vo' ? '口播原声' : slot.score === null ? '—' : <>
                <p className="text-ink">{slot.score} 分</p>
                <p className="text-ink-tertiary">{slot.rank ? `第 ${slot.rank} 名` : '备用镜头'}</p>
              </>}
            </td>
            <td className="p-2">
              {slot.flags.length === 0 ? <span className="text-xs text-ink-tertiary">—</span> : <ul className="space-y-0.5 text-xs">
                {slot.flags.map((flag, index) => <li key={index} className={flagClass(flag.level)}>
                  <span className="mr-1 rounded border border-current px-1">{flagLabel(flag.level)}</span>{flag.text}
                </li>)}
              </ul>}
            </td>
          </tr>)}
        </tbody>
      </table>
    </div>}
  </section>;
}

export default function ScriptReviewTable({ projectId, batchId, readOnly, onInputChanged, aiModelId, onModelLock, embeddedEditor }: Props) {
  const [view, setView] = useState<ReviewResponse | null>(null);
  const providerId = aiModelId;
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [supplementPlatform, setSupplementPlatform] = useState('');
  const [supplementCount, setSupplementCount] = useState('1');
  const controllerRef = useRef<AbortController | null>(null);
  const query = `projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const baseUrl = `/api/live-mixcut/viral/review?${query}`;
  const confirmUrl = `/api/live-mixcut/viral/review/confirm?${query}`;
  const editUrl = `/api/live-mixcut/viral/review/edits?${query}`;

  const apply = useCallback((next: ReviewResponse) => {
    setView(next);
    setSupplementPlatform(current => next.edit?.platforms.includes(current) ? current : (next.edit?.platforms[0] ?? ''));
  }, []);

  // 配镜、重配、补写进行中时锁住「AI 模型」；卸载时放开。
  useEffect(() => { onModelLock?.('script-review', busy); }, [busy, onModelLock]);
  useEffect(() => () => onModelLock?.('script-review', false), [onModelLock]);

  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await readJson<ReviewResponse>(await fetch(baseUrl, { cache: 'no-store', signal }));
    apply(next);
  }, [baseUrl, apply]);

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    const timer = setTimeout(() => {
      void load(controller.signal).catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取审脚本表失败');
      });
    }, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [load]);

  /** 审表上的修改都走同一个接口；返回最新视图。 */
  const runEdit = useCallback(async (action: string, payload: Record<string, unknown>,
    method: 'PATCH' | 'POST' = 'PATCH'): Promise<boolean> => {
    if (busy) return false;
    setBusy(true); setError(''); setMessage('');
    try {
      const body = await readJson<EditResponse>(await fetch(editUrl, {
        method, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, ...payload }),
      }));
      apply(body.view);
      setMessage(body.message ?? '已保存');
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
      return false;
    } finally { setBusy(false); }
  }, [apply, busy, editUrl]);

  async function schedule() {
    if (!view?.canSchedule || busy || readOnly) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const next = await readJson<ReviewResponse>(await fetch(baseUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerId }),
      }));
      apply(next);
      setMessage(`已配镜：调用模型 ${next.calls ?? 0} 条，缓存命中 ${next.cachedScripts ?? 0} 条。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '配镜失败，请重试');
    } finally { setBusy(false); }
  }

  async function confirm() {
    if (!view?.canConfirm || confirming || readOnly) return;
    setConfirming(true); setError(''); setMessage('');
    try {
      const result = await readJson<{ view: ReviewView; created: boolean }>(await fetch(confirmUrl, { method: 'POST' }));
      apply(result.view);
      setMessage(result.created
        ? '已确认。第二步的「脚本与口播」会列出这些脚本，每行固定 1 份。'
        : '这批已经确认过了，直接使用已有的确认记录。');
      onInputChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '确认失败，请重试');
    } finally { setConfirming(false); }
  }

  const planned = useMemo(() => view?.films.filter(film => film.status === 'planned') ?? [], [view]);
  const skipped = useMemo(() => view?.films.filter(film => film.status === 'skipped') ?? [], [view]);
  const shown = useMemo(() => onlyFlagged ? planned.filter(hasFlags) : planned, [onlyFlagged, planned]);
  const flaggedCount = useMemo(() => planned.filter(hasFlags).length, [planned]);
  const editable = Boolean(view && view.state === 'scheduled' && view.edit?.canEdit && !readOnly);
  const hasModel = Boolean(providerId);
  const supplementNumber = Math.max(1, Math.min(5, Math.floor(Number(supplementCount) || 1)));
  const unusedTemplates = view?.edit?.unusedTemplatesByPlatform[supplementPlatform] ?? 0;
  const canSupplement = editable && hasModel && Boolean(view?.edit)
    && supplementNumber <= unusedTemplates && Boolean(supplementPlatform);

  return <div className="card space-y-3 p-4" data-testid="viral-review-panel">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold text-ink">{embeddedEditor ? '编辑脚本' : '审脚本表'}</h2>
        <p className="mt-1 text-sm text-ink-secondary">
          确认前先在这里看每条成片的文案、配的镜头、贴合分、卖点依据和查重情况；可以直接改文案、换镜头、删掉不满意的那一份，缺的补写几条。
        </p>
      </div>
      <div className="flex items-center gap-2">
        {view?.scheduledAt && <span className="text-xs text-ink-tertiary">配镜于 {new Date(view.scheduledAt).toLocaleString('zh-CN')}</span>}
        <button type="button" className="btn-secondary" disabled={busy || confirming}
          onClick={() => void load().catch(err => setError(err instanceof Error ? err.message : '刷新失败'))}>刷新</button>
      </div>
    </div>

    {!view && <p role="status" className="text-sm text-ink-secondary">正在读取审脚本表…</p>}
    {view && <p className="text-sm text-ink-secondary">{view.message}</p>}

    {view && (view.warnings?.length ?? 0) > 0 && <div className="space-y-1 rounded-lg border border-hairline bg-surface-subtle p-3"
      data-testid="review-copy-warnings">
      <p className="text-sm text-ink">写稿验稿提示</p>
      <ul className="space-y-0.5 text-xs">
        {view.warnings!.map((warning, index) => <li key={`${warning.copyIndex}-${warning.code}-${index}`}
          className={warning.level === 'gray' ? 'text-ink-tertiary' : 'text-warn'}>
          第 {warning.copyIndex} 条{warning.ordinal > 0 ? `第 ${warning.ordinal + 1} 份` : ''}：{warning.message}
        </li>)}
      </ul>
    </div>}

    {view && (view.state === 'needs_schedule' || view.state === 'stale') && <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3">
      <p className="text-sm text-ink">
        已写好 {view.readyCopyCount} 条文案（{view.readyScriptCount} 行）。
        {view.state === 'stale' ? '配镜之后文案或份次有变化，需要重新配镜。' : '配镜会每条文案调用一次文本模型；同样的文案和素材第二次不再调用。'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {!providerId && <span className="text-sm text-warn">先在页面最上面选「AI 模型」，才能配镜。</span>}
        <button type="button" className="btn-primary" disabled={!view.canSchedule || readOnly || busy || !providerId}
          onClick={() => void schedule()}>
          {busy ? '正在配镜…' : view.state === 'stale' ? '重新配镜' : '开始配镜'}
        </button>
      </div>
    </div>}

    {editable && <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3">
      <div className="flex flex-wrap items-center gap-2">
        {!providerId && <span className="text-xs text-warn">重配和补写要用模型：先在页面最上面选「AI 模型」。</span>}
        <span className="text-xs text-ink-tertiary">改文案不花钱；重配这一行只为这条文案调一次排序。</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline pt-2">
        <span className="text-sm text-ink">补写几条</span>
        <select aria-label="补写平台" className="rounded border border-hairline bg-surface px-2 py-1 text-sm"
          value={supplementPlatform} disabled={busy}
          onChange={event => setSupplementPlatform(event.target.value)}>
          {(view?.edit?.platforms ?? []).map(platform => <option key={platform} value={platform}>{platform}</option>)}
        </select>
        <label className="text-sm text-ink">条数
          <input aria-label="补写条数" type="number" min={1} max={5} value={supplementCount} disabled={busy}
            onChange={event => setSupplementCount(event.target.value)}
            className="ml-1 w-16 rounded border border-hairline bg-surface px-2 py-1 text-sm" />
        </label>
        <button type="button" className="btn-secondary" disabled={busy || !canSupplement}
          onClick={() => void runEdit('supplement', { platform: supplementPlatform, count: supplementNumber, providerId }, 'POST')}>
          补写并自动配镜
        </button>
        <span className="text-xs text-ink-tertiary">
          {supplementPlatform || '所选平台'}还有 {unusedTemplates} 个未用模板。
        </span>
      </div>
    </div>}

    {view?.report && <ReportBlock report={view.report} baseline={view.importedBaseline} />}

    {planned.length > 0 && <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">成片与配镜</h3>
        <span className="text-xs text-ink-tertiary">
          图例：红=必须处理，黄=要看，灰=知道就行{skipped.length ? ` · ${skipped.length} 份少出` : ''}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center gap-1 text-sm text-ink">
          <input type="checkbox" aria-label="只看有标记的" checked={onlyFlagged}
            onChange={event => setOnlyFlagged(event.target.checked)} />
          只看有标记的
        </label>
        <span className="text-xs text-ink-secondary" data-testid="review-filter-count">
          共 {planned.length} 条成片，显示 {shown.length} 条{onlyFlagged ? `（有标记的 ${flaggedCount} 条）` : ''}
        </span>
      </div>
      {shown.map(film => <FilmCard key={`${film.id}-${film.ordinal}`} film={film}
        editable={editable} busy={busy} hasModel={hasModel}
        onSaveLine={async (copyIndex, lineIndex, text) => runEdit('edit_line', { copyIndex, lineIndex, text })}
        onRerank={copyIndex => void runEdit('rerank', { copyIndex, providerId })}
        onSwap={(copyIndex, ordinal, lineIndex, code) => void runEdit('swap_shot', { copyIndex, ordinal, lineIndex, code })}
        onDelete={(copyIndex, ordinal) => void runEdit('delete', { copyIndex, ...(ordinal === undefined ? {} : { ordinal }) })} />)}
      {!shown.length && <p className="text-sm text-ink-secondary">没有带标记的成片。</p>}
      {skipped.length > 0 && !onlyFlagged && <div className="space-y-2">
        <h4 className="text-xs font-semibold text-ink-secondary">少出的份次</h4>
        {skipped.map(film => <FilmCard key={`${film.id}-${film.ordinal}`} film={film}
          editable={editable} busy={busy} hasModel={hasModel}
          onSaveLine={async (copyIndex, lineIndex, text) => runEdit('edit_line', { copyIndex, lineIndex, text })}
          onRerank={copyIndex => void runEdit('rerank', { copyIndex, providerId })}
          onSwap={(copyIndex, ordinal, lineIndex, code) => void runEdit('swap_shot', { copyIndex, ordinal, lineIndex, code })}
          onDelete={(copyIndex, ordinal) => void runEdit('delete', { copyIndex, ...(ordinal === undefined ? {} : { ordinal }) })} />)}
      </div>}
    </div>}

    {!embeddedEditor && view && (view.state === 'scheduled' || view.state === 'confirmed') && <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn-primary" disabled={!view.canConfirm || readOnly || confirming} onClick={() => void confirm()}>
        {confirming ? '正在确认…' : view.state === 'confirmed' ? '已确认' : '确认这批 AI 脚本'}
      </button>
      {view.edit && view.edit.rerankCopyIndexes.length > 0 && <span className="text-xs text-warn" data-testid="review-rerank-confirm-hint">
        还有 {view.edit.rerankCopyIndexes.length} 条需要重新配镜，确认后按当前镜头生成。
      </span>}
      {view.confirmation && <span className="text-xs text-ink-secondary">
        已确认进脚本导入（第 {view.confirmation.revision} 版，{new Date(view.confirmation.confirmedAt).toLocaleString('zh-CN')}）；第二步照常选片、定声音和包装。
      </span>}
    </div>}

    {view?.state === 'confirmed' && <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3">
      <p className="text-sm text-ink">已确认，审表不能直接改。</p>
      <p className="text-xs text-ink-secondary">确认后再改要开新修订，沿用现有脚本修订的做法：旧确认版本和已经开始的批次都不受影响。</p>
      <button type="button" className="btn-secondary" disabled={readOnly || busy || !view.edit?.canRevise}
        onClick={() => void runEdit('revise', {})}>开新修订再改</button>
    </div>}

    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
  </div>;
}
