import type Database from 'better-sqlite3';
import { BatchDomainError } from './errors.ts';
import { getBatchPlanningMode, type BatchPlanningMode } from './planning-mode.ts';
import { listOutputPlans } from './plans.ts';
import { upgradeColorSnapshot } from './color-pipeline.ts';
import {
  listPoolItems,
  type BatchProductionStatus,
  type ColorSnapshotV1,
} from './versions.ts';

/**
 * 旧语义混剪批次（编号公式之前的阶段调度）的**只读兼容**层。
 *
 * ADR-0010 只要求旧语义草稿能被读取、数据根能正常打开，所以这里只保留
 * `getBatchSnapshotDetail`（当前版本、脚本快照、素材池、成片计划），由只读路由
 * `app/api/live-mixcut/batches/[id]/route.ts` 使用。
 *
 * 工单 06 已删除旧语义轨道的创建/启动入口，它们**不属于只读兼容**：
 * - `createBatchSnapshot`：新建 draft 版本、写脚本快照与成片计划；
 * - `startBatchProduction`：冻结输入、把批次置为 running；
 * - 只被这两个入口使用的 `freezeBatchExportIdentity` / `readFrozenBatchExportIdentity`
 *   （写/读 `defaultsJson.batchExportIdentity`），以及输入身份比对、选择校验等辅助函数。
 * 这些函数都会写库（版本、快照、计划、运行状态与导出身份），且全仓已无任何调用方；
 * 留着只会让旧轨道看起来仍可创建、仍可启动。
 *
 * 旧批次的写入路径已全部收敛到编号公式入口：`formula/collection-store.ts` 的
 * `assertFormulaBatch` 是唯一的守门点，任何写操作碰到旧语义批次都会明确拒绝。
 * 只读详情**不做**这道守门——否则旧批次的历史输入将无法打开；旧批次版本里已写入的
 * `defaultsJson.batchExportIdentity` 仍随详情原样透传给前端。
 */

function parseJsonOrRaw(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export interface BatchSnapshotDetail {
  batch: {
    id: string;
    name: string;
    status: BatchProductionStatus;
    planningMode?: BatchPlanningMode;
  };
  version: {
    id: string;
    versionNumber: number;
    copyCount: number;
    inputState: 'draft' | 'frozen';
    defaultsJson: unknown;
    planningMode?: BatchPlanningMode;
  };
  scriptSnapshots: Array<{
    id: string;
    sourceScriptId: string;
    title: string;
    bodyText: string;
    sourceVersion: string;
    coverTitle: { primary: string; secondary: string };
    copyCount: number;
    shotSetId: string;
    contentRevision: string;
    scriptCode?: string;
  }>;
  assetPool: Array<{
    id: string;
    assetId: string;
    analysisId: string;
    colorSnapshot: ColorSnapshotV1;
  }>;
  outputPlans: Array<{
    id: string;
    seq: number;
  }>;
}

/** 批次详情(当前版本):版本、脚本快照、素材池与成片计划,供卡片检查。 */
export function getBatchSnapshotDetail(
  db: Database.Database,
  projectId: string,
  batchId: string,
): BatchSnapshotDetail {
  const batch = db.prepare(`
    SELECT id, name, status FROM live_mixcut_productions
    WHERE id = ? AND projectId = ? AND deletedAt IS NULL
  `).get(batchId, projectId) as { id: string; name: string; status: BatchProductionStatus } | undefined;
  if (!batch) {
    throw new BatchDomainError('not_found', '批次不存在');
  }
  const currentVersionId = (db.prepare(`
    SELECT currentVersionId FROM live_mixcut_productions WHERE id = ?
  `).get(batchId) as { currentVersionId: string | null }).currentVersionId;
  if (!currentVersionId) {
    throw new BatchDomainError('conflict', '批次还没有版本');
  }
  const version = db.prepare(`
    SELECT id, versionNumber, copyCount, inputState, defaultsJson FROM live_mixcut_production_versions WHERE id = ?
  `).get(currentVersionId) as {
    id: string;
    versionNumber: number;
    copyCount: number;
    inputState: 'draft' | 'frozen';
    defaultsJson: string;
  };
  const scriptSnapshotRows = db.prepare(`
    SELECT id, sourceScriptId, title, bodyText, sourceVersion, coverTitleJson,
           copyCount, shotSetId, contentRevision, scriptCode
    FROM live_mixcut_script_snapshots WHERE batchVersionId = ? ORDER BY createdAt, id
  `).all(currentVersionId) as Array<{
    id: string;
    sourceScriptId: string;
    title: string;
    bodyText: string;
    sourceVersion: string;
    coverTitleJson: string;
    copyCount: number;
    shotSetId: string;
    contentRevision: string;
    scriptCode?: string;
  }>;
  const scriptSnapshots = scriptSnapshotRows.map(({ coverTitleJson, ...snapshot }) => {
    let primary = '';
    let secondary = '';
    try {
      const parsed = JSON.parse(coverTitleJson) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        primary = typeof record.primary === 'string' ? record.primary : '';
        secondary = typeof record.secondary === 'string' ? record.secondary : '';
      }
    } catch {
      // 历史无效标题 JSON 不阻塞批次详情；正文与普通标题仍可追溯。
    }
    return { ...snapshot, coverTitle: { primary, secondary } };
  });
  const assetPool = listPoolItems(db, currentVersionId).map(({ id, assetId, analysisId, colorJson }) => ({
    id,
    assetId,
    analysisId,
    colorSnapshot: upgradeColorSnapshot(parseJsonOrRaw(colorJson)),
  }));
  const outputPlans = listOutputPlans(db, currentVersionId).map(({ id, seq }) => ({ id, seq }));
  const planningMode = getBatchPlanningMode(db, projectId, batchId);
  return {
    batch: { ...batch, planningMode },
    version: {
      ...version,
      planningMode,
      inputState: version.inputState,
      defaultsJson: parseJsonOrRaw(version.defaultsJson),
    },
    scriptSnapshots,
    assetPool,
    outputPlans,
  };
}
