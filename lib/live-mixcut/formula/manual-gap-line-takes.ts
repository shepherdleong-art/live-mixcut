/**
 * 按条重试匹配时保留人工补镜决定（工单 08，人工优先 / ADR-0007）。
 *
 * 人工补镜写在某一条成片版本的 arrangement 里；按条重试匹配会从新的选片结果重排一次，
 * 新版本本来没有那条人工画面。这里把「这条成片之前已经人工补好的句子」读出来，
 * 在排时间之前替换成人工取段：重试只更新匹配记录与该条的后续阶段，不清空、不改写人工决定；
 * 即使重试这次给这一句找到了候选，也让人工选择优先。
 *
 * 只迁移静音画面的决定：保留原声的补镜要连同声音替换一起核验，属于另一条路径，
 * 重试后仍按缺口处理，由剪辑师重新确认原声。
 */
import type Database from 'better-sqlite3';
import type { SchedulingFile, SchedulingLineTake, SchedulingSlotMaterial, VoicePlan } from '../scheduling/types.ts';
import type { FormulaManualMediaProof } from './manual-media.ts';

export interface FormulaManualGapFillDecision {
  lineIndex: number;
  proof: FormulaManualMediaProof;
}

/** 从 inputJson 的缺口 id（`gap:<句序>`）读回这一处补镜属于哪一句。 */
function lineIndexOfGapFill(inputJson: string): number | null {
  try {
    const record = JSON.parse(inputJson) as { type?: unknown; gapId?: unknown };
    if ((record.type !== 'apply_shot_gap' && record.type !== 'trim') || typeof record.gapId !== 'string') return null;
    const matched = /^gap:(\d+)$/.exec(record.gapId);
    return matched ? Number(matched[1]) : null;
  } catch {
    return null;
  }
}

function tableExists(db: Database.Database, table: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

/** 这条成片此前所有版本的人工补镜证据，按句只留最近应用的那一条。 */
export function readPriorFormulaManualGapFills(db: Database.Database, projectId: string,
  planId: string): FormulaManualGapFillDecision[] {
  const rows: Array<{ inputJson: string; proofJson: string }> = [];
  for (const table of ['live_mixcut_formula_schedule_manual_media', 'live_mixcut_formula_manual_media']) {
    if (!tableExists(db, table)) continue;
    rows.push(...db.prepare(`SELECT m.inputJson AS inputJson,m.proofJson AS proofJson
      FROM ${table} m JOIN live_mixcut_output_versions o ON o.id=m.outputVersionId
      WHERE o.planId=? AND m.projectId=?
        AND EXISTS (SELECT 1 FROM json_each(o.arrangementJson, '$.clips') AS c
          WHERE json_extract(c.value, '$.formulaSourceId')=m.id)
      ORDER BY m.createdAt DESC, m.rowid DESC`).all(planId, projectId) as
      Array<{ inputJson: string; proofJson: string }>);
  }
  const byLine = new Map<number, FormulaManualGapFillDecision>();
  for (const row of rows) {
    const lineIndex = lineIndexOfGapFill(row.inputJson);
    if (lineIndex === null || byLine.has(lineIndex)) continue;
    let proof: FormulaManualMediaProof;
    try { proof = JSON.parse(row.proofJson) as FormulaManualMediaProof; } catch { continue; }
    if (proof.sound !== 'mute' || !proof.candidate) continue;
    byLine.set(lineIndex, { lineIndex, proof });
  }
  return [...byLine.values()];
}

export interface FormulaManualGapFillScheduleInput {
  plan: VoicePlan;
  materials: SchedulingSlotMaterial[];
  lineTakes: readonly SchedulingLineTake[];
}

/**
 * 把人工补镜的决定替换成排时间输入里的主镜头与这一句的取段。
 * 只替换「这一镜只承载这一句」的镜头项；和其他句合到同一镜头的，留给人工重新补，
 * 不能因为一句的人工决定把别的句子也换掉。
 */
export function withFormulaManualGapFillDecisions(input: FormulaManualGapFillScheduleInput,
  decisions: readonly FormulaManualGapFillDecision[]): FormulaManualGapFillScheduleInput {
  if (!decisions.length) return input;
  const items = input.plan.items.map(item => ({ ...item }));
  const materials = input.materials.map(material => ({ ...material, files: [...material.files] }));
  const lineTakes = [...input.lineTakes];
  for (const decision of decisions) {
    const index = items.findIndex(item => item.kind === 'shot' && item.lineIndexes.length === 1
      && item.lineIndexes[0] === decision.lineIndex);
    if (index < 0) continue;
    const item = items[index];
    if (item.kind !== 'shot') continue;
    const proof = decision.proof;
    const file: SchedulingFile = {
      assetId: proof.candidate.assetId,
      contentFingerprint: proof.candidate.contentFingerprint,
      fileName: proof.candidate.assetId,
      logicalCode: item.logicalCode,
      durationUs: proof.candidate.media.durationUs,
      usableInUs: proof.inUs,
      usableOutUs: proof.outUs,
      speech: null,
      matchRange: { inUs: proof.inUs, outUs: proof.outUs },
      action: null,
      hardRange: { inUs: proof.inUs, outUs: proof.outUs },
    };
    items[index] = { ...item, file };
    // 这个编号在本条只对应这一镜头：素材与候选都换成人工那份，自动候选不能顶上来。
    const materialIndex = materials.findIndex(material => material.logicalCode === item.logicalCode);
    if (materialIndex >= 0) materials[materialIndex] = { ...materials[materialIndex], files: [file] };
    else materials.push({ logicalCode: item.logicalCode, kind: item.logicalCode.replace(/\d+$/, ''),
      files: [file], isVo: false, voLine: null, wide: false, wideExperience: false });
    const takeIndex = lineTakes.findIndex(take => take.lineIndex === decision.lineIndex);
    const take: SchedulingLineTake = {
      lineIndex: decision.lineIndex,
      manual: true,
      text: takeIndex >= 0 ? lineTakes[takeIndex].text : '',
      takeInUs: proof.inUs,
      takeOutUs: proof.outUs,
      missing: null,
      candidates: [file],
    };
    if (takeIndex >= 0) lineTakes[takeIndex] = take;
    else lineTakes.push(take);
  }
  return { plan: { ...input.plan, items }, materials, lineTakes };
}
