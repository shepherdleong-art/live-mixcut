'use client';

import type { ReviewGuidanceCandidate, ReviewGuidanceLine, ReviewGuidanceMarker } from '@/lib/live-mixcut/formula/review-guidance';
import type { ReviewReturnInspectorTab, SelectionTarget, UnifiedFilmState } from './types';
import {
  describeGuidanceModification, guidanceCandidateKey, guidanceLineAtTime, guidanceLineForSelection,
  matchDraftCandidateKey, resolveMatchAdoption, type MatchDraft, type MatchSide,
} from './review-ui-state';

// audio 沿用既有检查成片右侧页签「配音BGM」的旧产品名（见 BatchReviewInspectorDock 与既有 Playwright 入口），
// 不因 GLOSSARY 的用语建议（避免 BGM）单改这一处造成同一按钮两个名字、破坏既有用户可见一致性与验收脚本。
const TAB_LABEL: Record<ReviewReturnInspectorTab, string> = {
  packaging: '包装', subtitle: '字幕', picture: '画面', cover: '封面', audio: '配音BGM',
};

function sec(us: number): string {
  return (us / 1_000_000).toFixed(2);
}

function range(startUs: number, endUs: number): string {
  return `${sec(startUs)}–${sec(endUs)}s`;
}

function needText(need: ReviewGuidanceLine['need']): string {
  const parts = [
    need.subject ? `主体 ${need.subject}` : null,
    need.action ? `动作 ${need.action}` : need.detail ? `细节 ${need.detail}` : null,
    need.location ? `位置 ${need.location}` : null,
    need.beforeStates?.length ? `前 ${need.beforeStates.join('→')}` : null,
    need.afterStates?.length ? `后 ${need.afterStates.join('→')}` : null,
  ].filter((item): item is string => Boolean(item));
  return parts.length ? parts.join(' · ') : '这一句没有可结构化的画面需求（旧版或未提供）';
}

function decisionLabel(decision: ReviewGuidanceCandidate['decision']): string {
  return decision === 'eligible' ? '推荐' : decision === 'uncertain' ? '不确定' : '落选';
}

export interface BatchReviewMatchPanelProps {
  film: UnifiedFilmState;
  selection: SelectionTarget | null;
  explicitLineIndex: number | null;
  onSelectLine: (lineIndex: number) => void;
  matchDraft: MatchDraft | null;
  notice: string | null;
  busy: boolean;
  returnTab: ReviewReturnInspectorTab;
  onReturnTab: () => void;
  onStartAudition: (lineIndex: number, candidate: ReviewGuidanceCandidate) => void;
  onSetSide: (side: MatchSide) => void;
  onReplay: () => void;
  onCancelAudition: () => void;
  onAdopt: (lineIndex: number, candidate: ReviewGuidanceCandidate) => void | Promise<unknown>;
}

/**
 * 右侧第六入口「配镜核对」：只读展示原句需求、当前取段、原排片、选中理由、修改前后、
 * 候选合格/落选/不确定原因与不可应用原因；A/B 预演只经上层临时 MatchDraft，不写库。
 */
export default function BatchReviewMatchPanel({
  film, selection, explicitLineIndex, onSelectLine, matchDraft, notice, busy, returnTab,
  onReturnTab, onStartAudition, onSetSide, onReplay, onCancelAudition, onAdopt,
}: BatchReviewMatchPanelProps) {
  const arrangement = film.arrangement;
  const guidance = arrangement?.guidance;
  const available = Boolean(guidance && guidance.status === 'available' && arrangement);
  const explicitLine = explicitLineIndex !== null
    ? guidance?.lines.find(line => line.lineIndex === explicitLineIndex) ?? null : null;
  const selectionLine = available && guidance && arrangement && selection && selection.planId === guidance.planId
    ? (() => {
      const direct = guidanceLineForSelection(guidance, selection);
      if (direct) return direct;
      if (selection.kind === 'subtitle' && selection.cueId) {
        const cue = arrangement.subtitleCues.find(item => item.id === selection.cueId);
        if (cue) return guidanceLineAtTime(guidance, cue.startUs + 1);
      }
      if (selection.kind === 'audio' && selection.clipId) {
        const sound = arrangement.audioPlan?.clips.find(item => item.id === selection.clipId);
        if (sound) return guidanceLineAtTime(guidance, sound.timelineStartUs + 1);
      }
      return null;
    })()
    : null;
  const activeLine = available
    ? (explicitLine ?? selectionLine ?? guidance?.lines[0] ?? null)
    : null;
  const draftForLine = activeLine && matchDraft && matchDraft.planId === arrangement?.planId
    && matchDraft.lineIndex === activeLine.lineIndex ? matchDraft : null;
  const adoption = draftForLine ? resolveMatchAdoption(draftForLine, arrangement) : null;
  const untimedMarkers: ReviewGuidanceMarker[] = (guidance?.markers ?? [])
    .filter(marker => typeof marker.bodyTimeUs !== 'number' || !Number.isFinite(marker.bodyTimeUs));

  return (
    <div className="space-y-3" data-testid="match-panel" aria-label="配镜核对">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink">配镜核对 · 只读依据</span>
        <button type="button" className="btn-secondary h-7 shrink-0 px-2 text-[11px]" data-testid="match-return-tab" onClick={onReturnTab}>
          返回{TAB_LABEL[returnTab]}
        </button>
      </div>

      {notice && (
        <p role="status" data-testid="match-notice"
          className={`rounded-lg border px-2.5 py-2 text-[11px] leading-snug ${/失败|不可|过期|重新打开|未被|拒绝/.test(notice) ? 'border-warn/40 bg-warn/10 text-warn' : 'border-accent/40 bg-accent/10 text-accent'}`}>
          {notice}
        </p>
      )}

      {!arrangement || !guidance || !available ? (
        <div data-testid="match-unavailable" role="status"
          className="space-y-1.5 rounded-xl border border-warn/40 bg-warn/5 p-3 text-[11px] leading-relaxed text-ink-secondary">
          <p className="text-xs font-semibold text-warn">配镜核对暂不可用</p>
          <p>{guidance?.reason || '这一版成片没有可绑定的逐句配镜记录，暂不提供推荐与候选核对。'}</p>
          <p className="text-ink-tertiary">仍可正常手动换镜、补镜、修改字幕/画面/声音、审核与导出；这里不会改动成片。</p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <label htmlFor="match-line-select" className="shrink-0 text-[11px] text-ink-secondary">核对句</label>
            <select id="match-line-select" data-testid="match-line-select" aria-label="选择配镜核对句"
              className="h-7 min-w-0 flex-1 rounded-lg border border-hairline bg-surface px-2 text-xs text-ink focus:outline-none"
              value={activeLine?.lineIndex ?? ''}
              onChange={event => {
                const value = Number(event.target.value);
                if (Number.isInteger(value)) onSelectLine(value);
              }}>
              {guidance.lines.map(line => (
                <option key={line.lineIndex} value={line.lineIndex}>
                  第 {line.lineIndex + 1} 句 · {(line.text || '（无原文）').slice(0, 20)}
                </option>
              ))}
            </select>
          </div>

          {!activeLine ? (
            <p data-testid="match-no-line" className="rounded-xl border border-hairline bg-surface-subtle p-3 text-[11px] text-ink-secondary">
              这一版配镜依据里没有可核对的句子；仍可手动剪辑。
            </p>
          ) : (
            <>
              <div className="space-y-2 rounded-xl border border-hairline bg-surface-subtle p-3" data-testid="match-line-summary">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">第 {activeLine.lineIndex + 1} 句 · 原文与需求</span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${activeLine.modified ? 'bg-accent/15 text-accent' : 'bg-ok/10 text-ok'}`}>
                    {activeLine.modified ? '已有改动' : '与原排片一致'}
                  </span>
                </div>
                <p className="rounded-lg border border-hairline bg-surface px-2 py-1.5 text-xs leading-relaxed text-ink" data-testid="match-line-text">
                  {activeLine.text || '（本句没有原文）'}
                </p>
                <div className="space-y-1 text-[11px] leading-relaxed text-ink-secondary" data-testid="match-line-need">
                  <p><span className="font-medium text-ink">这一句要求看到：</span>{needText(activeLine.need)}</p>
                  <p><span className="font-medium text-ink">该版选它的已知理由：</span>{activeLine.match.reason || '（配镜记录未提供理由）'}
                    {activeLine.match.code ? ` · 原编号 ${activeLine.match.code}` : ''}
                    {activeLine.match.source === 'manual' ? ' · 人工指定' : activeLine.match.status === 'matched' ? ' · 自动选用' : ''}
                    {activeLine.match.missing ? ` · 缺少：${activeLine.match.missing}` : ''}
                  </p>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-hairline p-3" data-testid="match-current-clips">
                <p className="text-xs font-semibold text-ink">当前实际画面与取段</p>
                {activeLine.currentClips.length === 0 && (
                  <p className="text-[11px] text-warn">本句当前没有画面片段{activeLine.gaps.length ? '（存在缺口占位）' : ''}。</p>
                )}
                {activeLine.currentClips.map(clip => (
                  <div key={clip.clipId} data-testid="match-current-clip" data-clip-id={clip.clipId}
                    className={`rounded-lg border px-2 py-1.5 text-[11px] ${matchDraft?.targetClipId === clip.clipId ? 'border-accent bg-accent/5' : 'border-hairline bg-surface'}`}>
                    <p className="truncate font-medium text-ink" title={`${clip.displayName} · ${clip.clipId}`}>
                      {clip.displayName || clip.assetId} <span className="font-normal text-ink-tertiary">· {clip.clipId}</span>
                    </p>
                    <p className="tabular-nums text-ink-secondary">
                      原片取段 {range(clip.sourceStartUs, clip.sourceEndUs)} · 时间轴 {range(clip.timelineStartUs, clip.timelineEndUs)}
                      {clip.playbackRate !== 1 ? ` · ${clip.playbackRate}×` : ''}
                    </p>
                    <div className="mt-0.5 flex flex-wrap gap-1 text-[10px]">
                      {clip.slotId && <span className="rounded bg-surface-subtle px-1.5 text-ink-tertiary">槽位 {clip.slotId}</span>}
                      {clip.protectedSource && <span className="rounded bg-fail/10 px-1.5 text-fail">受保护原声</span>}
                      {clip.locked && <span className="rounded bg-warn/15 px-1.5 text-warn">已锁定</span>}
                    </div>
                  </div>
                ))}
                {activeLine.gaps.map(gap => (
                  <p key={gap.gapId} className="rounded-lg border border-dashed border-warn/50 px-2 py-1 text-[11px] text-warn" data-testid="match-gap">
                    待补镜 {gap.gapId} · {range(gap.timelineStartUs, gap.timelineEndUs)} · {gap.status}
                    {gap.missing ? ` · 缺：${gap.missing}` : ''}
                  </p>
                ))}
              </div>

              <div className="space-y-2 rounded-xl border border-hairline p-3 text-[11px] text-ink-secondary" data-testid="match-baseline">
                <p className="text-xs font-semibold text-ink">该版原排片（冻结）</p>
                {activeLine.baseline.clips.length === 0 && <p className="text-ink-tertiary">原排片本句没有画面片段。</p>}
                {activeLine.baseline.clips.map(clip => (
                  <p key={`${clip.clipId}:${clip.slotId ?? ''}`} className="tabular-nums">
                    <span className="font-medium text-ink">{clip.logicalCode || clip.assetId.slice(0, 8)}</span> · {clip.assetId.slice(0, 12)} · {range(clip.sourceInUs, clip.sourceOutUs)} → 时间轴 {range(clip.timelineStartUs, clip.timelineEndUs)}
                  </p>
                ))}
                {activeLine.baseline.sounds.map(sound => (
                  <p key={sound.soundId} className="tabular-nums text-ink-tertiary">
                    声音 {sound.kind === 'narration' ? '配音' : '原声'} · {sound.text || '（无文字）'} · {range(sound.timelineStartUs, sound.timelineEndUs)}
                  </p>
                ))}
                <div className="space-y-1 border-t border-hairline pt-2" data-testid="match-modifications">
                  <p className="text-xs font-semibold text-ink">修改前后</p>
                  {activeLine.modifications.length === 0 && <p className="text-ink-tertiary">本句当前与原排片一致，尚无人工改动。</p>}
                  {activeLine.modifications.map((mod, index) => (
                    <p key={`${mod.kind}:${index}`} className="text-ink-secondary">{describeGuidanceModification(mod)}</p>
                  ))}
                  {activeLine.orderChanged && (
                    <p className="text-warn">
                      本片镜头顺序已调整{guidance.changes?.originalOrder?.length ? `：原 ${guidance.changes.originalOrder.join(' → ')} → 现 ${guidance.changes.actualOrder.join(' → ')}` : ''}
                    </p>
                  )}
                </div>
              </div>

              <div className={`space-y-2 rounded-xl border p-3 text-[11px] leading-relaxed ${activeLine.target.applyable ? 'border-ok/40 bg-ok/5' : 'border-warn/40 bg-warn/5'} text-ink-secondary`} data-testid="match-target">
                <p className="text-xs font-semibold text-ink">同声采用条件</p>
                <p data-testid="match-target-reason">
                  {activeLine.target.applyable
                    ? `本句目标为${activeLine.target.kind === 'narration' ? '配音画面' : activeLine.target.kind === 'silent' ? '静音画面' : activeLine.target.kind}；只允许等长合格候选替换目标画面，人声、字幕、包装、LUT 与其它镜头保持不动。`
                    : `本句不开放一键同声采用：${activeLine.target.reason || '目标片段不符合配音/静音等长条件，请人工核对。'}`}
                </p>

                {draftForLine && (
                  <div className="space-y-2 rounded-lg border border-accent/50 bg-surface p-2" data-testid="match-ab-controls" data-ab-side={draftForLine.side}>
                    <p className="font-medium text-accent">A/B 同声预演中 · 仅临时预览，尚未保存</p>
                    <p>
                      B 建议：{draftForLine.candidateDisplayName} · {draftForLine.candidateCode} · 取段 {range(draftForLine.candidateTakeInUs, draftForLine.candidateTakeOutUs)}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="A/B 画面对比">
                      <button type="button" data-testid="match-ab-side-current" aria-pressed={draftForLine.side === 'current'}
                        className={`h-7 rounded-md px-2 text-[11px] font-medium ${draftForLine.side === 'current' ? 'bg-accent/15 text-accent' : 'bg-surface-subtle text-ink-secondary'}`}
                        onClick={() => onSetSide('current')}>
                        A 当前画面
                      </button>
                      <button type="button" data-testid="match-ab-side-candidate" aria-pressed={draftForLine.side === 'candidate'}
                        className={`h-7 rounded-md px-2 text-[11px] font-medium ${draftForLine.side === 'candidate' ? 'bg-accent/15 text-accent' : 'bg-surface-subtle text-ink-secondary'}`}
                        onClick={() => onSetSide('candidate')}>
                        B 建议画面
                      </button>
                      <button type="button" className="btn-secondary h-7 px-2 text-[11px]" data-testid="match-ab-replay" onClick={onReplay}>重播本句</button>
                      <button type="button" className="btn-secondary h-7 px-2 text-[11px]" data-testid="match-ab-cancel" onClick={onCancelAudition}>取消试听</button>
                    </div>
                    <p className="text-[10px] text-ink-tertiary">
                      同一段人声连续播放，只临时替换目标片段画面；取消会停止试听并回到打开对比前的播放头与选区，不写入成片或历史。
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" className="btn-primary h-7 px-2.5 text-[11px]" data-testid="match-ab-adopt"
                        disabled={busy || !adoption?.ok}
                        title={adoption && !adoption.ok ? adoption.reason : undefined}
                        onClick={() => {
                          const key = matchDraftCandidateKey(draftForLine);
                          const lineCandidate = activeLine.candidates.find(candidate => guidanceCandidateKey(candidate) === key);
                          if (lineCandidate) void onAdopt(activeLine.lineIndex, lineCandidate);
                        }}>
                        {busy ? '正在采用…' : '采用为当前画面'}
                      </button>
                      {adoption && !adoption.ok && <span role="alert" className="text-[11px] text-fail">{adoption.reason}</span>}
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-2" data-testid="match-candidates">
                <p className="text-xs font-semibold text-ink">本句候选（{activeLine.candidates.length}）</p>
                {activeLine.candidates.length === 0 && (
                  <p data-testid="match-no-candidates" className="rounded-xl border border-hairline bg-surface-subtle p-3 text-[11px] text-ink-secondary">
                    本句没有配镜候选记录；仍可手动换镜、补镜或保留缺口。
                  </p>
                )}
                {activeLine.candidates.map(candidate => {
                  const key = guidanceCandidateKey(candidate);
                  const active = draftForLine ? matchDraftCandidateKey(draftForLine) === key : false;
                  const canAudition = activeLine.target.applyable && candidate.applyable && candidate.decision === 'eligible'
                    && candidate.takeInUs !== null && candidate.takeOutUs !== null;
                  const lengthUs = candidate.takeInUs !== null && candidate.takeOutUs !== null ? candidate.takeOutUs - candidate.takeInUs : null;
                  return (
                    <div key={key} data-testid="match-candidate" data-candidate-key={key} data-candidate-decision={candidate.decision}
                      data-candidate-applyable={String(candidate.applyable)}
                      className={`space-y-1 rounded-xl border p-2.5 text-[11px] ${active ? 'border-accent bg-accent/5' : 'border-hairline bg-surface'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 truncate font-medium text-ink" title={`${candidate.displayName || candidate.assetId} · ${candidate.assetId}`}>
                          {candidate.code} · {candidate.displayName || candidate.assetId}
                        </p>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${candidate.decision === 'eligible'
                          ? 'bg-ok/10 text-ok' : candidate.decision === 'uncertain' ? 'bg-warn/15 text-warn' : 'bg-fail/10 text-fail'}`}>
                          {decisionLabel(candidate.decision)} · {candidate.score} 分
                        </span>
                      </div>
                      <p className="tabular-nums text-ink-secondary">
                        建议取段 {candidate.takeInUs !== null && candidate.takeOutUs !== null
                          ? `${range(candidate.takeInUs, candidate.takeOutUs)}${lengthUs !== null ? `（${(lengthUs / 1e6).toFixed(2)}s）` : ''}`
                          : '未提供'}
                        {candidate.selected ? ' · 本版原选' : ''}
                      </p>
                      {candidate.rejectedReason && <p className="text-warn">原因：{candidate.rejectedReason}</p>}
                      {candidate.decision === 'eligible' && !candidate.rejectedReason && !candidate.selected && (
                        <p className="text-ink-secondary">通过本句动作/状态与取段核验。</p>
                      )}
                      {candidate.selected && activeLine.match.reason && (
                        <p className="text-ink-secondary">原选理由：{activeLine.match.reason}</p>
                      )}
                      <p className={candidate.applyable ? 'text-ok' : 'text-ink-secondary'}>
                        {candidate.applyable
                          ? '可同声采用（合格等长取段）'
                          : `不可一键采用：${candidate.notApplyableReason || candidate.rejectedReason || '未通过本句核验'}`}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <button type="button" className="btn-secondary h-6 px-2 text-[10px]" data-testid="match-audition-candidate"
                          disabled={!canAudition}
                          title={!canAudition ? (candidate.notApplyableReason || candidate.rejectedReason || '仅合格且可应用的配音/静音等长候选可试听') : undefined}
                          onClick={() => onStartAudition(activeLine.lineIndex, candidate)}>
                          {active ? '正在对比此候选' : '试听对比'}
                        </button>
                        {candidate.decision !== 'eligible' && (
                          <span className="text-[10px] text-ink-tertiary">
                            {candidate.decision === 'rejected' ? '已落选，仅供核对原因' : '证据不确定，仅供人工核对'}
                          </span>
                        )}
                        {candidate.decision === 'eligible' && !candidate.applyable && (
                          <span className="text-[10px] text-ink-tertiary">仅核对，不可试听/采用</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {untimedMarkers.length > 0 && (
                <div className="space-y-1 rounded-xl border border-hairline bg-surface-subtle p-2.5 text-[11px] text-ink-secondary" data-testid="match-untimed-markers">
                  <p className="font-semibold text-ink">未定位到时间的问题/建议（{untimedMarkers.length}）</p>
                  <ul className="space-y-0.5">
                    {untimedMarkers.map(marker => <li key={marker.id}>· {marker.message}</li>)}
                  </ul>
                  <p className="text-[10px] text-ink-tertiary">这些提醒只用于核对，不参与阻断审核或自检 8 项。</p>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
