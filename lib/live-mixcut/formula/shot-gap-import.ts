/**
 * 成片级导入（工单 09）：素材库确实缺所需画面时，从预览的缺口面板导入新原片。
 *
 * 只登记素材/原片来源：不调用 `assertFormulaBatch(..., true)`、不推进公式集合
 * 版本、不新建批次绑定、不重排也不改写生成请求（`inputJson` / `materialSnapshot`
 * 保持冻结原样）。新原片只是项目素材，之后由「应用到本句」在 outputVersion
 * 级写人工核验记录，所以其他脚本的选片不会随素材库变化重排。
 *
 * 导入成功要立即能预览：显式按 assetId 排预览代理，否则 4K/HEVC 新素材在
 * 预览路由只能 503。失败不写任何半成品，调用方清掉暂存文件后可直接重试。
 */
import path from 'node:path';
import type Database from 'better-sqlite3';
import { BatchDomainError } from '../errors.ts';
import { probeVideoMedia } from '../../ffmpeg.ts';
import { registerLinkedFile, registerManagedCopy, saveLinkedFileMedia } from '../media-catalog.ts';
import { enqueueExplicitPreviewProxies } from '../preview-proxy/queue.ts';
import { assertFormulaBatch } from './collection-store.ts';

/** 浏览器上传的托管副本与原路径登记都是正式来源。 */
export type FormulaShotGapImportKind = 'managed' | 'linked';

export interface FormulaShotGapImportInput {
  /** 浏览器上传的暂存文件路径，或桌面原生选择得到的绝对路径。 */
  sourcePath: string;
  kind: FormulaShotGapImportKind;
  displayName?: string;
  role?: 'opening' | 'body';
}

export interface FormulaShotGapImportReceipt {
  assetId: string;
  displayName: string;
  sourceKind: FormulaShotGapImportKind;
  durationUs: number;
  contentFingerprint: string;
  /** 是否已按显式 assetId 排预览代理；没有可用来源时为 skipped。 */
  previewProxy: 'queued' | 'skipped';
}

/** 失败只给可照做的中文原因，不回显绝对路径或底层堆栈。 */
export function publicFormulaShotGapImportError(error: unknown): BatchDomainError {
  if (error instanceof BatchDomainError) return error;
  const message = error instanceof Error ? error.message : '';
  const reason = message.includes('仅支持')
    ? '仅支持 MP4、MOV、AVI、WebM 视频文件'
    : message.includes('文件不存在') || message.includes('ENOENT')
      ? '原片文件不存在或已被移动，请重新选择'
      : message.includes('普通文件')
        ? '只能登记本机普通文件，不能使用符号链接或文件夹'
        : message.includes('文件为空')
          ? '文件为空，不能导入'
          : message.includes('扩展名') || message.includes('容器') || message.includes('媒体信息')
            ? '无法读取视频容器或媒体信息，请确认文件未损坏'
            : message.includes('发生变化')
              ? '文件在导入过程中发生变化，请重试'
              : '原片导入失败，请确认文件可正常读取';
  return new BatchDomainError('invalid_input', reason);
}

interface PlanRow {
  currentVersionId: string | null;
  controlState: string;
}

function readPlan(db: Database.Database, projectId: string, batchId: string, planId: string): PlanRow {
  const row = db.prepare(`
    SELECT p.currentVersionId, b.controlState
    FROM live_mixcut_output_plans p
    JOIN live_mixcut_production_versions v ON v.id = p.batchVersionId
    JOIN live_mixcut_productions b ON b.id = v.batchId
    WHERE p.id = ? AND b.id = ? AND b.projectId = ? AND b.deletedAt IS NULL
  `).get(planId, batchId, projectId) as PlanRow | undefined;
  if (!row) throw new BatchDomainError('not_found', '成片计划不存在');
  return row;
}

function mediaDurationUs(mediaJson: string): number {
  try {
    const media = JSON.parse(mediaJson) as { durationUs?: unknown; durationSec?: unknown };
    const durationUs = Number(media.durationUs);
    if (Number.isSafeInteger(durationUs) && durationUs > 0) return durationUs;
    const durationSec = Number(media.durationSec);
    if (Number.isFinite(durationSec) && durationSec > 0) return Math.round(durationSec * 1_000_000);
  } catch {
    // 媒体信息损坏时按未知处理：素材仍可预览，应用到本句时再核验。
  }
  return 0;
}

/**
 * 把一份原片登记为项目素材，供「检查成片」里的缺口补镜立即使用。
 *
 * 冻结批次同样允许：只核验计划归属与批次状态，不要求输入可编辑。
 * 任何一步失败都整体抛出，不留下绑定、集合版本或 arrangement 改动。
 */
export async function importFormulaShotGapMedia(
  db: Database.Database,
  projectId: string,
  batchId: string,
  planId: string,
  input: FormulaShotGapImportInput,
  signal: AbortSignal = new AbortController().signal,
): Promise<FormulaShotGapImportReceipt> {
  signal.throwIfAborted();
  if (!input || (input.kind !== 'managed' && input.kind !== 'linked')
    || typeof input.sourcePath !== 'string' || !input.sourcePath.trim()) {
    throw new BatchDomainError('invalid_input', '请选择要导入的视频原片');
  }
  // 只校验批次归属与公式能力；不传 writable，冻结批次也能导入（这正是本工单的核心差异）。
  assertFormulaBatch(db, projectId, batchId);
  const plan = readPlan(db, projectId, batchId, planId);
  if (plan.controlState === 'stopped') throw new BatchDomainError('conflict', '批次已停止，请先恢复批次再导入原片');
  if (!plan.currentVersionId) throw new BatchDomainError('conflict', '这条成片还没有候选版本，请先完成排时间再补镜');

  const displayName = input.displayName?.trim() || path.basename(input.sourcePath);
  let assetId: string;
  try {
    if (input.kind === 'linked') {
      const absolutePath = path.resolve(input.sourcePath);
      assetId = await registerLinkedFile(db, projectId, absolutePath, displayName);
      // 原路径登记只保存文件身份；补一次媒体信息，素材池才能显示可用范围和时长。
      const media = await probeVideoMedia(absolutePath, { signal });
      signal.throwIfAborted();
      if (media.errorMessage || !Number.isSafeInteger(media.durationUs) || media.durationUs <= 0) {
        throw new Error('无法读取视频容器或媒体信息');
      }
      saveLinkedFileMedia(db, assetId, media);
    } else {
      assetId = await registerManagedCopy(db, projectId, {
        sourcePath: input.sourcePath,
        displayName,
        ...(input.role ? { role: input.role } : {}),
      });
    }
  } catch (error) {
    throw publicFormulaShotGapImportError(error);
  }
  signal.throwIfAborted();

  const asset = db.prepare('SELECT contentFingerprint, mediaJson FROM live_mixcut_assets WHERE id = ? AND projectId = ?')
    .get(assetId, projectId) as { contentFingerprint: string; mediaJson: string } | undefined;
  if (!asset) throw new BatchDomainError('not_found', '导入的原片不存在');
  // 显式 assetId 排预览代理：只登记素材/来源，不建批次绑定、不推进集合版本。
  const queued = enqueueExplicitPreviewProxies(db, projectId, batchId, [assetId]);
  return {
    assetId,
    displayName,
    sourceKind: input.kind,
    durationUs: mediaDurationUs(asset.mediaJson),
    contentFingerprint: asset.contentFingerprint,
    previewProxy: queued > 0 ? 'queued' : 'skipped',
  };
}
