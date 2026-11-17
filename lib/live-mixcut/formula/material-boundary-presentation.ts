import {
  videoBoundaryLabel,
  type StoredVideoEffectiveBoundaryVersion,
  type VideoAutomaticBoundaryEdge,
  type VideoAutomaticBoundaryEdgeSource,
  type VideoAutomaticBoundaryEdgeStatus,
} from '../../media-core/effective-boundary-policy.ts';
import type { VideoEffectiveBoundary } from '../../media-core/adapters/video-analysis.ts';
import {
  isCurrentLunaFinalMethod,
  lunaFinalMethodIssue,
} from '../../media-core/luna-boundary/final-method.ts';
import type { FormulaMaterialRangeStatus } from './material-view.ts';

export type FormulaBoundaryVersion = StoredVideoEffectiveBoundaryVersion | null;

const EDGE_SOURCE_LABELS: Record<VideoAutomaticBoundaryEdgeSource | 'manual', string> = {
  manual: '人工',
  filming_command: '现场口令',
  visual_review_inset: 'Luna 复核后内缩',
  asr_cleaned: '实际 ASR 台词',
};

const EDGE_STATUS_LABELS: Record<VideoAutomaticBoundaryEdgeStatus, string> = {
  resolved: '已确定',
  pending: '待补证据',
  failed: '失败',
};

const VERSION_LABELS: Record<StoredVideoEffectiveBoundaryVersion, string> = {
  luna_boundary_facts: 'Luna 复核边界（v1）',
  legacy_filming_commands: '旧版现场口令／首尾裁剪',
  legacy_visual: '旧版画面边界',
  unknown: '无法识别的边界版本',
};

export function formulaBoundaryVersionLabel(version: FormulaBoundaryVersion): string {
  return version ? VERSION_LABELS[version] : '没有持久化边界';
}

export function formulaBoundaryEdgeLabel(
  edge: VideoAutomaticBoundaryEdge | null | undefined,
  manual = false,
): string {
  if (manual) return `${EDGE_SOURCE_LABELS.manual} · ${EDGE_STATUS_LABELS.resolved}`;
  if (!edge) return '尚无来源';
  return `${EDGE_SOURCE_LABELS[edge.source]} · ${EDGE_STATUS_LABELS[edge.status]}`;
}

export function formulaBoundaryHeadline(input: {
  boundary: VideoEffectiveBoundary | null;
  version: FormulaBoundaryVersion;
  issues: readonly string[];
  analysisPresent: boolean;
  analysisLegacy: boolean;
  manualStatus: FormulaMaterialRangeStatus;
}): string {
  const { boundary, version, issues, analysisPresent, analysisLegacy, manualStatus } = input;
  if (!analysisPresent) return '尚无画面分析，需分析或人工设置有效片段';
  if (analysisLegacy) return '旧方法画面观察；新边界尚未完成';
  if (version === 'unknown') return '无法识别边界版本，请重新分析或人工设置';
  if (version === 'luna_boundary_facts' && boundary?.automaticFacts
    && !isCurrentLunaFinalMethod(boundary.automaticFacts.cacheIdentity.method)) {
    return 'Luna 边界为旧版最终方法，需重新分析或人工设置';
  }
  if (version === 'luna_boundary_facts' && issues.length) return 'Luna 边界事实损坏，请重新分析或人工设置';
  if (manualStatus === 'current') {
    return boundary ? `人工有效片段优先 · 自动建议：${videoBoundaryLabel(boundary)}` : '人工有效片段已生效';
  }
  if (!boundary) return '尚无持久化有效片段';
  if (version === 'legacy_visual' || version === 'legacy_filming_commands') {
    return `旧版自动边界 · ${videoBoundaryLabel(boundary)}`;
  }
  return videoBoundaryLabel(boundary);
}

export function formulaBoundaryGapMessages(input: {
  boundary: VideoEffectiveBoundary | null;
  version: FormulaBoundaryVersion;
  issues: readonly string[];
  analysisPresent: boolean;
  analysisLegacy: boolean;
  manualStatus: FormulaMaterialRangeStatus;
  manualIssue: string | null;
}): string[] {
  const messages: string[] = [];
  if (input.manualIssue) messages.push(input.manualIssue);
  if (input.manualStatus === 'current') return messages;
  if (!input.analysisPresent) {
    messages.push('画面分析尚未完成；保存说明或人工片段不会代替分析');
    return messages;
  }
  if (input.analysisLegacy) {
    messages.push('旧方法的有效片段已停用；说明和缓存观察仍保留，可重新分析或人工设置');
    return messages;
  }
  const facts = input.boundary?.automaticFacts;
  if (input.version === 'unknown') {
    messages.push('无法识别已保存的边界版本；为安全起见不把它当成完整范围，可重新分析或人工设置');
    return messages;
  }
  if (input.version === 'luna_boundary_facts' && input.issues.length) {
    const methodIssue = facts ? lunaFinalMethodIssue(facts.cacheIdentity.method) : null;
    if (methodIssue) {
      messages.push(methodIssue);
      return [...new Set(messages)];
    }
    messages.push(`Luna 边界事实未通过校验：${input.issues.join('；')}`);
    return messages;
  }
  if (facts) {
    if (facts.pendingReasons.length) messages.push(...facts.pendingReasons);
    if (facts.failure) messages.push(`边界失败（${facts.failure.stage}）：${facts.failure.message}`);
    if (facts.status === 'failed' && !facts.failure) messages.push('边界分析失败，请重新分析或人工设置');
    if (facts.status === 'needs_evidence' && !facts.pendingReasons.length) {
      messages.push('边界待补证据，请重新分析或人工设置');
    }
    if (facts.status === 'needs_manual' && !facts.pendingReasons.length) {
      messages.push('这段素材需要手动设置有效片段');
    }
    if (facts.status === 'complete') return messages;
  }
  if (input.version === 'legacy_visual' || input.version === 'legacy_filming_commands') {
    messages.push('旧版自动结果可继续浏览，但没有完成本轮 Luna 复核；生成前请重新分析或人工设置');
    return messages;
  }
  if (!input.boundary) messages.push('尚无持久化有效片段；没有回退整片或旧首尾默认值');
  return [...new Set(messages)];
}
