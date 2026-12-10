/**
 * 成片版本历史（工单 10）。
 *
 * 一次生成冻结一套输入；改稿后再生成会得到新的成片版本。这里只读地列出
 * 同一张成片计划的各版本，并给出该版本实际使用的片段、字幕和公式依据，
 * 供「检查成片」分别打开新旧两版核对。不创建任务、不改任何版本。
 */
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { readFormulaOutputBasis, readFormulaOutputAudioPlan } from './output-audio.ts';
import { readFormulaShotGaps, type FormulaShotGap } from './shot-gaps.ts';
import { readFormulaLineMatch } from './line-match-store.ts';

export interface FormulaOutputVersionClip {
  clipId: string;
  assetId: string;
  formulaSourceId: string | null;
  sourceInUs: number;
  sourceOutUs: number;
  timelineStartUs: number;
  timelineEndUs: number;
}

export interface FormulaOutputVersionCue {
  id: string;
  text: string;
  startUs: number;
  endUs: number;
}

export interface FormulaOutputVersionSummary {
  id: string;
  versionNumber: number;
  createdAt: string;
  current: boolean;
  /** 这一版冻结的公式依据；旧版本没有时为 null。 */
  basis: { selectionStageId: string; timelineStageId: string } | null;
  clips: FormulaOutputVersionClip[];
  subtitleCues: FormulaOutputVersionCue[];
  /** 这一版还有几处待补镜；旧版本没有缺口字段时为空数组。 */
  shotGaps: FormulaShotGap[];
  editRevision: number;
  message: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function integer(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function parseJson(value: string | null): unknown {
  if (!value) return null;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}

function clipsOf(arrangement: Record<string, unknown> | null): FormulaOutputVersionClip[] {
  return (Array.isArray(arrangement?.clips) ? arrangement!.clips : []).flatMap(entry => {
    const clip = record(entry);
    if (!clip) return [];
    const clipId = text(clip.clipId) ?? text(clip.id) ?? text(clip.segmentId);
    const assetId = text(clip.assetId);
    const sourceInUs = integer(clip.sourceStartUs) ?? integer(clip.sourceInUs) ?? integer(clip.startUs);
    const sourceOutUs = integer(clip.sourceEndUs) ?? integer(clip.sourceOutUs) ?? integer(clip.endUs);
    const timelineStartUs = integer(clip.timelineStartUs);
    const timelineEndUs = integer(clip.timelineEndUs);
    if (!clipId || !assetId || sourceInUs === null || sourceOutUs === null
      || timelineStartUs === null || timelineEndUs === null) return [];
    return [{ clipId, assetId, formulaSourceId: text(clip.formulaSourceId),
      sourceInUs, sourceOutUs, timelineStartUs, timelineEndUs }];
  });
}

function cuesOf(arrangement: Record<string, unknown> | null): FormulaOutputVersionCue[] {
  const subtitle = record(arrangement?.subtitle);
  return (Array.isArray(subtitle?.cues) ? subtitle!.cues as unknown[] : []).flatMap(entry => {
    const cue = record(entry);
    if (!cue) return [];
    const id = text(cue.id);
    const value = text(cue.text);
    const startUs = integer(cue.startUs);
    const endUs = integer(cue.endUs);
    if (!id || !value || startUs === null || endUs === null || endUs <= startUs) return [];
    return [{ id, text: value, startUs, endUs }];
  });
}

function messageOf(arrangement: Record<string, unknown> | null, clips: FormulaOutputVersionClip[],
  shotGaps: FormulaShotGap[] = []): string {
  if (!arrangement) return '这一版没有可读的编排';
  const gapNote = shotGaps.length ? `；还有 ${shotGaps.length} 处缺口（第 ${shotGaps.map(gap => gap.lineIndex + 1).join('、')} 句）` : '';
  if (clips.length) return `这一版实际使用 ${clips.length} 段画面${gapNote}`;
  return shotGaps.length ? `这一版没有画面片段${gapNote}` : '这一版没有画面片段';
}

/**
 * 列出这张成片计划的所有版本，新的在前。
 *
 * `outputVersionId` 传入时只返回那一版；版本不存在明确报错，不回退当前版本。
 */
export function readFormulaOutputVersions(db: Database.Database, projectId: string, batchId: string,
  planId: string, outputVersionId?: string): FormulaOutputVersionSummary[] {
  const plan = db.prepare(`SELECT p.id,p.currentVersionId,p.batchVersionId FROM live_mixcut_output_plans p
    JOIN live_mixcut_production_versions v ON v.id=p.batchVersionId
    JOIN live_mixcut_productions b ON b.id=v.batchId
    WHERE p.id=? AND b.id=? AND b.projectId=? AND b.deletedAt IS NULL`).get(planId, batchId, projectId) as {
      id: string; currentVersionId: string | null; batchVersionId: string;
    } | undefined;
  if (!plan) throw new BatchDomainError('not_found', '成片计划不存在');
  const rows = db.prepare(`SELECT id,versionNumber,arrangementJson,createdAt FROM live_mixcut_output_versions
    WHERE planId=?${outputVersionId ? ' AND id=?' : ''} ORDER BY versionNumber DESC`)
    .all(...(outputVersionId ? [planId, outputVersionId] : [planId])) as Array<{
      id: string; versionNumber: number; arrangementJson: string; createdAt: string;
    }>;
  if (outputVersionId && !rows.length) throw new BatchDomainError('not_found', '这一版成片不存在或已删除');
  return rows.map(row => {
    const arrangement = record(parseJson(row.arrangementJson));
    const clips = clipsOf(arrangement);
    const shotGaps = readFormulaShotGaps(arrangement?.shotGaps);
    const basis = arrangement?.formula ? readFormulaOutputBasis(arrangement.formula) : undefined;
    return {
      id: row.id,
      versionNumber: row.versionNumber,
      createdAt: row.createdAt,
      current: row.id === plan.currentVersionId,
      basis: basis ? { selectionStageId: basis.selectionStageId, timelineStageId: basis.timelineStageId } : null,
      clips,
      subtitleCues: cuesOf(arrangement),
      shotGaps,
      editRevision: integer(arrangement?.editRevision) ?? 0,
      message: messageOf(arrangement, clips, shotGaps),
    };
  });
}

/** 版本里的声音计划摘要；旧版本缺计划时返回 null。 */
export function readFormulaOutputVersionAudio(db: Database.Database, projectId: string, batchId: string,
  planId: string, outputVersionId: string) {
  const row = db.prepare(`SELECT arrangementJson FROM live_mixcut_output_versions o
    JOIN live_mixcut_output_plans p ON p.id=o.planId
    JOIN live_mixcut_production_versions v ON v.id=p.batchVersionId
    JOIN live_mixcut_productions b ON b.id=v.batchId
    WHERE o.id=? AND p.id=? AND b.id=? AND b.projectId=? AND b.deletedAt IS NULL`)
    .get(outputVersionId, planId, batchId, projectId) as { arrangementJson: string } | undefined;
  if (!row) throw new BatchDomainError('not_found', '这一版成片不存在或已删除');
  const arrangement = record(parseJson(row.arrangementJson));
  const plan = arrangement ? readFormulaOutputAudioPlan(arrangement.audioPlan) : null;
  return plan ? { bodyDurationUs: plan.bodyDurationUs, clips: plan.clips.length } : null;
}

export interface FormulaGenerationHistoryEntry {
  /** 这一次生成所属的批次输入版本。 */
  batchVersionId: string;
  batchVersionNumber: number;
  planId: string;
  outputVersionId: string | null;
  outputVersionNumber: number | null;
  scriptNumber: string;
  copyIndex: number;
  createdAt: string;
  current: boolean;
  clips: FormulaOutputVersionClip[];
  subtitleCues: FormulaOutputVersionCue[];
  shotGaps: FormulaShotGap[];
  basis: { selectionStageId: string; timelineStageId: string } | null;
  message: string;
}

/**
 * 同一张成片计划背后的历次生成（跨批次输入版本）。
 *
 * 每次改稿后点「生成」都会冻结一个新的批次输入版本，并为同一脚本建新的成片计划。
 * 这里按脚本号和份次把它们串起来，新的在前，供「检查成片」分别核对前后两版。
 */
export function readFormulaGenerationHistory(db: Database.Database, projectId: string, batchId: string,
  planId: string): FormulaGenerationHistoryEntry[] {
  const plan = db.prepare(`SELECT p.scriptSnapshotId,s.scriptCode,s.sourceVersion
    FROM live_mixcut_output_plans p
    JOIN live_mixcut_script_snapshots s ON s.id=p.scriptSnapshotId
    JOIN live_mixcut_production_versions v ON v.id=p.batchVersionId
    JOIN live_mixcut_productions b ON b.id=v.batchId
    WHERE p.id=? AND b.id=? AND b.projectId=? AND b.deletedAt IS NULL`).get(planId, batchId, projectId) as {
      scriptSnapshotId: string; scriptCode: string; sourceVersion: string;
    } | undefined;
  if (!plan) throw new BatchDomainError('not_found', '成片计划不存在');
  const current = db.prepare('SELECT scriptNumber,copyIndex FROM live_mixcut_formula_generation_outputs WHERE planId=?')
    .get(planId) as { scriptNumber: string; copyIndex: number } | undefined;
  const scriptNumber = current?.scriptNumber;
  if (!scriptNumber) throw new BatchDomainError('not_found', '成片计划缺少脚本编号');
  const currentCopy = current?.copyIndex ?? 1;
  const rows = db.prepare(`SELECT p.id AS planId,v.id AS batchVersionId,v.versionNumber AS batchVersionNumber,
      o.id AS outputVersionId,o.versionNumber AS outputVersionNumber,o.arrangementJson,o.createdAt,
      x.copyIndex AS copyIndex,x.slotsJson AS slotsJson
    FROM live_mixcut_formula_generation_outputs x
    JOIN live_mixcut_output_plans p ON p.id=x.planId
    JOIN live_mixcut_production_versions v ON v.id=p.batchVersionId
    JOIN live_mixcut_productions b ON b.id=v.batchId
    LEFT JOIN live_mixcut_output_versions o ON o.id=p.currentVersionId
    WHERE b.id=? AND b.projectId=? AND b.deletedAt IS NULL AND x.scriptNumber=? AND x.copyIndex=?
    ORDER BY v.versionNumber DESC,p.seq DESC`).all(batchId, projectId, scriptNumber, currentCopy) as Array<{
      planId: string; batchVersionId: string; batchVersionNumber: number; outputVersionId: string | null;
      outputVersionNumber: number | null; arrangementJson: string | null; createdAt: string | null; copyIndex: number;
      slotsJson: string | null;
    }>;
  return rows.map(row => {
    const arrangement = record(parseJson(row.arrangementJson));
    // 还没渲染的版本按这次生成冻结的编号顺序读；已渲染的版本按实际编排读。
    const arrangedClips = clipsOf(arrangement);
    const frozenSlots = arrangedClips.length ? [] : readFormulaLineMatch(db, row.planId)?.document.lines.map(line => ({
      logicalCode: line.code, assetId: line.assetId,
    })) ?? parseJson(row.slotsJson);
    const clips = arrangedClips.length ? arrangedClips : (Array.isArray(frozenSlots) ? frozenSlots : [])
      .flatMap((entry, index) => {
        const slot = record(entry);
        const logicalCode = text(slot?.logicalCode);
        if (!logicalCode) return [];
        // 编号到素材的绑定按这次生成冻结的资料解析；解析不到时保留编号本身。
        const assetId = text(slot?.assetId) ?? logicalCode;
        return [{ clipId: `slot-${index + 1}`, assetId, formulaSourceId: logicalCode,
          sourceInUs: 0, sourceOutUs: 0, timelineStartUs: 0, timelineEndUs: 0 }];
      });
    const basis = arrangement?.formula ? readFormulaOutputBasis(arrangement.formula) : undefined;
    const shotGaps = readFormulaShotGaps(arrangement?.shotGaps);
    return {
      batchVersionId: row.batchVersionId,
      batchVersionNumber: row.batchVersionNumber,
      planId: row.planId,
      outputVersionId: row.outputVersionId,
      outputVersionNumber: row.outputVersionNumber,
      scriptNumber,
      copyIndex: row.copyIndex,
      createdAt: row.createdAt ?? '',
      current: row.planId === planId,
      clips,
      subtitleCues: cuesOf(arrangement),
      shotGaps,
      basis: basis ? { selectionStageId: basis.selectionStageId, timelineStageId: basis.timelineStageId } : null,
      message: messageOf(arrangement, clips, shotGaps),
    };
  });
}
