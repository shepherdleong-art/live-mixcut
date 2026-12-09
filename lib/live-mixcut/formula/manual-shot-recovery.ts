/**
 * 句级缺口的「人工补镜」入口（工单 08）。
 *
 * 剪辑师从素材库挑一份可用原片、调入出点，应用到某一句的缺口。服务端核验原片身份/
 * 内容指纹、人工有效片段或自动边界、最短时长（0.5 秒 / 13 输出帧）和原声保护，
 * 不合格整体拒绝并给人话原因，不写半成品；合格时在同一个事务里写人工核验记录、
 * 把等长片段放进缺口留白，并只消费这一处缺口。最后一处补齐后移除 blockers，
 * 由排时间落成片时的自动续做逻辑只排一次执行检查（inputKey 去重），不重跑选片/排时间。
 *
 * 工单 09「从预览导入新原片」复用同一入口：导入成功后用显式选中的原片调用这里。
 */
import type Database from 'better-sqlite3';
import { getBatchOutputArrangementView } from '../output-arrangement.ts';
import { applyFormulaManualClipEdit, type FormulaManualClipEdit } from './manual-clip-edit.ts';

export type FormulaShotGapFill = Extract<FormulaManualClipEdit, { type: 'apply_shot_gap' }>;

export interface FormulaShotGapFillResult {
  outputVersionId: string;
  editRevision: number;
  changed: boolean;
  visualChanged: boolean;
  reviewCleared: boolean;
  warnings: string[];
  /** 同一次请求重放（回复丢失后重试）：不再改成片。 */
  replayed?: boolean;
  /** 本条剩余缺口数；0 表示这是最后一处。 */
  gapCount: number;
  /** 下一处要聚焦的缺口，供界面把「补镜」直接放到下一句。 */
  nextGapId: string | null;
}

/** 应用一处缺口的人工补镜；保存即生效，并立刻能从数据库读回。 */
export async function applyFormulaShotGapFill(db: Database.Database, projectId: string, batchId: string, planId: string,
  input: FormulaShotGapFill, signal = new AbortController().signal): Promise<FormulaShotGapFillResult> {
  const result = await applyFormulaManualClipEdit(db, projectId, batchId, planId, input, signal);
  const view = getBatchOutputArrangementView(db, projectId, batchId, planId);
  return { ...result, gapCount: view.shotGaps.length, nextGapId: view.shotGaps[0]?.gapId ?? null };
}
