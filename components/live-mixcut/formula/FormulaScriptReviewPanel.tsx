'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormulaScriptReviewScript, FormulaScriptReviewView } from '@/lib/live-mixcut/formula/script-review';

type Filter = 'all' | 'selected';

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.message || '操作未完成，请重试');
  return body as T;
}

/**
 * A 版审脚本表（工单 05）。
 *
 * 左列找稿、勾选，右侧一次读一条完整文案；只显示文字，不出现视频、缩略图、
 * 逐句素材编号、画面说明、贴合分和换镜。底部常驻已选条数与「下一条」「去生成设置」。
 */
export default function FormulaScriptReviewPanel({
  projectId,
  batchId,
  revisionKey,
  readOnly,
  aiModelId,
  onPrepareScripts,
  onOpenSettings,
  settingsFormId,
  onSelectionSaved,
  onEditFullText,
  onSelectionDirtyChange,
  focusScriptKey,
}: {
  projectId: string;
  batchId: string;
  revisionKey: string;
  onPrepareScripts: () => void;
  readOnly: boolean;
  /** 页面最上面选的「AI 模型」；新句配镜用它。 */
  aiModelId?: string;
  onOpenSettings: () => void;
  settingsFormId: string;
  /** 勾选保存后通知生成设置重新读取。 */
  onSelectionSaved?: () => void;
  /** 打开整表修订编辑器；没有可编辑原表时返回 null。 */
  onEditFullText?: (script: FormulaScriptReviewScript) => void;
  /** 临时勾选/份数变化，父组件用于在切换页签时提示仍未保存。 */
  onSelectionDirtyChange?: (dirty: boolean) => void;
  /** 从准备脚本定位到某条已追加手写稿。 */
  focusScriptKey?: { key: string; nonce: number } | null;
}) {
  const [view, setView] = useState<FormulaScriptReviewView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [consumedFocusNonce, setConsumedFocusNonce] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const [savingText, setSavingText] = useState(false);
  const [titleDrafts, setTitleDrafts] = useState<Record<string, string>>({});
  const [savingTitle, setSavingTitle] = useState(false);
  const [pendingNotice, setPendingNotice] = useState('');
  const [pendingByScript, setPendingByScript] = useState<Record<string, string[]>>({});
  const [assigning, setAssigning] = useState(false);
  const [assignNote, setAssignNote] = useState('');
  const [selectionNotice, setSelectionNotice] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  const readingRef = useRef<HTMLDivElement>(null);
  const url = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-review?projectId=${encodeURIComponent(projectId)}`;
  const rewriteUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-rewrite?projectId=${encodeURIComponent(projectId)}`;
  const lineShotsUrl = `/api/live-mixcut/batches/${encodeURIComponent(batchId)}/formula/script-line-shots?projectId=${encodeURIComponent(projectId)}`;

  // 后台重新读取可能晚于用户的编辑落地（例如刚保存整篇改稿后客户端紧接着读一次）；
  // 未保存的勾选和份数是用户当次操作，不能被同一条脚本的读取悄悄改回去。
  // 脚本集合本身变了（重新导入/确认新稿）时仍以服务端选择为准。
  const unsavedEditsRef = useRef(false);
  const scriptKeysRef = useRef('');

  const apply = useCallback((next: FormulaScriptReviewView, keepLocalEdits = false) => {
    setView(next);
    const keys = new Set(next.scripts.map(script => script.key));
    const keySnapshot = [...keys].sort().join('\n');
    const sameScripts = keySnapshot === scriptKeysRef.current;
    scriptKeysRef.current = keySnapshot;
    if (keepLocalEdits && sameScripts) {
      setSelected(previous => new Set([...previous].filter(key => keys.has(key))));
      setCopies(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => keys.has(key))));
      setCurrentKey(current => current && keys.has(current) ? current : next.scripts[0]?.key ?? null);
      return;
    }
    if (keepLocalEdits && !sameScripts && unsavedEditsRef.current) {
      setSelectionNotice('脚本列表已更新，未保存的临时选择已按当前脚本表刷新；请核对后重新保存。');
    }
    unsavedEditsRef.current = false;
    setSelected(new Set(next.selection.items.map(item => item.key)));
    setCopies(Object.fromEntries(next.selection.items.map(item => [item.key, item.copies])));
    setCurrentKey(current => current && next.scripts.some(script => script.key === current)
      ? current : next.scripts[0]?.key ?? null);
  }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    const next = await readJson<FormulaScriptReviewView>(await fetch(url, { cache: 'no-store', signal }));
    if (!signal?.aborted) {
      apply(next, unsavedEditsRef.current);
      // 待配镜行按脚本读一次；失败不挡审稿，只在对应脚本上提示。
      void Promise.all(next.scripts.map(async script => {
        try {
          const map = await readJson<{ lines: Array<{ text: string; codes: string[]; pendingShot?: boolean }> } | null>(
            await fetch(`${rewriteUrl}&scriptKey=${encodeURIComponent(script.key)}`, { cache: 'no-store', signal }));
          // 只认保存时明确标出的待配镜行；旧批次整条公式还原出的换行不算缺画面。
          return [script.key, (map?.lines ?? []).filter(line => line.pendingShot).map(line => line.text)] as const;
        } catch { return [script.key, [] as string[]] as const; }
      })).then(entries => { if (!signal?.aborted) setPendingByScript(Object.fromEntries(entries)); });
    }
    return next;
  }, [url, rewriteUrl, apply]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void load(controller.signal).catch(err => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '无法读取审脚本表');
      });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [load, revisionKey]);

  const scripts = useMemo(() => view?.scripts ?? [], [view]);
  const matching = useMemo(() => {
    const text = query.trim().toLocaleLowerCase();
    return scripts.filter(script => {
      if (filter === 'selected' && !selected.has(script.key)) return false;
      if (!text) return true;
      return `${script.scriptNumber} ${script.title ?? ''} ${script.displayTitle} ${script.bodyText}`
        .toLocaleLowerCase().includes(text);
    });
  }, [scripts, query, filter, selected]);
  const focusKey = focusScriptKey && focusScriptKey.nonce !== consumedFocusNonce ? focusScriptKey.key : null;
  const activeKey = focusKey ?? currentKey;
  const currentIndex = matching.findIndex(script => script.key === activeKey);
  const current = matching[currentIndex] ?? matching[0] ?? null;
  const nextScript = currentIndex >= 0 ? matching[currentIndex + 1] ?? null : matching[0] ?? null;
  const locked = readOnly || !view?.editable;
  const selectedCopies = scripts.filter(script => selected.has(script.key))
    .reduce((sum, script) => sum + (script.fixedCopiesOne ? 1 : copies[script.key] ?? 1), 0);
  const selectionDirty = useMemo(() => {
    if (!view) return false;
    if (selected.size !== view.selection.items.length) return true;
    return view.selection.items.some(item => !selected.has(item.key)
      || (copies[item.key] ?? 1) !== item.copies);
  }, [view, selected, copies]);
  const titleValue = current
    ? (Object.hasOwn(titleDrafts, current.key) ? titleDrafts[current.key]! : current.title ?? '')
    : '';
  const titleChanged = Boolean(current && titleValue !== (current.title ?? ''));

  useEffect(() => {
    unsavedEditsRef.current = selectionDirty;
    onSelectionDirtyChange?.(selectionDirty);
  }, [selectionDirty, onSelectionDirtyChange]);

  function toggle(key: string, checked: boolean) {
    unsavedEditsRef.current = true;
    setSelectionNotice('');
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(key); else next.delete(key);
      return next;
    });
    setMessage('选择已修改，点「保存选择」后才用于生成。');
  }

  async function saveSelection() {
    if (!view || busy || locked) return;
    if (!view.scriptsSessionId) { setError('还没有确认的脚本表，不能保存选择。'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      const next = await readJson<FormulaScriptReviewView>(await fetch(url, {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedInputRevision: view.inputRevision,
          expectedSettingsRevision: view.settingsRevision,
          scriptsSessionId: view.scriptsSessionId,
          items: scripts.filter(script => selected.has(script.key)).map(script => ({
            key: script.key, copies: script.fixedCopiesOne ? 1 : copies[script.key] ?? 1,
          })),
        }),
      }));
      unsavedEditsRef.current = false;
      apply(next);
      setMessage(`已保存 ${next.selection.items.length} 条选择，共 ${next.totalCopies} 份；还没有开始制作。`);
      onSelectionSaved?.();
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : '选择未保存'); }
    finally { setBusy(false); }
  }

  async function continueToSettings() {
    if (!view || busy || savingText || assigning || editing || !selected.size) return;
    const changed = view.selection.items.length !== selected.size || view.selection.items.some(item =>
      !selected.has(item.key) || item.copies !== (copies[item.key] ?? 1));
    if (changed && !locked && !await saveSelection()) return;
    onOpenSettings();
  }

  function goNext() {
    if (!nextScript) return;
    setCurrentKey(nextScript.key);
    if (focusScriptKey) setConsumedFocusNonce(focusScriptKey.nonce);
    window.requestAnimationFrame(() => {
      readingRef.current?.scrollTo({ top: 0 });
      listRef.current?.querySelector<HTMLElement>(`[data-script-key="${CSS.escape(nextScript.key)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
  }

  async function saveTitle() {
    if (!view || !current || !titleChanged || savingTitle || locked) return;
    const key = current.key;
    const scriptsSessionId = view.draft?.sessionId ?? view.scriptsSessionId;
    if (!scriptsSessionId) { setError('还没有确认的脚本表，不能保存标题。'); return; }
    setSavingTitle(true); setError(''); setMessage('');
    try {
      const result = await readJson<{ changed: boolean; title: string | null; displayTitle: string }>(
        await fetch(rewriteUrl, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action: 'title',
            scriptsSessionId,
            scriptKey: key,
            title: titleValue,
            expectedRevision: view.inputRevision,
            expectedDraftRevision: view.draft?.draftRevision ?? 0,
          }),
        }),
      );
      setTitleDrafts(previous => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
      setMessage(result.changed ? '标题已单独保存；正文、已有镜头、编号和配音依据未改动。' : '标题没有变化。');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '标题未保存');
    } finally {
      setSavingTitle(false);
    }
  }

  /**
   * 保存整篇改稿：走当前脚本修订，保存不启动制作。
   * 镜头沿用、删句移镜、移动带镜由服务端按句子对齐；新句标成待配镜。
   */
  async function saveFullText() {
    if (!view || !editing || savingText || !view.scriptsSessionId) return;
    const scriptsSessionId = view.draft?.sessionId ?? view.scriptsSessionId;
    const expectedDraftRevision = view.draft?.draftRevision ?? 0;
    const target = scripts.find(script => script.key === editing.key);
    setSavingText(true); setError(''); setMessage(''); setPendingNotice('');
    try {
      const result = await readJson<{
        session: { id: string; draftRevision: number };
        map: { lines: Array<{ text: string; codes: string[]; pendingShot?: boolean }> };
        pendingLines: Array<{ text: string }>;
      }>(await fetch(rewriteUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scriptsSessionId,
          scriptKey: editing.key, text: editing.text,
          expectedRevision: view.inputRevision, expectedDraftRevision }),
      }));
      const pending = result.pendingLines.length;
      setEditing(null);
      setMessage(pending
        ? `已保存到脚本修订；有 ${pending} 句还需要配镜，配好前这条稿不能开工。`
        : target?.origin === 'manuscript'
          ? '已保存到脚本修订；标题保持独立，正文会在生成时按自动逐句配镜处理。确认整表后才会使用新稿。'
          : '已保存到脚本修订；原有镜头已按改稿顺序保留。确认整表后才会使用新稿。');
      if (pending) setPendingNotice(result.pendingLines.map(line => line.text).join('\n'));
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '改稿未保存');
    } finally { setSavingText(false); }
  }

  /** 给待配镜行排序配镜；失败或没候选时稿子不动，只显示原因。 */
  async function assignShots() {
    if (!view || !current || assigning || !view.scriptsSessionId) return;
    if (!aiModelId) { setError('先在页面最上面选「AI 模型」，才能为新句配镜。'); return; }
    setAssigning(true); setError(''); setAssignNote('');
    try {
      const result = await readJson<{
        assigned: Array<{ text: string; code: string }>;
        unresolved: Array<{ text: string; reason: string }>;
      }>(await fetch(lineShotsUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ scriptsSessionId: view.draft?.sessionId ?? view.scriptsSessionId,
          scriptKey: current.key, platform: current.platform, providerId: aiModelId }),
      }));
      setAssignNote(result.unresolved.length
        ? `还有 ${result.unresolved.length} 句没配上：${result.unresolved.map(item => `${item.text}（${item.reason}）`).join('；')}`
        : result.assigned.length ? `已为 ${result.assigned.length} 句配上：${result.assigned.map(item => `${item.text}→${item.code}`).join('；')}`
          : '这条稿没有待配镜的句子。');
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : '新句配镜未完成'); }
    finally { setAssigning(false); }
  }

  if (error && !view) return <div className="card p-4" data-testid="script-review-panel">
    <p role="alert" className="text-sm text-fail">{error}</p>
    <button type="button" className="btn-secondary mt-2" onClick={() => void load().catch(() => {})}>重新读取</button>
  </div>;
  if (!view) return <div className="card p-4 text-sm text-ink-secondary" data-testid="script-review-panel">正在读取脚本…</div>;

  // 窄窗口按列排布并整页滚动（工单 05）：只有 md+ 才锁高、内部滚动，
  // 否则底部「下一条／去生成设置」会被 overflow-hidden 裁在视口外。
  return <section className="card flex flex-col md:min-h-0 md:flex-1 md:overflow-hidden"
    aria-label="审脚本表"
    data-testid="script-review-panel">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline p-3">
      <div>
        <h2 className="text-base font-semibold text-ink">审脚本表</h2>
        <p className="mt-1 text-xs text-ink-secondary">左边找稿和勾选，右边一次读一条完整文案。这里只看文字；逐句核对画面在「检查成片」。</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="按标题或文案搜索" placeholder="按标题或文案搜索" value={query}
          onChange={event => setQuery(event.target.value)}
          className="min-w-44 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-sm text-ink" />
        <div role="group" aria-label="筛选脚本" className="flex overflow-hidden rounded-lg border border-hairline">
          {(['all', 'selected'] as const).map(value => <button key={value} type="button"
            aria-pressed={filter === value} onClick={() => setFilter(value)}
            className={`px-2.5 py-1.5 text-xs ${filter === value ? 'bg-accent/10 text-accent' : 'bg-surface text-ink-secondary'}`}>
            {value === 'all' ? '全部' : `已选 ${selected.size}`}
          </button>)}
        </div>
      </div>
    </header>
    {error && <p role="alert" className="mx-3 mt-2 text-sm text-fail">{error}</p>}
    {message && <p role="status" className="mx-3 mt-2 text-xs text-ok">{message}</p>}
    {selectionNotice && <p role="status" className="mx-3 mt-2 text-xs text-warn">{selectionNotice}</p>}
    {view.hasPendingScripts && view.draft && <div role="status"
      data-testid="script-review-pending-revision"
      className="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn/30 bg-warn/5 p-2 text-xs text-warn">
      <span>修改已保存在待确认修订；到「准备脚本」确认整表后才会用于生成。</span>
      <button type="button" className="btn-secondary text-xs" onClick={onPrepareScripts}>去确认修订</button>
    </div>}
    {view.stale && <p className="mx-3 mt-2 rounded-lg border border-warn/30 bg-warn/5 p-2 text-xs text-warn">
      脚本修订已变化，当前选择是临时全选；核对后点「保存选择」。
    </p>}
    {!scripts.length && <div className="space-y-2 p-4 text-sm text-ink-secondary">
      <p>还没有确认的脚本表。可以在「准备脚本」查看卖点、生成脚本或导入已有脚本表。</p>
      <button type="button" className="btn-secondary" onClick={onPrepareScripts}>返回准备脚本</button>
    </div>}
    {scripts.length > 0 && <div className="flex flex-col gap-0 md:min-h-0 md:flex-1 md:flex-row md:overflow-hidden"
      data-testid="script-review-body">
      <div className="flex shrink-0 flex-col border-b border-hairline md:min-h-0 md:w-72 md:border-b-0 md:border-r">
        <div className="flex items-center gap-2 border-b border-hairline p-2">
          <button type="button" className="btn-secondary text-xs" disabled={locked}
            data-testid="script-review-select-all"
            onClick={() => {
              unsavedEditsRef.current = true;
              setSelectionNotice('');
              setSelected(new Set(scripts.map(script => script.key)));
              setMessage('选择已修改，点「保存选择」后才用于生成。');
            }}>
            全选
          </button>
          <button type="button" className="btn-secondary text-xs" disabled={locked}
            data-testid="script-review-clear-all"
            onClick={() => {
              unsavedEditsRef.current = true;
              setSelectionNotice('');
              setSelected(new Set());
              setMessage('选择已修改，点「保存选择」后才用于生成。');
            }}>
            取消全选
          </button>
          <span className="ml-auto text-xs text-ink-secondary" data-testid="script-review-list-count">
            {matching.length} 条
          </span>
        </div>
        <ol ref={listRef} className="flex max-h-[30vh] flex-col overflow-auto md:block md:max-h-none md:min-h-0 md:flex-1"
          data-testid="script-review-list">
          {matching.map(script => <li key={script.key} data-script-key={script.key} className="shrink-0">
            <div className={`flex items-start gap-2 border-b border-hairline p-2 ${current?.key === script.key ? 'bg-accent/5' : ''}`}>
              <input type="checkbox" aria-label={`选择脚本 ${script.scriptNumber}`} className="mt-1"
                checked={selected.has(script.key)} disabled={locked}
                data-testid={`script-review-check-${script.scriptNumber}`}
                onChange={event => toggle(script.key, event.target.checked)} />
              <button type="button" className="min-w-0 flex-1 text-left"
                aria-current={current?.key === script.key ? 'true' : undefined}
                onClick={() => {
                  setCurrentKey(script.key);
                  if (focusScriptKey) setConsumedFocusNonce(focusScriptKey.nonce);
                }}>
                <span className="text-xs text-ink-tertiary">{script.scriptNumber} · {script.platform ?? '未设平台'}</span>
                <span className="mt-0.5 block truncate text-sm text-ink" title={script.displayTitle}
                  data-testid={`script-review-list-title-${script.scriptNumber}`}>
                  {script.displayTitle}
                </span>
              </button>
              {!script.fixedCopiesOne && <label className="ml-auto shrink-0 text-xs text-ink-secondary">份数
                <input aria-label={`脚本 ${script.scriptNumber} 份数`} type="number" min={1} max={1000}
                  className="ml-1 w-14 rounded border border-hairline px-1" disabled={locked || !selected.has(script.key)}
                  value={copies[script.key] ?? 1}
                  onChange={event => {
                    const count = event.target.valueAsNumber;
                    if (Number.isSafeInteger(count) && count > 0) {
                      unsavedEditsRef.current = true;
                      setSelectionNotice('');
                      setCopies(previous => ({ ...previous, [script.key]: count }));
                    }
                  }} />
              </label>}
            </div>
          </li>)}
          {!matching.length && <li className="p-3 text-sm text-ink-secondary">
            {filter === 'selected' ? '还没有勾选脚本。' : '没有匹配的脚本。'}
          </li>}
        </ol>
      </div>
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-hidden">
        <div ref={readingRef} className="min-h-0 flex-1 overflow-auto p-4"
          data-testid="script-review-reading">
          {current ? <>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-ink" data-testid="script-review-title">{current.displayTitle}</h3>
                <p className="mt-0.5 text-xs text-ink-tertiary">第 {current.scriptNumber} 条 · {current.platform ?? '未设平台'}</p>
              </div>
              <p className="text-xs text-ink-tertiary">
                {current.targetDurationSec != null ? `预估时长 ${current.targetDurationSec} 秒` : '预估时长未设'}
              </p>
            </div>
            {!locked && (!editing || editing.key !== current.key) && <div
              className="mt-3 rounded-lg border border-hairline bg-surface-subtle p-3"
              data-testid="script-review-title-editor">
              <label className="block text-xs text-ink-secondary">独立标题
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <input aria-label={`修改脚本 ${current.scriptNumber} 独立标题`} value={titleValue}
                    placeholder={current.displayTitle} disabled={savingTitle || savingText}
                    onChange={event => {
                      setTitleDrafts(previous => ({ ...previous, [current.key]: event.target.value }));
                      setError('');
                    }}
                    className="min-w-52 flex-1 rounded-lg border border-hairline bg-surface px-3 py-1.5 text-sm text-ink" />
                  <button type="button" className="btn-primary text-xs"
                    disabled={savingTitle || savingText || !titleChanged}
                    onClick={() => void saveTitle()}>{savingTitle ? '保存中…' : '保存标题'}</button>
                  {titleChanged && <button type="button" className="btn-secondary text-xs" disabled={savingTitle}
                    onClick={() => setTitleDrafts(previous => {
                      const next = { ...previous };
                      delete next[current.key];
                      return next;
                    })}>取消</button>}
                </div>
              </label>
              <p className="mt-1 text-xs text-ink-tertiary">
                {current.title ? '标题单独保存；不会拼到正文，也不会改变已有镜头、编号和配音依据。'
                  : '旧稿未单独填写标题，当前显示正文首句；保存后可单独修改。'}
              </p>
            </div>}
            {editing?.key === current.key ? <div className="mt-3 space-y-2">
              <label className="block text-xs text-ink-secondary">整篇文案（换行按输入保留）
                <textarea aria-label={`修改脚本 ${current.scriptNumber} 全文`} value={editing.text}
                  rows={14} maxLength={65_536} disabled={savingText}
                  onChange={event => setEditing({ key: current.key, text: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-hairline bg-surface px-3 py-2 text-[15px] leading-8 text-ink" />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-primary" disabled={savingText || !editing.text.trim()}
                  onClick={() => void saveFullText()}>{savingText ? '保存中…' : '保存全文'}</button>
                <button type="button" className="btn-secondary" disabled={savingText}
                  onClick={() => setEditing(null)}>取消</button>
                <span className="text-xs text-ink-tertiary">
                  {current.origin === 'manuscript'
                    ? '正文单独保存，不会把标题拼入正文；生成时按自动逐句配镜处理。'
                    : '改错字沿用镜头；删句移去对应镜头；新句会标成待配镜。'}
                </span>
              </div>
            </div> : <>
              <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-8 text-ink"
                data-testid="script-review-fulltext">{current.bodyText}</p>
              {pendingNotice && <p role="status" className="mt-2 whitespace-pre-wrap rounded-lg border border-warn/30 bg-warn/5 p-2 text-xs text-warn">
                待配镜：{pendingNotice}
              </p>}
              {(pendingByScript[current.key]?.length ?? 0) > 0 && <div className="mt-2 space-y-2 rounded-lg border border-warn/30 bg-warn/5 p-2"
                data-testid="script-review-pending-shots">
                <p className="text-xs text-warn">这条稿有 {pendingByScript[current.key]!.length} 句还没有画面，配好前不能开工：
                  {pendingByScript[current.key]!.join('；')}</p>
                <button type="button" className="btn-secondary text-xs" disabled={assigning || locked}
                  onClick={() => void assignShots()}>{assigning ? '正在配镜…' : '为这些句子配镜'}</button>
                {assignNote && <p role="status" className="text-xs text-ink-secondary">{assignNote}</p>}
              </div>}
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className="btn-secondary" disabled={locked}
                  onClick={() => setEditing({ key: current.key, text: current.bodyText })}>修改这条全文</button>
                {onEditFullText && current.origin !== 'manuscript' && <button type="button" className="btn-secondary" disabled={locked}
                  onClick={() => onEditFullText(current)}>按行修改</button>}
              </div>
            </>}
          </> : <p className="text-sm text-ink-secondary">左边选一条脚本开始读。</p>}
        </div>
        <form id={settingsFormId} onSubmit={event => { event.preventDefault(); void continueToSettings(); }}
          className="flex flex-wrap items-center gap-2 border-t border-hairline bg-surface p-3 md:sticky md:bottom-0 md:z-10">
          <span className="text-sm text-ink" data-testid="script-review-selected-count">
            已选 {selected.size} 条 · 共 {selectedCopies} 份
          </span>
          <button type="button" className="btn-secondary ml-auto" disabled={locked || busy}
            data-testid="script-review-save-selection"
            onClick={() => void saveSelection()}>{busy ? '保存中…' : '保存选择'}</button>
          <button type="button" className="btn-secondary" disabled={!nextScript || nextScript.key === current?.key}
            data-testid="script-review-next"
            onClick={goNext}>下一条</button>
          <button type="submit" className="btn-primary" disabled={!selected.size || busy || savingText || assigning || !!editing}
            data-testid="script-review-to-settings"
            >去生成设置</button>
        </form>
      </div>
    </div>}
  </section>;
}
