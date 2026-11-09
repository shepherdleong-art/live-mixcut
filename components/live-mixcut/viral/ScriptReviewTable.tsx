'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * 审脚本表（工单 08）：只读查看配镜结果、整批重合度报告，并确认进第二步。
 * 修改（改文案、换镜头、删除、补写）由工单 09 在这个表上继续做。
 */

interface ReviewFlagView { level: 'red' | 'yellow' | 'gray'; kind: string; text: string }
interface CandidateView { code: string; score: number; rank: number; group: string; wide: boolean; wideExperience: boolean }
interface SlotView {
  index: number; text: string; paragraph: string; kind: 'vo' | 'shot'; code: string; group: string;
  description: string; fileName: string; assetId: string; usableSeconds: number | null;
  estimatedSeconds: number; score: number | null; rank: number | null; pick: string;
  flags: ReviewFlagView[]; candidates: CandidateView[]; thumbnailUrl: string; previewUrl: string;
}
interface FilmView {
  id: string; scriptId: string; copyIndex: number; ordinal: number; copy: number; platform: string;
  templateName: string | null; status: 'planned' | 'skipped'; formula: string; codes: string[];
  estimatedSeconds: number; avgFit: number | null; flags: ReviewFlagView[]; slots: SlotView[];
  skipReason: string | null; skipLineIndex: number | null;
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
interface ReviewView {
  runId: string | null;
  state: 'empty' | 'needs_schedule' | 'scheduled' | 'stale' | 'confirmed';
  readyScriptCount: number; readyCopyCount: number; scheduledAt: string | null;
  model: { id: string; name: string; model: string } | null;
  films: FilmView[]; report: ReportView | null; importedBaseline: BaselineView | null;
  confirmation: ConfirmationView | null; canSchedule: boolean; canConfirm: boolean; message: string;
  calls?: number; cachedScripts?: number;
}
interface ReviewResponse extends ReviewView { models?: Array<{ id: string; name: string; model: string }> }

interface Props {
  projectId: string;
  batchId: string;
  readOnly: boolean;
  /** 确认后通知外壳重新读资料版本，第二步的脚本列表才能刷新出来。 */
  onInputChanged?: () => void;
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

function FilmCard({ film }: { film: FilmView }) {
  return <section className="rounded-lg border border-hairline bg-surface" data-film-id={film.id}>
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hairline px-3 py-2 text-xs text-ink-tertiary">
      <span className="text-sm font-medium text-ink">第 {film.copyIndex} 条 · 第 {film.copy} 份</span>
      <span>{film.platform}</span>
      <span>模板：{film.templateName || '—'}</span>
      <span>预估 {formatSeconds(film.estimatedSeconds)}</span>
      <span>公式：<code className="text-ink">{film.formula || '—'}</code></span>
      {film.avgFit !== null && <span>平均贴合 {film.avgFit}</span>}
      {film.flags.map((flag, index) => <span key={index} className={flagClass(flag.level)}>{flagLabel(flag.level)}：{flag.text}</span>)}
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
              <p className="whitespace-pre-wrap break-words text-ink">{slot.text}</p>
              <p className="mt-1 text-xs text-ink-tertiary">
                {slot.paragraph}{slot.kind === 'vo' ? ' · 口播台词' : ''}
              </p>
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

export default function ScriptReviewTable({ projectId, batchId, readOnly, onInputChanged }: Props) {
  const [view, setView] = useState<ReviewResponse | null>(null);
  const [models, setModels] = useState<Array<{ id: string; name: string; model: string }>>([]);
  const [providerId, setProviderId] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const controllerRef = useRef<AbortController | null>(null);
  const query = `projectId=${encodeURIComponent(projectId)}&batchId=${encodeURIComponent(batchId)}`;
  const baseUrl = `/api/live-mixcut/viral/review?${query}`;
  const confirmUrl = `/api/live-mixcut/viral/review/confirm?${query}`;

  const apply = useCallback((next: ReviewResponse) => {
    setView(next);
    setModels(next.models ?? []);
    setProviderId(current => current || next.models?.[0]?.id || '');
  }, []);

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
      apply({ ...result.view, models });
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

  return <div className="card space-y-3 p-4" data-testid="viral-review-panel">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold text-ink">审脚本表</h2>
        <p className="mt-1 text-sm text-ink-secondary">
          确认前先在这里看每条成片的文案、配的镜头、贴合分、卖点依据和查重情况。本版本只能看，不能改。
        </p>
      </div>
      <div className="flex items-center gap-2">
        {view?.scheduledAt && <span className="text-xs text-ink-tertiary">配镜于 {new Date(view.scheduledAt).toLocaleString('zh-CN')}</span>}
        <button type="button" className="btn-secondary" disabled={busy || confirming}
          onClick={() => void load().catch(err => setError(err instanceof Error ? err.message : '刷新失败'))}>刷新</button>
      </div>
    </div>

    {!view && <p role="status" className="text-sm text-ink-secondary">正在读取审脚本表…</p>}
    {view && <p className={view.state === 'empty' ? 'text-sm text-ink-secondary' : 'text-sm text-ink-secondary'}>{view.message}</p>}

    {view && (view.state === 'needs_schedule' || view.state === 'stale') && <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle p-3">
      <p className="text-sm text-ink">
        已写好 {view.readyCopyCount} 条文案（{view.readyScriptCount} 行）。
        {view.state === 'stale' ? '配镜之后文案或份次有变化，需要重新配镜。' : '配镜会每条文案调用一次文本模型；同样的文案和素材第二次不再调用。'}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm text-ink">配镜用的文本模型
          <select aria-label="配镜用的文本模型" className="ml-2 rounded border border-hairline bg-surface px-2 py-1 text-sm"
            value={providerId} disabled={readOnly || busy}
            onChange={event => setProviderId(event.target.value)}>
            {models.map(item => <option key={item.id} value={item.id}>{item.name} · {item.model}</option>)}
          </select>
        </label>
        {!models.length && <span className="text-sm text-fail">还没有可用的文本模型，请先到设置里配置</span>}
        <button type="button" className="btn-primary" disabled={!view.canSchedule || readOnly || busy || !providerId}
          onClick={() => void schedule()}>
          {busy ? '正在配镜…' : view.state === 'stale' ? '重新配镜' : '开始配镜'}
        </button>
      </div>
    </div>}

    {view?.report && <ReportBlock report={view.report} baseline={view.importedBaseline} />}

    {planned.length > 0 && <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">成片与配镜</h3>
        <span className="text-xs text-ink-tertiary">
          共 {planned.length} 条成片{skipped.length ? ` · ${skipped.length} 份少出` : ''} · 图例：红=必须处理，黄=要看，灰=知道就行
        </span>
      </div>
      {planned.map(film => <FilmCard key={`${film.id}-${film.ordinal}`} film={film} />)}
      {skipped.length > 0 && <div className="space-y-2">
        <h4 className="text-xs font-semibold text-ink-secondary">少出的份次</h4>
        {skipped.map(film => <FilmCard key={`${film.id}-${film.ordinal}`} film={film} />)}
      </div>}
    </div>}

    {view && (view.state === 'scheduled' || view.state === 'confirmed') && <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="btn-primary" disabled={!view.canConfirm || readOnly || confirming} onClick={() => void confirm()}>
        {confirming ? '正在确认…' : view.state === 'confirmed' ? '已确认' : '确认这批 AI 脚本'}
      </button>
      {view.confirmation && <span className="text-xs text-ink-secondary">
        已确认进脚本导入（第 {view.confirmation.revision} 版，{new Date(view.confirmation.confirmedAt).toLocaleString('zh-CN')}）；第二步照常选片、定声音和包装。
      </span>}
    </div>}

    {error && <p role="alert" className="text-sm text-fail">{error}</p>}
    {message && <p role="status" className="text-sm text-ok">{message}</p>}
  </div>;
}
